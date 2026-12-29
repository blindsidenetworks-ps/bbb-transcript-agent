/*
 * This file is part of bbb-transcript-agent
 *
 * bbb-transcript-agent is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Lesser General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * bbb-transcript-agent is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Lesser General Public License for more details.
 *
 * You should have received a copy of the GNU Lesser General Public License
 * along with bbb-transcript-agent.  If not, see <https://www.gnu.org/licenses/>.
 *
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */

/**
 * @package   bbb-transcript-agent
 * @copyright 2026 onwards, Blindside Networks Inc
 * @license   https://www.gnu.org/licenses/lgpl-3.0.html GNU LGPL v3 or later
 * @author    Jesus Federico (jesus [at] blindsidenetworks [dt] com)
 */

// TranscriptSession.ts — one instance per active meeting

import { AccessToken } from 'livekit-server-sdk';
import { Logger } from './logger.js';
import type { SessionStartPayload } from './types.js';
import type { AudioSourceConnector } from './AudioSourceConnector.js';
import { AudioBuffer } from './AudioBuffer.js';
import { WhisperClient } from './WhisperClient.js';
import { LiveKitConnector } from './LiveKitConnector.js';
import { FreeSwitchConnector } from './FreeSwitchConnector.js';
import { MediaExtractor } from './MediaExtractor.js';
import { TranscriptChunkSender, type ChunkContext } from './TranscriptChunkSender.js';

const logger = new Logger('TranscriptSession');

const DEFAULT_CHUNK_INTERVAL_MS = 30_000;

// 30 seconds of 16 kHz, 16-bit mono PCM = 960,000 bytes
const MAX_WHISPER_PCM_BYTES = 30 * 16_000 * 2;

export class TranscriptSession {
    readonly meetingId: string;
    private readonly payload: SessionStartPayload;
    private readonly audioBuffer = new AudioBuffer();
    private readonly mediaAudioBuffer = new AudioBuffer();
    private readonly sender: TranscriptChunkSender;
    private whisperClient: WhisperClient | null = null;
    private connector: AudioSourceConnector | null = null;
    private mediaExtractor: MediaExtractor | null = null;
    private intervalId: ReturnType<typeof setInterval> | null = null;
    private sequenceNumber = 0;
    private mediaSequenceNumber = 0;
    private mediaFlushInProgress = false;
    private mediaFlushQueue: Promise<void> = Promise.resolve();

    constructor(payload: SessionStartPayload) {
        this.meetingId = payload.meetingId;
        this.payload = payload;
        this.sender = new TranscriptChunkSender(payload.sink);
    }

    async start(): Promise<void> {
        logger.info('Session started', { meetingId: this.meetingId, audioSource: this.payload.audioSource });

        const onAudioFrame = (pcm: Buffer): void => {
            this.audioBuffer.append(pcm);
        };

        const audioSource = this.payload.audioSource ?? 'livekit';
        if (audioSource === 'freeswitch') {
            this.connector = new FreeSwitchConnector(
                this.meetingId,
                onAudioFrame,
                this.payload.freeswitchConferenceName,
            );
        } else {
            const livekitUrl = process.env.BBBTRANSCRIPT_LIVEKIT_URL?.trim() ?? '';
            if (!livekitUrl) {
                throw new Error('BBBTRANSCRIPT_LIVEKIT_URL is not set');
            }
            const livekitToken = await this.generateToken();
            this.connector = new LiveKitConnector(
                livekitUrl,
                livekitToken,
                this.payload.presenterIdentity,
                onAudioFrame,
            );
        }

        this.connector.connect().catch((err: unknown) => {
            logger.error('Audio source connect failed', {
                meetingId: this.meetingId,
                audioSource,
                error: err instanceof Error ? err.message : String(err),
            });
        });

        const intervalMs = Number(
            process.env.BBBTRANSCRIPT_CHUNK_INTERVAL_MS ?? DEFAULT_CHUNK_INTERVAL_MS,
        );
        this.intervalId = setInterval(() => void this.onTick(), intervalMs);
    }

    private async generateToken(): Promise<string> {
        const apiKey = process.env.BBBTRANSCRIPT_LIVEKIT_API_KEY?.trim() ?? '';
        const apiSecret = process.env.BBBTRANSCRIPT_LIVEKIT_API_SECRET?.trim() ?? '';
        if (!apiKey || !apiSecret) {
            throw new Error('BBBTRANSCRIPT_LIVEKIT_API_KEY and BBBTRANSCRIPT_LIVEKIT_API_SECRET must be set');
        }
        const token = new AccessToken(apiKey, apiSecret, {
            identity: `bbb-transcript-agent-${this.meetingId}`,
            // Mark as a system participant so BBB does not list it as a user.
            metadata: JSON.stringify({ bbb_system: true }),
        });
        token.addGrant({ roomJoin: true, room: this.meetingId, canPublish: false, canSubscribe: true, hidden: true });
        return token.toJwt();
    }

    stop(): void {
        logger.info('Session ended', { meetingId: this.meetingId });

        if (this.intervalId !== null) {
            clearInterval(this.intervalId);
            this.intervalId = null;
        }

        this.connector?.disconnect();
        this.connector = null;

        this.stopMediaExtraction();

        if (!this.audioBuffer.isEmpty()) {
            this.audioBuffer.flush();
        }
    }

