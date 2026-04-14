# bbb-transcript-agent — Architecture Document

**Version:** 0.1.0
**Status:** Pre-implementation
**Last updated:** 2026-04

---

## Overview

bbb-transcript-agent is a Node.js/TypeScript service that subscribes to a
LiveKit room's presenter audio track, buffers and transcribes audio using
Whisper, and delivers rolling transcript chunks to bbb-ai-bot via HTTP.

It is a single-purpose audio pipeline. It has no LLM calls, no BBB chat
access, and no primary session orchestration logic. It is always started and
stopped by bbb-ai-bot, which remains the system-of-record for meeting
lifecycle.

---

## Stack

- TypeScript, strict mode
- Node.js 20 LTS
- LiveKit Server SDK for Node.js (`livekit-server-sdk`) — room subscription
- LiveKit protocol client — audio track ingestion
- `openai` npm package — Whisper API calls (or local Whisper via HTTP)
- Express — HTTP server (webhook receiver + transcript delivery)
- Zod — payload validation

---

## Runtime Behaviour

The service runs as a long-lived process. It holds an in-memory registry of
active sessions. Each session has its own LiveKit room connection and audio
buffer. Sessions are created and destroyed via webhook.

```
Process starts
  → Express HTTP server starts (port: BBBTRANSCRIPT_PORT)
  → SessionRegistry initialised (empty)

POST /session/start received from bbb-ai-bot
  → SessionRegistry.create(meetingId, livekitConfig)
  → TranscriptSession starts:
      LiveKitConnector.connect(roomName, livekitUrl, livekitToken)
      AudioBuffer initialised for this session
      WhisperClient ready

LiveKit audio arrives (presenter track)
  → AudioBuffer.append(audioChunk)
  → every 30s: WhisperClient.transcribe(buffer) → text
  → TranscriptChunkSender.post(meetingId, text, timestamp) to bbb-ai-bot

POST /session/end received from bbb-ai-bot
  → SessionRegistry.destroy(meetingId)
  → LiveKit connection closed, AudioBuffer discarded
```

---

## Internal Structure

```
packages/bbb-transcript-agent/
├── src/
│   ├── index.ts                  entry point, starts Express server
│   ├── WebhookReceiver.ts        POST /session/start, /session/end
│   ├── SessionRegistry.ts        in-memory map of active TranscriptSessions
│   ├── TranscriptSession.ts      one instance per active meeting
│   ├── LiveKitConnector.ts       connects to LiveKit, subscribes to presenter track
│   ├── AudioBuffer.ts            accumulates PCM audio, manages 30s window
│   ├── WhisperClient.ts          sends audio to Whisper, returns text
│   ├── TranscriptChunkSender.ts  POSTs TranscriptChunk to bbb-ai-bot
│   └── types.ts                  SessionStartPayload, TranscriptChunk, etc.
├── docs/
│   ├── CONTEXT.md
│   ├── ARCHITECTURE.md
│   └── ROADMAP.md
├── package.json
├── tsconfig.json
└── .env.example
```

---

## Component Responsibilities

### WebhookReceiver
Express route handler. Validates Bearer token on all incoming requests.
Accepts `POST /session/start` and `POST /session/end`. Delegates to
SessionRegistry. Returns 200 on success, 401 on auth failure, 422 on
invalid payload.

### SessionRegistry
In-memory Map of `meetingId → TranscriptSession`. Creates and destroys
sessions. Prevents duplicate sessions for the same meetingId. Exposes
`getSession(meetingId)` for health/debug endpoints.

### TranscriptSession
One instance per active BBB meeting. Owns the lifecycle of a single
LiveKit connection and its associated AudioBuffer. Starts the transcription
loop on creation. Tears down cleanly on destruction, with no state leak.

### LiveKitConnector
Connects to the LiveKit room as a passive subscriber using the LiveKit
Node.js SDK. Identifies the presenter/moderator participant by role metadata
passed in the session start payload. Subscribes only to that participant's
audio track. Emits raw PCM audio frames to AudioBuffer. Handles reconnection
on transient LiveKit disconnects.

### AudioBuffer
Accumulates PCM audio frames from LiveKitConnector. Maintains a rolling
30-second window. Exposes `flush()` which returns the buffered audio as a
WAV blob and resets the buffer. Called on the transcription interval timer.

