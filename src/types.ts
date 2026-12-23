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