    startMediaExtraction(url: string, seekSeconds: number, playbackRate: number): void {
        // Stop any existing extraction first
        this.stopMediaExtraction();

        const mediaExtractionEnabled = (process.env.BBBTRANSCRIPT_MEDIA_EXTRACTION_ENABLED ?? 'true') === 'true';
        if (!mediaExtractionEnabled) {
            logger.info('Media extraction disabled by config, ignoring request', { meetingId: this.meetingId, url });
            return;
        }

        logger.info('Starting media extraction', { meetingId: this.meetingId, url, seekSeconds, playbackRate });

        this.mediaExtractor = new MediaExtractor({
            url,
            seekSeconds,
            playbackRate,
            onAudioFrame: (pcm: Buffer) => {
                this.mediaAudioBuffer.append(pcm);
                // Auto-flush when we accumulate 30s of audio
                if (this.mediaAudioBuffer.byteLength >= MAX_WHISPER_PCM_BYTES) {
                    this.enqueueMediaFlush('auto-30s');
                }
            },
            onError: (err: Error) => {
                logger.error('Media extraction error', {
                    meetingId: this.meetingId,
                    url,
                    error: err.message,
                });
                this.mediaExtractor = null;
            },
            onEnd: () => {
                logger.info('Media extraction ended naturally', { meetingId: this.meetingId, url });
                this.mediaExtractor = null;
                // Flush any remaining partial chunk
                if (!this.mediaAudioBuffer.isEmpty()) {
                    this.enqueueMediaFlush('extractor-ended');
                }
            },
        });

        this.mediaExtractor.start();
    }

    stopMediaExtraction(): void {
        if (this.mediaExtractor) {
            logger.info('Stopping media extraction', { meetingId: this.meetingId });
            this.mediaExtractor.stop();
            this.mediaExtractor = null;
        }
        // Flush any remaining buffered media audio
        if (!this.mediaAudioBuffer.isEmpty()) {
            this.enqueueMediaFlush('stop-requested');
        }
    }

    private chunkContext(presenter: boolean): ChunkContext {
        return {
            userId: presenter ? this.payload.presenterIdentity : undefined,
            language: this.payload.language,
            subject: this.payload.subject,
        };
    }

    private async onTick(): Promise<void> {
        if (!this.whisperClient) {
            this.whisperClient = new WhisperClient();
        }

        // Transcribe presenter audio
        if (!this.audioBuffer.isEmpty()) {
            logger.info('Tick: flushing audio to Whisper', { meetingId: this.meetingId });
            const wav = this.audioBuffer.flush();
            try {
                const text = await this.whisperClient.transcribe(wav);
                if (text) {
                    const seqNo = this.sequenceNumber++;
                    logger.info('Transcript chunk ready', { meetingId: this.meetingId, seq: seqNo, chars: text.length });
                    logger.debug('Transcript chunk text', { meetingId: this.meetingId, seq: seqNo, text });
                    await this.sender.send(this.meetingId, text, seqNo, 'presenter', this.chunkContext(true));
                } else {
                    logger.debug('Tick: audio present but Whisper returned empty text', { meetingId: this.meetingId });
                }
            } catch (err) {
                logger.error('Transcription tick failed', {
                    meetingId: this.meetingId,
                    error: err instanceof Error ? err.message : String(err),
                });
            }
        } else {
            logger.info('Tick: audio buffer empty, skipping', { meetingId: this.meetingId });
        }

        // Transcribe media audio (separate buffer) — handled by auto-flush,
        // but catch anything that accumulated below the threshold
        if (!this.mediaAudioBuffer.isEmpty()) {
            this.enqueueMediaFlush('tick');
        }
    }

    /**
     * Enqueue a single 30-second media chunk for transcription.
     * Calls are serialized via a promise chain so Whisper is never hit concurrently
     * from the media path.
     */
    private enqueueMediaFlush(reason: string): void {
        this.mediaFlushQueue = this.mediaFlushQueue.then(() => this.processOneMediaChunk(reason));
    }

    /**
     * Take up to 30 seconds of audio from the media buffer, transcribe, and send.
     */
    private async processOneMediaChunk(reason: string): Promise<void> {
        if (this.mediaAudioBuffer.isEmpty()) return;

        if (!this.whisperClient) {
            this.whisperClient = new WhisperClient();
        }

        const bufferedBytes = this.mediaAudioBuffer.byteLength;
        const chunkWav = this.mediaAudioBuffer.take(MAX_WHISPER_PCM_BYTES);

        logger.info('Processing media audio chunk', {
            meetingId: this.meetingId,
            reason,
            chunkBytes: chunkWav.length - 44,
            remainingBytes: this.mediaAudioBuffer.byteLength,
        });

        const startedAt = Date.now();
        try {
            const mediaText = await this.whisperClient.transcribe(chunkWav);
            const elapsedMs = Date.now() - startedAt;

            if (mediaText) {
                const mediaSeqNo = this.mediaSequenceNumber++;
                logger.info('Media transcript chunk ready', {
                    meetingId: this.meetingId,
                    seq: mediaSeqNo,
                    chars: mediaText.length,
                    elapsedMs,
                    reason,
                });
                logger.debug('Media transcript chunk text', { meetingId: this.meetingId, seq: mediaSeqNo, text: mediaText });
                await this.sender.send(this.meetingId, mediaText, mediaSeqNo, 'media', this.chunkContext(false));
            } else {
                logger.debug('Media audio present but Whisper returned empty text', {
                    meetingId: this.meetingId,
                    elapsedMs,
                    reason,
                });
            }
        } catch (err) {
            logger.error('Media chunk transcription failed', {
                meetingId: this.meetingId,
                reason,
                error: err instanceof Error ? err.message : String(err),
            });
        }

        // If there's still more buffered audio, keep draining
        if (this.mediaAudioBuffer.byteLength >= MAX_WHISPER_PCM_BYTES) {
            this.enqueueMediaFlush('drain');
        }
    }
}
