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

// TranscriptChunkSender.ts — POSTs transcript chunks (docs/CONTRACT.md) to every configured sink

import { Logger } from './logger.js';
import { appendFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import * as path from 'node:path';
import { describeSink, isFileSink, resolveDefaultSinks, type Sink } from './sinks.js';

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

    /** Append one JSON line to <dir>/<meetingId>.jsonl (dir 0700, file 0600). Never throws. */
    private async writeFile(sink: Sink, body: string, meetingId: string, sequenceNumber: number): Promise<void> {
        const dir = fileURLToPath(sink.url);
        // meeting ids are caller-chosen: keep the name to a safe, single path segment
        const name = meetingId.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '_') || '_';
        try {
            await mkdir(dir, { recursive: true, mode: 0o700 });
            await appendFile(path.join(dir, `${name}.jsonl`), `${body}\n`, { mode: 0o600 });
            logger.info('Chunk delivered', { meetingId, sequenceNumber, sink: describeSink(sink) });
        } catch (err) {
            logger.warn('Chunk file write failed', {
                meetingId,
                sequenceNumber,
                sink: describeSink(sink),
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }

    private async deliver(sink: Sink, body: string, meetingId: string, sequenceNumber: number): Promise<void> {
        if (isFileSink(sink)) {
            return this.writeFile(sink, body, meetingId, sequenceNumber);
        }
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
