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
