// TranscriptSession.ts — one instance per active meeting

import { Logger } from './logger.js';
import type { SessionStartPayload } from './types.js';
import { AudioBuffer } from './AudioBuffer.js';
import { WhisperClient } from './WhisperClient.js';
import { LiveKitConnector } from './LiveKitConnector.js';
import { TranscriptChunkSender } from './TranscriptChunkSender.js';

const logger = new Logger('TranscriptSession');

const DEFAULT_CHUNK_INTERVAL_MS = 30_000;

export class TranscriptSession {
    readonly meetingId: string;
    private readonly payload: SessionStartPayload;
    private readonly audioBuffer = new AudioBuffer();
    private readonly sender = new TranscriptChunkSender();
    private whisperClient: WhisperClient | null = null;
    private connector: LiveKitConnector | null = null;
    private intervalId: ReturnType<typeof setInterval> | null = null;
    private sequenceNumber = 0;

    constructor(payload: SessionStartPayload) {
        this.meetingId = payload.meetingId;
        this.payload = payload;
    }

    start(): void {
        logger.info('Session started', { meetingId: this.meetingId });

        this.connector = new LiveKitConnector(
            this.payload.livekitUrl,
            this.payload.livekitToken,
            this.payload.presenterIdentity,
            (pcm) => this.audioBuffer.append(pcm),
        );

        this.connector.connect().catch((err: unknown) => {
            logger.error('LiveKit connect failed', {
                meetingId: this.meetingId,
                error: err instanceof Error ? err.message : String(err),
            });
        });

        const intervalMs = Number(
            process.env.BBBTRANSCRIPT_CHUNK_INTERVAL_MS ?? DEFAULT_CHUNK_INTERVAL_MS,
        );
        this.intervalId = setInterval(() => void this.onTick(), intervalMs);
    }

    stop(): void {
        logger.info('Session ended', { meetingId: this.meetingId });

        if (this.intervalId !== null) {
            clearInterval(this.intervalId);
            this.intervalId = null;
        }

        this.connector?.disconnect();
        this.connector = null;

        // discard any buffered audio
        if (!this.audioBuffer.isEmpty()) {
            this.audioBuffer.flush();
        }
    }

    private async onTick(): Promise<void> {
        if (this.audioBuffer.isEmpty()) return;

        const wav = this.audioBuffer.flush();
        try {
            if (!this.whisperClient) {
                this.whisperClient = new WhisperClient();
            }
            const text = await this.whisperClient.transcribe(wav);
            if (!text) return;

            const seqNo = this.sequenceNumber++;
            await this.sender.send(this.meetingId, text, seqNo);
        } catch (err) {
            logger.error('Transcription tick failed', {
                meetingId: this.meetingId,
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }
}
