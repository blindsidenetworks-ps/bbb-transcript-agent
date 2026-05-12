// SessionRegistry.ts — in-memory map of active TranscriptSessions

import { TranscriptSession } from './TranscriptSession.js';
import type { SessionStartPayload } from './types.js';
import { Logger } from './logger.js';

const logger = new Logger('SessionRegistry');

export class ConflictError extends Error {
    readonly statusCode = 409;
    constructor(meetingId: string) {
        super(`Session already exists for meetingId: ${meetingId}`);
        this.name = 'ConflictError';
    }
}

export class SessionRegistry {
    private readonly sessions = new Map<string, TranscriptSession>();

    create(payload: SessionStartPayload): TranscriptSession {
        if (this.sessions.has(payload.meetingId)) {
            throw new ConflictError(payload.meetingId);
        }
        const session = new TranscriptSession(payload);
        this.sessions.set(payload.meetingId, session);
        void session.start().catch((err: unknown) => {
            logger.error('Session start failed', {
                meetingId: payload.meetingId,
                error: err instanceof Error ? err.message : String(err),
            });
        });
        return session;
    }

    destroy(meetingId: string): void {
        const session = this.sessions.get(meetingId);
        if (session) {
            session.stop();
            this.sessions.delete(meetingId);
        }
    }

    get(meetingId: string): TranscriptSession | undefined {
        return this.sessions.get(meetingId);
    }

    activeCount(): number {
        return this.sessions.size;
    }

    list(): string[] {
        return Array.from(this.sessions.keys());
    }
}
