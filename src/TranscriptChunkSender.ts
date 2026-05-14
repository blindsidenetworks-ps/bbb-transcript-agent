// TranscriptChunkSender.ts — POSTs TranscriptChunk to bbb-ai-bot /transcript/chunk

import { Logger } from './logger.js';

const logger = new Logger('TranscriptChunkSender');

const RETRY_DELAY_MS = 2_000;

export class TranscriptChunkSender {
    private readonly aibotUrl: string;
    private readonly aibotSecret: string;

    constructor() {
        this.aibotUrl = process.env.BBBTRANSCRIPT_AIBOT_URL ?? '';
        this.aibotSecret = process.env.BBBTRANSCRIPT_AIBOT_SECRET ?? '';
    }

    async send(meetingId: string, text: string, sequenceNumber: number, source?: 'presenter' | 'media'): Promise<void> {
        if (!this.aibotUrl) {
            logger.warn('BBBTRANSCRIPT_AIBOT_URL not set, skipping chunk send', { meetingId, sequenceNumber });
            return;
        }

        const payload: Record<string, unknown> = {
            meetingId,
            text,
            timestamp: new Date().toISOString(),
            sequenceNumber,
        };
        if (source) {
            payload.source = source;
        }

        const body = JSON.stringify(payload);

        const success = await this.post(body);
        if (success) {
            logger.info('Chunk delivered to bbb-ai-bot', { meetingId, sequenceNumber });
            return;
        }

        // Wait then retry once
        await new Promise<void>((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
        const retried = await this.post(body);
        if (!retried) {
            logger.warn('Chunk delivery failed after retry', { meetingId, sequenceNumber });
        }
    }

    private async post(body: string): Promise<boolean> {
        try {
            const response = await fetch(`${this.aibotUrl}/transcript/chunk`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    authorization: `Bearer ${this.aibotSecret}`,
                },
                body,
            });
            if (!response.ok) {
                logger.warn('Non-2xx from bbb-ai-bot', { status: response.status });
                return false;
            }
            return true;
        } catch (err) {
            logger.warn('Network error sending chunk', {
                error: err instanceof Error ? err.message : String(err),
            });
            return false;
        }
    }
}
