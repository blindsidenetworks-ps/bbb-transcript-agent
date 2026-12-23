# bbb-transcript-agent — Architecture Document

**Version:** 0.2.0
**Status:** Active development
**Last updated:** 2026-05-12

---

## Overview

bbb-transcript-agent is a Node.js/TypeScript service that captures the
presenter's live audio from a BBB meeting, buffers and transcribes it using
Whisper, and delivers rolling transcript chunks to bbb-ai-bot via HTTP.

It supports two audio source backends, selected per session:

- **LiveKit** — subscribes to the presenter's audio track in a LiveKit room
  using the LiveKit Server SDK. Required when BBB is configured to use LiveKit
  for WebRTC audio.
- **FreeSWITCH** — connects to FreeSWITCH via ESL (Event Socket Layer),
  identifies the presenter's conference channel, and captures audio via
  `mod_audio_fork`. Used when BBB is running the standard FreeSWITCH audio
  stack (the default in most BBB 3.x installations).

Both backends feed the same downstream pipeline: `AudioBuffer` →
`WhisperClient` → `TranscriptChunkSender`. The audio source selection is
transparent to everything downstream.

It is a single-purpose audio pipeline. It has no LLM calls, no BBB chat
access, and no primary session orchestration logic. It is always started and
stopped by bbb-ai-bot, which remains the system-of-record for meeting
lifecycle.

---

## Stack

- TypeScript, strict mode
- Node.js 20 LTS
- LiveKit Server SDK for Node.js (`livekit-server-sdk`) — LiveKit room subscription
- `esl` npm package — FreeSWITCH Event Socket Layer client
- `ws` npm package — WebSocket server for `mod_audio_fork` audio stream reception
- `openai` npm package — Whisper API calls (or local Whisper via HTTP)
- Express — HTTP server (webhook receiver + transcript delivery)
- Zod — payload validation

---

## Runtime Behaviour

The service runs as a long-lived process. It holds an in-memory registry of
active sessions. Each session has its own audio source connection and audio
buffer. Sessions are created and destroyed via webhook.

```
Process starts
  → Express HTTP server starts (port: BBBTRANSCRIPT_PORT)
  → SessionRegistry initialised (empty)

POST /session/start received from bbb-ai-bot
  → SessionRegistry.create(meetingId, sessionConfig)
  → TranscriptSession starts:
      AudioSourceConnector selected based on audioSource field:
        'livekit'     → LiveKitConnector.connect(roomName, livekitUrl, token)
        'freeswitch'  → FreeSwitchConnector.connect(meetingId, eslConfig)
      AudioBuffer initialised for this session
      WhisperClient ready

Audio arrives (presenter track / presenter channel)
  → AudioBuffer.append(audioChunk)
  → every 30s: WhisperClient.transcribe(buffer) → text
  → TranscriptChunkSender.post(meetingId, text, timestamp) to bbb-ai-bot

POST /session/end received from bbb-ai-bot
  → SessionRegistry.destroy(meetingId)
  → Audio source connection closed, AudioBuffer discarded
```

---

## Internal Structure

