// types.ts — shared types and Zod schemas for bbb-transcript-agent

import { z } from 'zod';

export const SessionStartPayloadSchema = z.object({
    meetingId: z.string().min(1),
    presenterIdentity: z.string().min(1),
    audioSource: z.enum(['livekit', 'freeswitch']).default('livekit'),
    // FreeSWITCH conference name (voice bridge number, e.g. "75832").
    // Required when audioSource='freeswitch'. If omitted, meetingId is used as fallback.
    freeswitchConferenceName: z.string().optional(),
    subject: z.string().optional(),
    language: z.string().optional(),
});

export const SessionEndPayloadSchema = z.object({
    meetingId: z.string().min(1),
});

export const TranscriptChunkSchema = z.object({
    meetingId: z.string().min(1),
    text: z.string(),
    timestamp: z.string(),
    sequenceNumber: z.number().int().nonnegative(),
});

export type SessionStartPayload = z.infer<typeof SessionStartPayloadSchema>;
export type SessionEndPayload = z.infer<typeof SessionEndPayloadSchema>;
export type TranscriptChunk = z.infer<typeof TranscriptChunkSchema>;
