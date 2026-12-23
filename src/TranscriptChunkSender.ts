// TranscriptChunkSender.ts — POSTs transcript chunks (docs/CONTRACT.md) to every configured sink

import { Logger } from './logger.js';
import { describeSink, resolveDefaultSinks, type Sink } from './sinks.js';

const logger = new Logger('TranscriptChunkSender');

const RETRY_DELAY_MS = 2_000;

/** Version of the chunk format; bump on incompatible changes (see docs/CONTRACT.md). */
export const CHUNK_SCHEMA_VERSION = 1;

export interface ChunkContext {
    /** Identity of the speaker, for source "presenter". */
    userId?: string;
    language?: string;
    subject?: string;
}

export class TranscriptChunkSender {
    private readonly sinks: Sink[];

    /**
     * @param sessionSink sink given in /session/start; when set it replaces the configured defaults
     */
    constructor(sessionSink?: Sink, defaults?: Sink[]) {
        this.sinks = sessionSink ? [sessionSink] : (defaults ?? resolveDefaultSinks().sinks);
    }

    hasSinks(): boolean {
        return this.sinks.length > 0;
    }

    async send(
        meetingId: string,
        text: string,
        sequenceNumber: number,
        source?: 'presenter' | 'media',
        context: ChunkContext = {},
    ): Promise<void> {
        if (this.sinks.length === 0) {
            logger.debug('No sink configured, chunk not delivered', { meetingId, sequenceNumber });
            return;
        }

        const payload: Record<string, unknown> = {
            version: CHUNK_SCHEMA_VERSION,
            meetingId,
            text,
            timestamp: new Date().toISOString(),
            sequenceNumber,
        };
        if (source) payload.source = source;
        if (context.userId) payload.userId = context.userId;
        if (context.language) payload.language = context.language;
        if (context.subject) payload.subject = context.subject;

        const body = JSON.stringify(payload);
        await Promise.all(this.sinks.map((sink) => this.deliver(sink, body, meetingId, sequenceNumber)));
    }

    private async deliver(sink: Sink, body: string, meetingId: string, sequenceNumber: number): Promise<void> {
        const where = describeSink(sink);
        if (await this.post(sink, body)) {
            logger.info('Chunk delivered', { meetingId, sequenceNumber, sink: where });
            return;
        }

        await new Promise<void>((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
        if (!(await this.post(sink, body))) {
            logger.warn('Chunk delivery failed after retry', { meetingId, sequenceNumber, sink: where });
        }
    }

    private async post(sink: Sink, body: string): Promise<boolean> {
        const headers: Record<string, string> = { 'content-type': 'application/json' };
        if (sink.secret) headers.authorization = `Bearer ${sink.secret}`;
        try {
            const response = await fetch(sink.url, { method: 'POST', headers, body });
            if (!response.ok) {
                logger.warn('Non-2xx from sink', { status: response.status, sink: describeSink(sink) });
                return false;
            }
            return true;
        } catch (err) {
            logger.warn('Network error sending chunk', {
                sink: describeSink(sink),
                error: err instanceof Error ? err.message : String(err),
            });
            return false;
        }
    }
}
