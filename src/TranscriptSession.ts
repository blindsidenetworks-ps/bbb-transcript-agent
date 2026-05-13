// TranscriptSession.ts — one instance per active meeting

import { AccessToken } from 'livekit-server-sdk';
import { Logger } from './logger.js';
import type { SessionStartPayload } from './types.js';
import type { AudioSourceConnector } from './AudioSourceConnector.js';
import { AudioBuffer } from './AudioBuffer.js';
import { WhisperClient } from './WhisperClient.js';
import { LiveKitConnector } from './LiveKitConnector.js';
import { FreeSwitchConnector } from './FreeSwitchConnector.js';
import { TranscriptChunkSender } from './TranscriptChunkSender.js';

const logger = new Logger('TranscriptSession');

const DEFAULT_CHUNK_INTERVAL_MS = 30_000;

export class TranscriptSession {
    readonly meetingId: string;
    private readonly payload: SessionStartPayload;
    private readonly audioBuffer = new AudioBuffer();
    private readonly sender = new TranscriptChunkSender();
    private whisperClient: WhisperClient | null = null;
    private connector: AudioSourceConnector | null = null;
    private intervalId: ReturnType<typeof setInterval> | null = null;
    private sequenceNumber = 0;

    constructor(payload: SessionStartPayload) {
        this.meetingId = payload.meetingId;
        this.payload = payload;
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
        });
        token.addGrant({ roomJoin: true, room: this.meetingId, canPublish: false, canSubscribe: true });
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

        if (!this.audioBuffer.isEmpty()) {
            this.audioBuffer.flush();
        }
    }

    private async onTick(): Promise<void> {
        if (this.audioBuffer.isEmpty()) {
            logger.info('Tick: audio buffer empty, skipping', { meetingId: this.meetingId });
            return;
        }

        logger.info('Tick: flushing audio to Whisper', { meetingId: this.meetingId });
        const wav = this.audioBuffer.flush();
        try {
            if (!this.whisperClient) {
                this.whisperClient = new WhisperClient();
            }
            const text = await this.whisperClient.transcribe(wav);
            if (!text) {
                logger.debug('Tick: audio present but Whisper returned empty text', { meetingId: this.meetingId });
                return;
            }

            const seqNo = this.sequenceNumber++;
            logger.info('Transcript chunk ready', { meetingId: this.meetingId, seq: seqNo, chars: text.length, text });
            await this.sender.send(this.meetingId, text, seqNo);
        } catch (err) {
            logger.error('Transcription tick failed', {
                meetingId: this.meetingId,
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }
}