```
packages/bbb-transcript-agent/
├── src/
│   ├── index.ts                  entry point, starts Express server
│   ├── WebhookReceiver.ts        POST /session/start, /session/end
│   ├── SessionRegistry.ts        in-memory map of active TranscriptSessions
│   ├── TranscriptSession.ts      one instance per active meeting; selects audio source
│   ├── AudioSourceConnector.ts   interface: connect(), disconnect(), onAudioFrame
│   ├── LiveKitConnector.ts       AudioSourceConnector impl — LiveKit room subscription
│   ├── FreeSwitchConnector.ts    AudioSourceConnector impl — ESL + mod_audio_fork
│   ├── AudioBuffer.ts            accumulates PCM audio, manages 30s window
│   ├── WhisperClient.ts          sends audio to Whisper, returns text
│   ├── TranscriptChunkSender.ts  POSTs TranscriptChunk to bbb-ai-bot
│   └── types.ts                  SessionStartPayload, TranscriptChunk, etc.
├── docs/
│   ├── CONTEXT.md
│   ├── ARCHITECTURE.md
│   └── ROADMAP.md
├── test/
│   └── integration.ts            end-to-end integration test script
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
One instance per active BBB meeting. Selects and owns the lifecycle of one
`AudioSourceConnector` (LiveKit or FreeSWITCH) based on the `audioSource`
field in the session start payload. Starts the transcription loop on creation.
Tears down cleanly on destruction, with no state leak.

### AudioSourceConnector (interface)
```typescript
interface AudioSourceConnector {
    connect(): Promise<void>;
    disconnect(): void;
}
```
Implemented by `LiveKitConnector` and `FreeSwitchConnector`. Both deliver raw
PCM audio frames via an `onAudioFrame(pcm: Buffer) => void` callback passed at
construction time.

### LiveKitConnector
Implements `AudioSourceConnector`. Connects to the LiveKit room as a passive
subscriber using the LiveKit Node.js SDK. Identifies the presenter/moderator
participant by the `presenterIdentity` field passed in the session start
payload. Subscribes only to that participant's audio track. Emits raw PCM
audio frames to AudioBuffer. Handles reconnection on transient LiveKit
disconnects.

### FreeSwitchConnector
Implements `AudioSourceConnector`. Used when BBB is configured with FreeSWITCH
audio (the default in most BBB 3.x installations).

Connection flow:
1. Connects to FreeSWITCH ESL (Event Socket Layer) using host, port, and
   password from environment config.
2. Subscribes to `CUSTOM conference::maintenance` events and filters for the
   BBB conference matching the session's `meetingId`.
3. When the presenter/moderator joins the conference, captures their channel
   UUID from the `CONFERENCE_MEMBER_ADD` event (filtered by `Caller-Role:
   moderator`).
4. Starts a local WebSocket server on an ephemeral port.
5. Issues `uuid_audio_fork <channelUUID> ws://localhost:<port> mono 16k start`
   via ESL to begin receiving the presenter's raw audio stream.
6. Forwards received PCM frames to `AudioBuffer` via `onAudioFrame`.
7. On presenter disconnect or ESL drop, pauses audio ingestion and resumes
   when the presenter or a new moderator rejoins.

Requires `mod_audio_fork` to be loaded in the BBB FreeSWITCH instance.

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

For LiveKit audio source:
```json
{
  "meetingId": "abc-123",
  "audioSource": "livekit",
  "presenterIdentity": "user-id-of-moderator",
  "subject": "Mathematics Grade 10",
  "language": "en"
}
```

For FreeSWITCH audio source:
```json
{
  "meetingId": "abc-123",
  "audioSource": "freeswitch",
  "presenterIdentity": "user-id-of-moderator",
  "subject": "Mathematics Grade 10",
  "language": "en"
}
```

`audioSource` defaults to `"livekit"` when omitted (backwards compatible).
FreeSWITCH connection parameters (ESL host/port/password) are read from
environment variables — they are not passed per-session, as they are the same
for all sessions on a given BBB server.

Authorization: `Bearer {BBBTRANSCRIPT_WEBHOOK_SECRET}`

**POST /session/end**
```json
{
  "meetingId": "abc-123"
}
```
Authorization: `Bearer {BBBTRANSCRIPT_WEBHOOK_SECRET}`

---

### Outbound: Transcript Chunk (to a sink)

> Superseded by [CONTRACT.md](CONTRACT.md): sinks are generic (`BBBTRANSCRIPT_SINK_*`); `BBBTRANSCRIPT_AIBOT_*` is deprecated but still maps to a sink at `<url>/transcript/chunk`. The example below is the original format (fields `version`, `userId`, `source`, `language`, `subject` were added).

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
# Server
BBBTRANSCRIPT_PORT                  # HTTP server port (default: 4000)
BBBTRANSCRIPT_LOG_LEVEL             # debug | info | warn | error

# Auth
BBBTRANSCRIPT_WEBHOOK_SECRET        # shared secret — validates inbound webhooks from bbb-ai-bot
BBBTRANSCRIPT_AIBOT_URL             # base URL of bbb-ai-bot (e.g. http://localhost:3200)
BBBTRANSCRIPT_AIBOT_SECRET          # shared secret — authenticates outbound posts to bbb-ai-bot /transcript/chunk

# Whisper
BBBTRANSCRIPT_WHISPER_PROVIDER      # openai | local
BBBTRANSCRIPT_WHISPER_API_KEY       # required if provider = openai
BBBTRANSCRIPT_WHISPER_LOCAL_URL     # required if provider = local (e.g. http://localhost:9000)
BBBTRANSCRIPT_WHISPER_MODEL         # whisper-1 or local model name
BBBTRANSCRIPT_CHUNK_INTERVAL_MS     # audio chunk duration in ms (default: 30000)