### WhisperClient
Receives a WAV blob from AudioBuffer. Sends it to Whisper (OpenAI API or
local Whisper endpoint). Returns plain text. Handles errors gracefully —
on failure, logs metadata only (never audio content) and skips the chunk
rather than crashing the session.

### TranscriptChunkSender
POSTs a `TranscriptChunk` to bbb-ai-bot's `POST /transcript/chunk` endpoint.
Authenticates with a shared secret Bearer token. On failure, retries once
after 2 seconds, then drops the chunk and logs. Does not queue or buffer
failed chunks.

---

## API Contracts

### Inbound: Session Lifecycle Webhooks (from bbb-ai-bot)

**POST /session/start**
```json
{
  "meetingId": "abc-123",
  "livekitUrl": "wss://livekit.your-server.com",
  "livekitToken": "<jwt signed by bbb-ai-bot>",
  "presenterIdentity": "user-id-of-moderator",
  "subject": "Mathematics Grade 10",
  "language": "en"
}
```
Authorization: `Bearer {BBBTRANSCRIPT_WEBHOOK_SECRET}`

**POST /session/end**
```json
{
  "meetingId": "abc-123"
}
```
Authorization: `Bearer {BBBTRANSCRIPT_WEBHOOK_SECRET}`

---

### Outbound: Transcript Chunk (to bbb-ai-bot)

**POST {BBBTRANSCRIPT_AIBOT_URL}/transcript/chunk**
```json
{
  "meetingId": "abc-123",
  "text": "...transcribed speech from the last 30 seconds...",
  "timestamp": "2026-03-27T15:45:00Z",
  "sequenceNumber": 12
}
```
Authorization: `Bearer {BBBTRANSCRIPT_AIBOT_SECRET}`

---

## Compatibility With Current Stack

bbb-transcript-agent fits the current stack only if the upstream contracts
are made explicit:

1. `bbb-plugin-server` currently starts `bbb-ai-bot` with the ai-participant
  payload defined by `AiParticipantStartPayload`: `meetingId`,
  `meetingExternalId`, `skillId`, `botName`, optional `subject`,
  `language`, `customInstructions`, `institution`, `role`, and optional
  `llm` override.
2. That upstream payload does not currently include transcript-agent fields
  such as `livekitUrl`, `livekitToken`, `presenterIdentity`,
  `engagementEnabled`, `engagementIntervalSeconds`, or `engagementMode`.
3. Therefore `bbb-ai-bot` must assemble the transcript-agent `/session/start`
  payload from its own session state plus LiveKit configuration and
  credentials. Transcript-agent must not assume those fields already exist
  in the webhook it receives from `bbb-plugin-server`.
4. If engagement controls are intended to come from LMS config, the
  ai-participant payload contracts in both `bbb-plugin-server` and
  `bbb-ai-bot` must be extended accordingly.

This keeps the dependency chain intact:

`bbb-plugin-server` → `bbb-ai-bot` → `bbb-transcript-agent`

---

## Environment Variables

```
BBBTRANSCRIPT_PORT                  # HTTP server port (default: 4000)
BBBTRANSCRIPT_WEBHOOK_SECRET        # shared secret — validates inbound webhooks from bbb-ai-bot
BBBTRANSCRIPT_AIBOT_URL             # base URL of bbb-ai-bot (e.g. http://localhost:3000)
BBBTRANSCRIPT_AIBOT_SECRET          # shared secret — authenticates outbound posts to bbb-ai-bot /transcript/chunk
BBBTRANSCRIPT_WHISPER_PROVIDER      # openai | local
BBBTRANSCRIPT_WHISPER_API_KEY       # required if provider = openai
BBBTRANSCRIPT_WHISPER_LOCAL_URL     # required if provider = local (e.g. http://localhost:9000)
BBBTRANSCRIPT_WHISPER_MODEL         # whisper-1 or local model name
BBBTRANSCRIPT_CHUNK_INTERVAL_MS     # audio chunk duration in ms (default: 30000)
BBBTRANSCRIPT_LOG_LEVEL             # debug | info | warn | error
```

---

## Security Model

**Inbound authentication:** All webhook endpoints require
`Authorization: Bearer {BBBTRANSCRIPT_WEBHOOK_SECRET}`. Requests without
a valid token return 401 immediately, before any payload parsing.

**Outbound authentication:** All POST requests to bbb-ai-bot include
`Authorization: Bearer {BBBTRANSCRIPT_AIBOT_SECRET}`, matching the
shared-secret pattern already used between internal services. `bbb-ai-bot`
should validate this with a dedicated transcript-agent ingress secret rather
than implicitly reusing unrelated webhook credentials.

