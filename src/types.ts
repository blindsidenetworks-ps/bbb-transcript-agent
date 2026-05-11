// types.ts — shared types for bbb-transcript-agent

// Payload received from bbb-ai-bot on POST /session/start
export interface SessionStartPayload {
    meetingId: string;
    livekitUrl: string;
    livekitToken: string;
    presenterIdentity: string;
    subject?: string;
    language?: string;
}

// Payload received from bbb-ai-bot on POST /session/end
export interface SessionEndPayload {
    meetingId: string;
}

// Payload sent to bbb-ai-bot on POST /transcript/chunk
export interface TranscriptChunk {
    meetingId: string;
    text: string;
    timestamp: string;
    sequenceNumber: number;
}