# LiveKit audio source (required when audioSource=livekit or omitted)
BBBTRANSCRIPT_LIVEKIT_URL           # LiveKit WebSocket URL (e.g. wss://livekit.example.com)
BBBTRANSCRIPT_LIVEKIT_API_KEY       # LiveKit API key — used to generate session tokens
BBBTRANSCRIPT_LIVEKIT_API_SECRET    # LiveKit API secret — used to generate session tokens

# FreeSWITCH audio source (required when audioSource=freeswitch)
BBBTRANSCRIPT_FREESWITCH_ESL_HOST   # FreeSWITCH ESL host (default: 127.0.0.1)
BBBTRANSCRIPT_FREESWITCH_ESL_PORT   # FreeSWITCH ESL port (default: 8021)
BBBTRANSCRIPT_FREESWITCH_ESL_PASSWORD # FreeSWITCH ESL password (set in freeswitch/autoload_configs/event_socket.conf.xml)
BBBTRANSCRIPT_FREESWITCH_FORK_PORT  # local WebSocket port for mod_audio_fork stream (default: 0 = ephemeral)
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

**LiveKit token:** The LiveKit JWT is generated server-side by bbb-transcript-agent
itself using `BBBTRANSCRIPT_LIVEKIT_API_KEY` and `BBBTRANSCRIPT_LIVEKIT_API_SECRET`.
These credentials are held only in the transcript-agent process environment and
are never forwarded to bbb-ai-bot or the browser.

**FreeSWITCH ESL password:** The ESL password grants administrative access to
FreeSWITCH. It must be stored in `BBBTRANSCRIPT_FREESWITCH_ESL_PASSWORD` and
never logged or forwarded. The connection to ESL is local-only
(127.0.0.1:8021 by default) and never crosses a network boundary.

---

## Failure Modes

| Failure | Behaviour |
|---|---|
| LiveKit connection drops | LiveKitConnector reconnects with exponential backoff. Session remains active. |
| FreeSWITCH ESL connection drops | FreeSwitchConnector reconnects with exponential backoff. Audio paused until reconnected. |
| Presenter leaves FreeSWITCH conference | Audio ingestion pauses. Resumes when a moderator rejoins the conference. |
| mod_audio_fork not installed | FreeSwitchConnector logs error at session start; session is created but produces no audio. |
| Whisper API timeout | Chunk is skipped. Log metadata. Session continues. |
| Whisper returns empty text | Chunk is skipped silently. No POST to bbb-ai-bot. |
| bbb-ai-bot unreachable | One retry after 2s. Drop chunk. Log warning. |
| /session/end not received | Session is cleaned up on process shutdown. No orphaned sessions survive restart. |
| Duplicate /session/start for same meetingId | SessionRegistry rejects; returns 409 Conflict. |

---

## Deployment

bbb-transcript-agent runs as an independent Node.js process alongside
bbb-ai-bot on the same server as BBB. It requires network access to:

- **LiveKit** (WSS) — when using the LiveKit audio source
- **FreeSWITCH ESL** (127.0.0.1:8021) — when using the FreeSWITCH audio source; local-only
- Whisper API or local Whisper endpoint (HTTPS/HTTP)
- bbb-ai-bot (HTTP, internal network)

It does not require access to BBB APIs, Redis, or any database.

```
[ bbb-ai-bot ]
      |
      | POST /session/start (audioSource: livekit | freeswitch)
      | POST /session/end
      v
[ bbb-transcript-agent ]
      |                      ← POST /transcript/chunk
      v
[ bbb-ai-bot → EngagementManager → BBB chat ]

Audio source (selected per session):

  LiveKit path:               FreeSWITCH path:
  ┌─────────────┐             ┌──────────────────────┐
  │   LiveKit   │             │ FreeSWITCH (ESL 8021)│
  │  (WSS room) │             │  mod_audio_fork       │
  └──────┬──────┘             └──────────┬───────────┘
         │ PCM frames                    │ PCM frames (WebSocket)
         └──────────────┬────────────────┘
                        v
               [ AudioBuffer → WhisperClient → TranscriptChunkSender ]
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
