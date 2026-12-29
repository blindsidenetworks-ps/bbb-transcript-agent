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

// types.ts — shared types and Zod schemas for bbb-transcript-agent

import { z } from 'zod';
import { SessionSinkSchema } from './sinks.js';

export const SessionStartPayloadSchema = z.object({
    meetingId: z.string().min(1),
    presenterIdentity: z.string().min(1),
    audioSource: z.enum(['livekit', 'freeswitch']).default('livekit'),
    // FreeSWITCH conference name (voice bridge number, e.g. "75832").
    // Required when audioSource='freeswitch'. If omitted, meetingId is used as fallback.
    freeswitchConferenceName: z.string().optional(),
    subject: z.string().optional(),
    language: z.string().optional(),
    // Where this session's chunks go. When set, replaces the configured default sinks.
    sink: SessionSinkSchema.optional(),
});

export const SessionEndPayloadSchema = z.object({
    meetingId: z.string().min(1),
});

export const MediaStartPayloadSchema = z.object({
    meetingId: z.string().min(1),
    url: z.string().url(),
    seekSeconds: z.number().nonnegative().default(0),
    playbackRate: z.number().positive().default(1.0),
});

export const MediaStopPayloadSchema = z.object({
    meetingId: z.string().min(1),
});

export const TranscriptChunkSchema = z.object({
    meetingId: z.string().min(1),
    text: z.string(),
    timestamp: z.string(),
    sequenceNumber: z.number().int().nonnegative(),
    version: z.number().int().positive().optional(),
    userId: z.string().optional(),
    language: z.string().optional(),
    subject: z.string().optional(),
    source: z.enum(['presenter', 'media']).optional(),
});

export type SessionStartPayload = z.infer<typeof SessionStartPayloadSchema>;
export type SessionEndPayload = z.infer<typeof SessionEndPayloadSchema>;
export type MediaStartPayload = z.infer<typeof MediaStartPayloadSchema>;
export type MediaStopPayload = z.infer<typeof MediaStopPayloadSchema>;
export type TranscriptChunk = z.infer<typeof TranscriptChunkSchema>;
