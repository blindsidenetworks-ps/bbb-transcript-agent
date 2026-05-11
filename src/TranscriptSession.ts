// TranscriptSession.ts — one instance per active meeting

import { Logger } from './logger.js';
import type { SessionStartPayload } from './types.js';

const logger = new Logger('TranscriptSession');

export class TranscriptSession {
    readonly meetingId: string;
    private readonly payload: SessionStartPayload;

    constructor(payload: SessionStartPayload) {
        this.meetingId = payload.meetingId;
        this.payload = payload;
    }

    start(): void {
        logger.info('Session started', { meetingId: this.payload.meetingId });
    }

    stop(): void {
        logger.info('Session ended', { meetingId: this.payload.meetingId });
    }
}
