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

// sinks.ts — where transcript chunks are delivered.
//
// A sink is a full URL that receives each chunk as an HTTP POST (see docs/CONTRACT.md),
// optionally with a Bearer secret. Sinks come from the environment (defaults for every
// session) or from the `sink` field of POST /session/start (that session only).

import { z } from 'zod';

const HTTP_URL = /^https?:\/\//i;

// Environment sinks may be http(s) or file:// (a directory that gets one <meetingId>.jsonl per meeting).
export const SinkSchema = z.object({
    url: z.string().url().refine((u) => HTTP_URL.test(u) || /^file:\/\/\//i.test(u), 'sink url must be http(s) or file:///<dir>'),
    secret: z.string().optional(),
});

// A session's sink comes from a caller, so it may only be http(s): never a path on this host.
export const SessionSinkSchema = SinkSchema.refine((s) => HTTP_URL.test(s.url), {
    message: 'a session sink must be http(s)',
    path: ['url'],
});

export function isFileSink(sink: Sink): boolean {
    return sink.url.toLowerCase().startsWith('file://');
}

export type Sink = z.infer<typeof SinkSchema>;

export interface ResolvedSinks {
    sinks: Sink[];
    /** Set when the deprecated BBBTRANSCRIPT_AIBOT_* variables contributed a sink. */
    deprecation?: string;
}

function trimmed(v: string | undefined): string {
    return v?.trim() ?? '';
}

/**
 * Default sinks from the environment:
 *  - BBBTRANSCRIPT_SINK_URL / BBBTRANSCRIPT_SINK_SECRET: one sink
 *  - BBBTRANSCRIPT_SINKS: JSON array of {url, secret?}, for several sinks
 *  - BBBTRANSCRIPT_AIBOT_URL / _SECRET (deprecated): sink at <url>/transcript/chunk
 * Invalid entries throw, so a bad configuration fails at startup rather than silently dropping text.
 */
export function resolveDefaultSinks(env: NodeJS.ProcessEnv = process.env): ResolvedSinks {
    const sinks: Sink[] = [];

    const url = trimmed(env.BBBTRANSCRIPT_SINK_URL);
    if (url) {
        sinks.push(SinkSchema.parse({ url, secret: trimmed(env.BBBTRANSCRIPT_SINK_SECRET) || undefined }));
    }

    const list = trimmed(env.BBBTRANSCRIPT_SINKS);
    if (list) {
        let parsed: unknown;
        try {
            parsed = JSON.parse(list);
        } catch {
            throw new Error('BBBTRANSCRIPT_SINKS is not valid JSON');
        }
        sinks.push(...z.array(SinkSchema).parse(parsed));
    }

    let deprecation: string | undefined;
    const aibotUrl = trimmed(env.BBBTRANSCRIPT_AIBOT_URL);
    if (aibotUrl) {
        sinks.push(SinkSchema.parse({
            url: `${aibotUrl.replace(/\/+$/, '')}/transcript/chunk`,
            secret: trimmed(env.BBBTRANSCRIPT_AIBOT_SECRET) || undefined,
        }));
        deprecation =
            'BBBTRANSCRIPT_AIBOT_URL/BBBTRANSCRIPT_AIBOT_SECRET are deprecated: ' +
            'use BBBTRANSCRIPT_SINK_URL (full URL, e.g. <url>/transcript/chunk) and BBBTRANSCRIPT_SINK_SECRET';
    }

    // Drop duplicate URLs (e.g. old and new variables both set).
    const seen = new Set<string>();
    const unique = sinks.filter((s) => (seen.has(s.url) ? false : (seen.add(s.url), true)));
    return { sinks: unique, deprecation };
}

/** Host and path only, so logs never carry query strings or credentials. */
export function describeSink(sink: Sink): string {
    try {
        const u = new URL(sink.url);
        return isFileSink(sink) ? `file://${u.pathname}` : `${u.origin}${u.pathname}`;
    } catch {
        return '(invalid url)';
    }
}