**No audio persistence:** Audio buffers exist only in memory. No WAV files
are written to disk at any point. On session end, all buffers are
garbage-collected.

**No transcript persistence:** Transcript text is never written to disk
or logged. Only metadata (meetingId, sequenceNumber, timestamp) appears
in logs.

**LiveKit token:** The LiveKit JWT is generated by bbb-ai-bot (which has
access to the LiveKit API secret) and passed to bbb-transcript-agent in the
session start payload. bbb-transcript-agent never holds the LiveKit API
secret directly.

---

## Failure Modes

| Failure | Behaviour |
|---|---|
| LiveKit connection drops | LiveKitConnector reconnects with exponential backoff. Session remains active. |
| Whisper API timeout | Chunk is skipped. Log metadata. Session continues. |
| Whisper returns empty text | Chunk is skipped silently. No POST to bbb-ai-bot. |
| bbb-ai-bot unreachable | One retry after 2s. Drop chunk. Log warning. |
| /session/end not received | Session is cleaned up on process shutdown. No orphaned sessions survive restart. |
| Duplicate /session/start for same meetingId | SessionRegistry rejects; returns 409 Conflict. |

---

## Deployment

bbb-transcript-agent runs as an independent Node.js process alongside
bbb-ai-bot. It requires network access to:

- LiveKit server (WSS)
- Whisper API or local Whisper endpoint (HTTPS/HTTP)
- bbb-ai-bot (HTTP, internal network)

It does not require access to BBB APIs, Redis, or any database.

```
[ bbb-ai-bot ]         ← sends /session/start, /session/end
      |
      v
[ bbb-transcript-agent ]   ← sends /transcript/chunk
      |                    ← connects to LiveKit
      v
[ LiveKit ]            ← audio stream source
      |
      v
[ Whisper ]            ← transcription
```

---

## bbb-ai-bot Changes Required

bbb-ai-bot requires the following additions to support this service.
These are not implemented in bbb-transcript-agent itself.

**New inbound endpoint:**
`POST /transcript/chunk` — receives TranscriptChunk payloads and passes
them to the EngagementManager of the relevant BotSession.

**New outbound notification:**
On `/session/start`, bbb-ai-bot forwards a trimmed session start payload
to bbb-transcript-agent if `engagementEnabled: true` in the session config.
That payload must be assembled inside bbb-ai-bot from:

- the existing ai-participant session config received from bbb-plugin-server
- transcript/engagement settings accepted by bbb-ai-bot
- LiveKit URL/token and presenter identity resolved by bbb-ai-bot

**New bbb-ai-bot config required:**
- `BBBAIBOT_TRANSCRIPT_AGENT_URL`
- `BBBAIBOT_TRANSCRIPT_AGENT_WEBHOOK_SECRET`
  must match `BBBTRANSCRIPT_WEBHOOK_SECRET`
- `BBBAIBOT_TRANSCRIPT_AGENT_INGRESS_SECRET`
  must match `BBBTRANSCRIPT_AIBOT_SECRET`

**Current bbb-ai-bot contract changes required:**
- extend `SessionStartRequest` / `SessionConfig` to accept transcript
  engagement settings if they are configurable per meeting
- add transcript chunk validation and routing in `WebhookReceiver`
- add a forwarder for transcript-agent `/session/start` and `/session/end`
- resolve or generate LiveKit credentials for transcript-agent

**New internal components:**
- `EngagementManager` in `BotSession` — accumulates chunks, manages trigger
  logic, calls LLM with engagement skill, fires questions via BotClient
- `paip-skill-engagement` — new skill JSON file for question generation

**New config fields (passed through from LMS):**
```json
{
  "engagementEnabled": true,
  "engagementIntervalSeconds": 120,
  "engagementMode": "adaptive"
}
```

## Other Component Changes Required

### bbb-plugin-server

Only required if transcript engagement is LMS-controlled instead of globally
configured in bbb-ai-bot.

- Extend `AiParticipantStartPayload` and `AiParticipantPayloadBuilder` to
  forward transcript engagement fields.
- Update ai-participant actuator docs so LMS authors know those fields are
  supported.

### Top-level monorepo docs

- Update the master `ARCHITECTURE.md` so transcript-agent appears as an
  optional downstream service of `bbb-ai-bot`, not as a direct consumer of
  `bbb-plugin-server`.
