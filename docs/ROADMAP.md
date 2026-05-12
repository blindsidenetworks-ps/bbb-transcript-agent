# bbb-transcript-agent — Roadmap and Implementation Plan

**Version:** 0.1.0
**Status:** Complete (all 9 steps done)
**Last updated:** 2026-05-12 (Step 9 added — FreeSWITCH audio source)

---

## Checklist

- [x] **Step 1** — Project scaffold (package.json, tsconfig, .env.example, Express /health, module stubs)
- [x] **Step 2** — WebhookReceiver + SessionRegistry (Bearer auth, POST /session/start/end, Zod validation, 10 integration tests)
- [x] **Step 3** — AudioBuffer + WhisperClient (WAV flush, OpenAI + local providers, 17 unit tests)
- [x] **Step 4** — LiveKitConnector + TranscriptSession loop (audio ingestion, 30s interval, exponential backoff reconnect)
- [x] **Step 5** — TranscriptChunkSender (POST to bbb-ai-bot, one retry, GET /sessions/active)
- [x] **Step 6** — bbb-ai-bot: POST /transcript/chunk + TranscriptForwarder + BotSession.onTranscriptChunk
- [x] **Step 6A** — bbb-plugin-server: optional LMS engagement payload extension
- [x] **Step 7** — bbb-ai-bot: EngagementManager (TranscriptBuffer, TriggerScheduler, engagement skill)
- [x] **Step 8** — Integration testing + hardening (end-to-end, edge cases, optional UI indicator)
- [x] **Step 9** — FreeSWITCH audio source (AudioSourceConnector interface, FreeSwitchConnector, dual-backend support)

---

## Overview

This roadmap covers the first iteration of bbb-transcript-agent: a complete,
end-to-end pipeline from live audio to questions firing in BBB public chat.
It is structured as sequential steps, each with a defined scope and a
Copilot prompt to drive implementation.

Steps 1–5 cover the bbb-transcript-agent service itself.
Steps 6–8 cover the changes required in bbb-ai-bot to complete the loop.

Each step is independently testable before moving to the next.

---

## Cross-Component Prerequisites

Before implementation starts, align the contracts across the existing stack:

1. `bbb-ai-bot` currently does not expose transcript endpoints or transcript
   session forwarding, and its `SessionStartRequest` / `SessionConfig` types
   do not yet include engagement settings.
2. `bbb-plugin-server` currently forwards only the core ai-participant bot
   settings. If engagement should be LMS-controlled, extend the
   ai-participant actuator payload contract to carry those fields.
3. Use dedicated transcript-agent secrets in `bbb-ai-bot` instead of reusing
   `BBBAIBOT_WEBHOOK_SECRET`.

These are not blockers for scaffolding Steps 1–5, but they are prerequisites
for a correct end-to-end integration.

---

## Iteration 1 — End-to-End Pipeline

### ~~Step 1 — Project Scaffold~~ ✓ DONE

**Scope:** Create the package structure, TypeScript config, dependencies,
and environment variable wiring. No logic yet — just a compiling, runnable
Express server with health check.

**Deliverables:**
- `packages/bbb-transcript-agent/` directory structure as per ARCHITECTURE.md
- `package.json` with correct dependencies
- `tsconfig.json` (strict, targeting Node 20)
- `.env.example` with all variables from ARCHITECTURE.md
- `src/index.ts` — starts Express, listens on `BBBTRANSCRIPT_PORT`, serves `GET /health`
- All other `src/` files created as empty stubs with exported class skeletons

---

#### Copilot Prompt — Step 1

```
We are building a new Node.js/TypeScript service called bbb-transcript-agent
inside a monorepo at packages/bbb-transcript-agent/.

Read docs/ARCHITECTURE.md and docs/CONTEXT.md before starting.

Task: Scaffold the project.

1. Create packages/bbb-transcript-agent/package.json with:
   - name: "bbb-transcript-agent"
   - Node.js 20 LTS
   - TypeScript strict mode
   - Dependencies: express, zod, livekit-server-sdk, openai, dotenv, winston
   - Dev dependencies: @types/express, @types/node, ts-node, tsx, typescript

2. Create tsconfig.json:
   - target: ES2022, module: NodeNext, strict: true
   - outDir: dist, rootDir: src
   - Exclude: node_modules, dist

3. Create .env.example listing all environment variables from ARCHITECTURE.md
   with placeholder values and one-line comments.

4. Create src/index.ts:
   - Load dotenv
   - Start an Express server on BBBTRANSCRIPT_PORT (default 4000)
   - Register GET /health returning { status: "ok", service: "bbb-transcript-agent" }
   - Log startup with winston at info level

5. Create empty stub files for every module listed in ARCHITECTURE.md internal
   structure. Each file should export an empty class with the correct name and
   a constructor that accepts no arguments. No implementation yet.

Do not implement any logic beyond the health endpoint.
The service must compile with tsc --noEmit with zero errors.
```

---

### ~~Step 2 — Webhook Receiver and Session Registry~~ ✓ DONE

**Scope:** Implement `WebhookReceiver` and `SessionRegistry`. The service
can now accept and store session start/end events. No LiveKit or Whisper yet.

**Deliverables:**
- `WebhookReceiver.ts` — validates Bearer token, parses and validates payloads
  with Zod, delegates to SessionRegistry
- `SessionRegistry.ts` — in-memory Map, create/destroy/get session, 409 on duplicate
- `types.ts` — `SessionStartPayload`, `TranscriptChunk`, `ActiveSession` interfaces
- `TranscriptSession.ts` — stub that logs lifecycle events only (no audio yet)
- Integration test: POST /session/start → 200, duplicate → 409, bad token → 401

---

#### Copilot Prompt — Step 2

```
Continue building bbb-transcript-agent. Read docs/ARCHITECTURE.md before
starting. The scaffold from Step 1 is in place.

Task: Implement WebhookReceiver, SessionRegistry, and types.

1. In src/types.ts, define and export these TypeScript interfaces using Zod
   schemas for runtime validation:
   - SessionStartPayload: meetingId, livekitUrl, livekitToken,
     presenterIdentity, subject, language
   - SessionEndPayload: meetingId
   - TranscriptChunk: meetingId, text, timestamp (ISO string), sequenceNumber

2. In src/WebhookReceiver.ts, implement an Express router with:
   - Middleware: validate Authorization header matches BBBTRANSCRIPT_WEBHOOK_SECRET.
     Return 401 if missing or wrong. Do this before any payload parsing.
   - POST /session/start: parse body with SessionStartPayload Zod schema
     (return 422 on invalid), call SessionRegistry.create(), return 200.
   - POST /session/end: parse body with SessionEndPayload Zod schema,
     call SessionRegistry.destroy(), return 200.

3. In src/SessionRegistry.ts, implement:
   - Private Map<string, TranscriptSession>
   - create(payload: SessionStartPayload): void — throws ConflictError if
     meetingId already exists, otherwise creates a new TranscriptSession
     and stores it
   - destroy(meetingId: string): void — calls session.stop() if exists,
     removes from map
   - get(meetingId: string): TranscriptSession | undefined

4. In src/TranscriptSession.ts, implement a stub:
   - Constructor accepts SessionStartPayload
   - start(): logs "session started for meetingId {id}" at info level
   - stop(): logs "session ended for meetingId {id}" at info level
   - No audio, no LiveKit, no Whisper yet

5. Register WebhookReceiver router in src/index.ts.

Write a simple integration test using node:test or jest that:
- POSTs /session/start with a valid token and valid payload → expects 200
- POSTs /session/start again with the same meetingId → expects 409
- POSTs /session/start with wrong token → expects 401
- POSTs /session/end with valid meetingId → expects 200
```

---

### ~~Step 3 — AudioBuffer and WhisperClient~~ ✓ DONE

**Scope:** Implement audio accumulation and transcription. At this step,
both components are testable in isolation with mock audio data before
LiveKit is wired in.

**Deliverables:**
- `AudioBuffer.ts` — accumulates PCM frames, exposes `flush()` returning WAV blob
- `WhisperClient.ts` — sends WAV to Whisper (OpenAI API or local), returns text
- Unit tests for AudioBuffer (append, flush, reset) and WhisperClient (mock HTTP)

---

#### Copilot Prompt — Step 3

```
Continue building bbb-transcript-agent. Read docs/ARCHITECTURE.md.

Task: Implement AudioBuffer and WhisperClient.

1. In src/AudioBuffer.ts, implement:
   - append(pcmChunk: Buffer): void — accumulates PCM audio frames
   - flush(): Buffer — returns accumulated audio as a valid WAV file (Buffer),
     then resets the internal buffer to empty
   - The WAV header must be correct: 16-bit PCM, mono, 16000 Hz sample rate
     (standard for Whisper). Use a hardcoded WAV header builder — do not add
     a wav-encoder dependency.
   - isEmpty(): boolean — true if no audio has been appended since last flush

2. In src/WhisperClient.ts, implement:
   - Constructor reads BBBTRANSCRIPT_WHISPER_PROVIDER from env
   - transcribe(audioBuffer: Buffer): Promise<string>:
     - If provider = "openai": use the openai npm package to call
       openai.audio.transcriptions.create() with model from
       BBBTRANSCRIPT_WHISPER_MODEL (default: "whisper-1")
     - If provider = "local": POST the WAV buffer as multipart/form-data to
       BBBTRANSCRIPT_WHISPER_LOCAL_URL
     - On empty result, return empty string ""
     - On error, log metadata only (no audio data), re-throw
   - The method must never log or persist the audio buffer or returned text

3. Write unit tests:
   - AudioBuffer: append 3 chunks, flush returns a WAV buffer with correct
     header (check magic bytes "RIFF" and "WAVE"), then isEmpty() is true
   - WhisperClient with provider="openai": mock the openai SDK, assert
     transcribe() calls the correct method and returns the mocked text
```

---

### ~~Step 4 — LiveKit Connector~~ ✓ DONE

**Scope:** Connect to LiveKit as a passive audio subscriber, route the
presenter's audio track to AudioBuffer, and start the transcription loop
inside TranscriptSession.

**Deliverables:**
- `LiveKitConnector.ts` — connects to LiveKit room, subscribes to presenter
  audio track, emits PCM frames
- `TranscriptSession.ts` updated — wires LiveKitConnector → AudioBuffer →
  WhisperClient on a 30s interval, calls TranscriptChunkSender on result
- Reconnection on LiveKit disconnect with exponential backoff

---

#### Copilot Prompt — Step 4

```
Continue building bbb-transcript-agent. Read docs/ARCHITECTURE.md.

Task: Implement LiveKitConnector and complete TranscriptSession.

1. In src/LiveKitConnector.ts, implement:
   - Constructor accepts: livekitUrl (string), livekitToken (string),
     presenterIdentity (string), onAudioFrame: (pcm: Buffer) => void
   - connect(): Promise<void> — connects to the LiveKit room using
     livekit-server-sdk, subscribes to audio tracks published by the
     participant whose identity matches presenterIdentity
   - For each audio frame received from that track, call onAudioFrame with
     the raw PCM Buffer
   - disconnect(): void — gracefully closes the LiveKit connection
   - On connection drop: reconnect with exponential backoff starting at 1s,
     doubling to a max of 30s. Log each reconnect attempt at warn level.
   - Never subscribe to audio from participants other than presenterIdentity

2. In src/TranscriptSession.ts, replace the stub with a full implementation:
   - Constructor accepts SessionStartPayload
   - start(): void:
     - Instantiate LiveKitConnector with onAudioFrame → AudioBuffer.append()
     - Call LiveKitConnector.connect()
     - Start an interval timer at BBBTRANSCRIPT_CHUNK_INTERVAL_MS (default 30000)
       On each tick:
         If AudioBuffer.isEmpty(), skip
         const wav = AudioBuffer.flush()
         const text = await WhisperClient.transcribe(wav)
         If text is empty, skip
         Call TranscriptChunkSender.send(meetingId, text)
         Increment internal sequenceNumber
   - stop(): void — clear interval, call LiveKitConnector.disconnect(),
     discard AudioBuffer contents

3. Wire TranscriptSession.start() into SessionRegistry.create() so it is
   called immediately after the session is stored.

Do not implement TranscriptChunkSender yet — call a stub that logs
"would send chunk: {sequenceNumber}" at debug level.
```

---

### ~~Step 5 — TranscriptChunkSender~~ ✓ DONE

**Scope:** Implement the outbound HTTP POST to bbb-ai-bot. Complete the
bbb-transcript-agent service. At end of this step, the service is fully
functional end-to-end on its own side of the contract.

**Deliverables:**
- `TranscriptChunkSender.ts` — authenticated POST to bbb-ai-bot, one retry on failure
- TranscriptSession updated to call sender instead of stub
- End-to-end manual test instructions

---

#### Copilot Prompt — Step 5

```
Continue building bbb-transcript-agent. Read docs/ARCHITECTURE.md.

Task: Implement TranscriptChunkSender and complete the pipeline.

1. In src/TranscriptChunkSender.ts, implement:
   - Constructor reads BBBTRANSCRIPT_AIBOT_URL and BBBTRANSCRIPT_AIBOT_SECRET from env
   - send(meetingId: string, text: string, sequenceNumber: number): Promise<void>
     - POST to {BBBTRANSCRIPT_AIBOT_URL}/transcript/chunk
     - Body: { meetingId, text, timestamp: new Date().toISOString(), sequenceNumber }
     - Header: Authorization: Bearer {BBBTRANSCRIPT_AIBOT_SECRET}
     - Header: Content-Type: application/json
     - On non-2xx response: wait 2000ms, retry once
     - On second failure: log warning with meetingId and sequenceNumber only
       (never log text content), return without throwing
   - Use native fetch (Node 20)

2. Replace the stub call in TranscriptSession with TranscriptChunkSender.send().

3. Add a GET /sessions/active endpoint to WebhookReceiver that returns:
   { count: number, meetingIds: string[] }
   This endpoint also requires the Bearer token.

4. Update .env.example with any missing variables.

5. Verify the service compiles with tsc --noEmit and all existing tests pass.

At the end of this step, write a manual test checklist in a comment block
at the bottom of src/index.ts covering:
- Service starts and /health returns 200
- /session/start creates a session visible in /sessions/active
- /session/end removes the session
- With a real LiveKit room and presenter audio, chunks appear in bbb-ai-bot
  logs (once Step 6 is done)
```

---

### ~~Step 6 — bbb-ai-bot: Transcript Endpoint and Session Forwarding~~ ✓ DONE

**Scope:** Changes to bbb-ai-bot. Add the `/transcript/chunk` inbound
endpoint and the outbound notification to bbb-transcript-agent on session
start/end.

**Deliverables (in packages/bbb-ai-bot/):**
- New Express route `POST /transcript/chunk` in WebhookReceiver
- New `TranscriptForwarder.ts` — sends session start/end to bbb-transcript-agent
- BotSession updated to accept TranscriptChunk events (routed to EngagementManager stub)
- Extend `SessionStartRequest` / `SessionConfig` with transcript engagement settings if they are per-meeting
- New env variables:
  - `BBBAIBOT_TRANSCRIPT_AGENT_URL`
  - `BBBAIBOT_TRANSCRIPT_AGENT_WEBHOOK_SECRET` (outbound to transcript-agent)
  - `BBBAIBOT_TRANSCRIPT_AGENT_INGRESS_SECRET` (inbound from transcript-agent)

---

#### Copilot Prompt — Step 6

```
We are extending bbb-ai-bot to integrate with bbb-transcript-agent.
Read packages/bbb-ai-bot/src/ and packages/bbb-transcript-agent/docs/ARCHITECTURE.md
before starting.

Task: Add transcript chunk reception and session forwarding to bbb-ai-bot.

1. In packages/bbb-ai-bot/src/types.ts, add:
   - TranscriptChunk interface: { meetingId, text, timestamp, sequenceNumber }
   - Zod schema for validation
   - engagement config fields on SessionStartRequest / SessionConfig if this
     feature is meant to be enabled per meeting from upstream config

2. In packages/bbb-ai-bot/src/WebhookReceiver.ts, add:
   - POST /transcript/chunk route
  - Validate Bearer token using `BBBAIBOT_TRANSCRIPT_AGENT_INGRESS_SECRET`
   - Validate body with TranscriptChunk Zod schema (422 on invalid)
   - Look up active BotSession by meetingId from SessionOrchestrator
   - If session not found: return 404
   - Call session.onTranscriptChunk(chunk)
   - Return 200

3. Create packages/bbb-ai-bot/src/TranscriptForwarder.ts:
   - Reads BBBAIBOT_TRANSCRIPT_AGENT_URL and
     BBBAIBOT_TRANSCRIPT_AGENT_WEBHOOK_SECRET from env (if not set, all
     methods are no-ops with a warning log)
   - notifySessionStart(payload: SessionStartPayload): Promise<void>
     POST to {TRANSCRIPT_AGENT_URL}/session/start with the LiveKit fields
     needed by bbb-transcript-agent; these fields are derived by bbb-ai-bot
     and are not present in the current plugin-server webhook contract
   - notifySessionEnd(meetingId: string): Promise<void>
     POST to {TRANSCRIPT_AGENT_URL}/session/end
   - Both methods use Bearer {BBBAIBOT_TRANSCRIPT_AGENT_WEBHOOK_SECRET}
   - On failure: log warning, do not throw (transcript agent failure must
     never crash bbb-ai-bot)

4. In packages/bbb-ai-bot/src/BotSession.ts, add:
   - onTranscriptChunk(chunk: TranscriptChunk): void
     For now: log "received transcript chunk {sequenceNumber} for {meetingId}"
     at debug level. EngagementManager will be wired in Step 7.

5. In SessionOrchestrator.ts, call TranscriptForwarder on session start and end
   if engagementEnabled is true in the session config.

6. Add BBBAIBOT_TRANSCRIPT_AGENT_URL,
  BBBAIBOT_TRANSCRIPT_AGENT_WEBHOOK_SECRET, and
  BBBAIBOT_TRANSCRIPT_AGENT_INGRESS_SECRET to the bbb-ai-bot .env.example.

7. Add a LiveKit configuration resolver in bbb-ai-bot so transcript-agent
  receives `livekitUrl`, `livekitToken`, and `presenterIdentity` from a
  single bot-owned source of truth rather than from plugin-server payloads.
```

### ~~Step 6A — bbb-plugin-server: Optional LMS Contract Extension~~ ✓ DONE

**Scope:** Only needed if engagement behaviour should be controlled from LMS
config instead of from bbb-ai-bot environment or defaults.

**Deliverables (in plugins/bbb-plugin-server/):**
- Extend `AiParticipantStartPayload` with transcript engagement fields
- Update `AiParticipantPayloadBuilder` to pass those fields through
- Update ai-participant actuator docs with the new payload contract

This step is intentionally separate because transcript-agent has no direct
runtime dependency on `bbb-plugin-server`, but the config contract may still
need to evolve there.

---

### ~~Step 7 — bbb-ai-bot: EngagementManager~~ ✓ DONE

**Scope:** The core engagement logic. Accumulates transcript chunks, detects
triggers, calls the LLM with the engagement skill, posts questions to chat.

**Deliverables (in packages/bbb-ai-bot/):**
- `EngagementManager.ts` — TranscriptBuffer, TriggerScheduler, question generation
- `paip-skill-engagement.json` — new skill file
- BotSession updated to wire EngagementManager into onTranscriptChunk

---

#### Copilot Prompt — Step 7

```
We are implementing EngagementManager inside bbb-ai-bot.
Read packages/bbb-ai-bot/src/BotSession.ts, PromptBuilder.ts, AIClient.ts,
and packages/bbb-transcript-agent/docs/ARCHITECTURE.md before starting.

Task: Implement EngagementManager and the engagement skill.

1. Create packages/bbb-ai-bot/src/skills/engagement.skill.json:
   {
     "id": "engagement",
     "systemPromptExtension": "You are listening to a live lecture. Based on
       the transcript provided, generate exactly one question to check student
       understanding. The question should be clear, relevant to what was just
       explained, and appropriate for the subject level. It may be open-ended
       or multiple choice (A/B/C/D). Output only the question — no preamble,
       no explanation.",
     "tone": "curious and encouraging",
     "capabilities": { "proactivePublicMessages": true },
     "responseStyle": { "maxLength": 200, "plainTextOnly": true }
   }

2. Create packages/bbb-ai-bot/src/EngagementManager.ts:

   TranscriptBuffer:
   - Stores the last N transcript chunks (default: 10, ~5 minutes at 30s chunks)
   - getContext(): string — returns all stored chunk texts joined with newlines
   - append(chunk: TranscriptChunk): void

   TriggerScheduler:
   - Fires a callback when either:
     a) BBBAIBOT_ENGAGEMENT_INTERVAL_MS has elapsed (default: 120000ms), OR
     b) A topic shift is detected (simple heuristic: the last chunk shares
        fewer than 20% of significant words with the 3 chunks before it)
   - After firing, resets the timer regardless of which trigger fired
   - Cooldown: never fires within 90 seconds of the previous fire
   - Suppressed: if there has been a public chat message in the last 30 seconds
     (call a isChatActive(): boolean method passed in at construction)

   EngagementManager:
   - Constructor accepts: subject, language, aiClient (AIClient), botSendFn,
     isChatActive: () => boolean
   - onChunk(chunk: TranscriptChunk): void — appends to TranscriptBuffer,
     updates TriggerScheduler's chat-activity awareness
   - onTrigger(): async — called by TriggerScheduler when it fires:
       context = TranscriptBuffer.getContext()
       if context is empty: skip
       { system, messages } = PromptBuilder.buildEngagement(subject, language, context)
       reply = await AIClient.respond(system, messages)
       await botSendFn(reply)
   - start(): void — starts TriggerScheduler
   - stop(): void — stops TriggerScheduler, clears buffer

3. In packages/bbb-ai-bot/src/PromptBuilder.ts, add:
   - buildEngagement(subject: string, language: string, transcriptContext: string):
     { system: string, messages: Array<{role, content}> }
     Load the engagement skill, build a prompt using the master prompt +
     engagement skill extension + transcript context.

4. In BotSession.ts:
   - Instantiate EngagementManager in the constructor if engagementEnabled
   - onTranscriptChunk: call engagementManager.onChunk(chunk)
   - Pass isChatActive as a closure over the last public message timestamp
   - Call engagementManager.start() when bot joins, stop() on session end
```

---

### ~~Step 8 — Integration Testing and Hardening~~ ✓ DONE

**Scope:** End-to-end test with a real BBB session and LiveKit audio.
Fix edge cases. Add the engagement mode indicator to the browser plugin
(optional, deferred if not needed for v1).

**Deliverables:**
- End-to-end test session checklist
- Fix for any edge cases found in integration
- Optional: `BotPresenceIndicator.tsx` updated in plugin-ai-participant to
  show engagement mode status

---

#### Copilot Prompt — Step 8

```
bbb-transcript-agent and the EngagementManager in bbb-ai-bot are implemented.
We are now hardening the integration.

Task: Integration test, edge case fixes, and optional UI indicator.

1. Write an integration test script at packages/bbb-transcript-agent/test/integration.ts:
   - Starts a mock bbb-ai-bot HTTP server that accepts /transcript/chunk
     and logs received chunks
   - Sends POST /session/start to bbb-transcript-agent with a real LiveKit
     room token (read from env: TEST_LIVEKIT_URL, TEST_LIVEKIT_TOKEN,
     TEST_PRESENTER_IDENTITY)
   - Waits 65 seconds
   - Asserts that at least one /transcript/chunk was received by the mock server
   - Sends POST /session/end and asserts session is removed from /sessions/active

2. In bbb-transcript-agent, add these hardening fixes:
   - If BBBTRANSCRIPT_WHISPER_PROVIDER is not set, throw at startup with a
     clear error message listing required env variables
   - If the LiveKit token is expired (JWT exp check before connecting), return
     400 from /session/start immediately rather than failing silently later
   - Add a GET /health/detailed endpoint (requires Bearer token) that returns:
     { status, activeSessions: count, uptime: seconds }

3. In bbb-ai-bot EngagementManager, add:
   - If the LLM call fails, catch the error, log meeting metadata only,
     and skip the question rather than crashing the session
   - Ensure the engagement skill is loaded at startup (not at first trigger)
     so skill file errors are caught early

4. (Optional) In packages/plugin-ai-participant/src/components/BotPresenceIndicator.tsx:
   - Add a small visual state to distinguish "tutor mode" from "engagement mode active"
   - This state should be driven by a new remoteDataSource or plugin data hook,
     not by direct API calls from the plugin
   - If this requires changes to bbb-ai-bot's plugin data API, document what
     changes are needed but do not implement them in this step
```

---

### Step 9 — FreeSWITCH Audio Source

**Scope:** Add a second audio source backend so bbb-transcript-agent works
with BBB servers that use FreeSWITCH for audio (the default in most BBB 3.x
installations) rather than LiveKit. The LiveKit backend remains unchanged and
fully functional. Both backends share the same downstream pipeline.

**Context:**

BBB 3.x ships with FreeSWITCH as the default audio server (`mod_conference`
handles all meeting audio). LiveKit is an optional, separately configured
component that many installations do not enable. Without a FreeSWITCH
backend, bbb-transcript-agent cannot be used on standard BBB installations.

FreeSWITCH exposes an Event Socket Layer (ESL) on port 8021 (loopback only).
`mod_audio_fork` is a FreeSWITCH module that forks a single channel's raw
audio to an external WebSocket endpoint in real time. This is the standard
approach used by AI voice platforms (jambonz, Vapi, etc.) to tap FreeSWITCH
audio non-destructively.

**Deliverables:**

- `src/AudioSourceConnector.ts` — TypeScript interface extracted from the
  existing `LiveKitConnector` pattern:
  ```typescript
  interface AudioSourceConnector {
      connect(): Promise<void>;
      disconnect(): void;
  }
  // Constructor always accepts: onAudioFrame: (pcm: Buffer) => void
  ```

- `src/FreeSwitchConnector.ts` — implements `AudioSourceConnector`:
  1. Connects to FreeSWITCH ESL using `BBBTRANSCRIPT_FREESWITCH_ESL_HOST`,
     `BBBTRANSCRIPT_FREESWITCH_ESL_PORT`, `BBBTRANSCRIPT_FREESWITCH_ESL_PASSWORD`
  2. Subscribes to `CUSTOM conference::maintenance` events, filtered by
     `BBBTRANSCRIPT_FREESWITCH_CONFERENCE_PREFIX` (default: BBB meeting room name pattern)
  3. On `CONFERENCE_MEMBER_ADD` with `Caller-Role: moderator`, captures the
     presenter's FreeSWITCH channel UUID
  4. Starts a local WebSocket server on an ephemeral port
  5. Issues `uuid_audio_fork <uuid> ws://127.0.0.1:<port> mono 16k start`
     via ESL
  6. Forwards received PCM frames to `onAudioFrame` callback
  7. On presenter channel teardown, pauses; resumes when a new moderator joins
  8. Reconnects ESL on drop with exponential backoff (same pattern as
     `LiveKitConnector`)

- `src/LiveKitConnector.ts` — updated to implement `AudioSourceConnector`
  interface explicitly (no behaviour change)

- `src/TranscriptSession.ts` — updated to select connector from
  `payload.audioSource`:
  ```typescript
  const connector: AudioSourceConnector =
      payload.audioSource === 'freeswitch'
          ? new FreeSwitchConnector(payload.meetingId, onAudioFrame)
          : new LiveKitConnector(livekitUrl, token, payload.presenterIdentity, onAudioFrame);
  ```

- `src/types.ts` — extend `SessionStartPayloadSchema` with optional
  `audioSource: z.enum(['livekit', 'freeswitch']).default('livekit')`

- `.env.example` — add FreeSWITCH env vars with comments showing the
  BBB default ESL password location

- Unit tests:
  - `tests/FreeSwitchConnector.test.ts` — mock ESL client and WebSocket
    server; assert that a moderator joining triggers `uuid_audio_fork`,
    that PCM frames are forwarded, and that ESL reconnection is attempted
    on drop
  - Update `tests/WebhookReceiver.test.ts` — add cases for
    `audioSource: 'freeswitch'` in `/session/start` payload

**Prerequisites:**

- `mod_audio_fork` must be installed and loaded in FreeSWITCH. On BBB servers
  this requires building the module from source or using a pre-built package.
  Installation steps should be documented in a `docs/FREESWITCH_SETUP.md`
  file created as part of this step.
- The `esl` npm package (`node-esl` or equivalent) and `ws` must be added
  as production dependencies.

**Out of scope for this step:**

- Automatic detection of audio source type (could be added later based on
  a probe of which service is reachable)
- Recording mixed conference audio (this step captures the presenter's
  unmixed channel only)
- Changes to bbb-ai-bot (the `audioSource` field in `/session/start` is
  already forwarded by `TranscriptForwarder`; bbb-ai-bot just needs to
  pass `audioSource: 'freeswitch'` when sending the notification)

---

#### Copilot Prompt — Step 9

```
We are adding a FreeSWITCH audio source backend to bbb-transcript-agent.
Read packages/bbb-transcript-agent/docs/ARCHITECTURE.md and
docs/CONTEXT.md before starting.

The current service only supports LiveKit audio via LiveKitConnector.
We want to add a second backend (FreeSwitchConnector) that uses
FreeSWITCH ESL + mod_audio_fork.

Task: Implement dual audio source support.

1. Create src/AudioSourceConnector.ts:
   Export an interface AudioSourceConnector with:
     connect(): Promise<void>
     disconnect(): void
   Both existing and new connectors take an onAudioFrame callback at
   construction time (not part of the interface, since TypeScript interfaces
   cannot enforce constructor signatures).

2. Update src/LiveKitConnector.ts to declare that it implements
   AudioSourceConnector. No behaviour change.

3. Create src/FreeSwitchConnector.ts:
   - Constructor: (meetingId: string, onAudioFrame: (pcm: Buffer) => void)
   - Reads ESL config from:
       BBBTRANSCRIPT_FREESWITCH_ESL_HOST (default: 127.0.0.1)
       BBBTRANSCRIPT_FREESWITCH_ESL_PORT (default: 8021)
       BBBTRANSCRIPT_FREESWITCH_ESL_PASSWORD (required)
   - connect():
       a. Connect to FreeSWITCH ESL using the `esl` npm package
       b. Subscribe to CUSTOM conference::maintenance events
       c. Filter events for the conference matching meetingId
       d. On CONFERENCE_MEMBER_ADD where Caller-Role=moderator:
            - Capture the channel UUID
            - Start a local WebSocket server on an ephemeral port
            - Send: uuid_audio_fork <uuid> ws://127.0.0.1:<port> mono 16k start
       e. On WebSocket connection: receive binary frames, call onAudioFrame
       f. On CONFERENCE_MEMBER_DEL for the presenter: stop uuid_audio_fork,
          close WebSocket, wait for next moderator
       g. On ESL disconnect: reconnect with exponential backoff (1s → 30s max)
   - disconnect():
       Stop audio fork if active, close WebSocket server, close ESL connection

4. Update src/types.ts:
   Add to SessionStartPayloadSchema:
     audioSource: z.enum(['livekit', 'freeswitch']).default('livekit')
   Keep all existing fields. The default ensures backwards compatibility.

5. Update src/TranscriptSession.ts:
   Select the connector based on payload.audioSource:
     'freeswitch' → FreeSwitchConnector
     'livekit' (default) → LiveKitConnector (existing behaviour)
   The rest of the session lifecycle (AudioBuffer, WhisperClient,
   TranscriptChunkSender, interval timer) is unchanged.

6. Update .env.example with the FreeSWITCH variables. Include a comment
   showing where to find the ESL password on a BBB server:
     # Found in /etc/freeswitch/autoload_configs/event_socket.conf.xml
     # or in /etc/bigbluebutton/freeswitch/conf/autoload_configs/event_socket.conf.xml

7. Create docs/FREESWITCH_SETUP.md documenting:
   - How to verify mod_audio_fork is installed: fs_cli -x "module_exists mod_audio_fork"
   - How to install it if missing (build from source or package)
   - How to load it: add mod_audio_fork to modules.conf.xml and reload
   - How to find the ESL password on a BBB server
   - How to test the FreeSWITCH audio source end-to-end

8. Write tests/FreeSwitchConnector.test.ts:
   - Mock the esl client using vi.mock
   - Mock the ws WebSocket server
   - Test: moderator joins → uuid_audio_fork is issued
   - Test: PCM frame arrives on WebSocket → onAudioFrame is called
   - Test: moderator leaves → audio fork stops
   - Test: ESL drops → reconnect is attempted

9. Add esl and ws as production dependencies in package.json.
   Add @types/ws as a dev dependency.

The service must compile with tsc --noEmit and all existing tests must
still pass. New tests should pass. The LiveKit path must be completely
unchanged in behaviour.
```

---

## Summary

| Step | Component | Description | Status |
|---|---|---|---|
| 1 | bbb-transcript-agent | Project scaffold | ✓ Done |
| 2 | bbb-transcript-agent | Webhook receiver + session registry | ✓ Done |
| 3 | bbb-transcript-agent | AudioBuffer + WhisperClient | ✓ Done |
| 4 | bbb-transcript-agent | LiveKit connector + transcription loop | ✓ Done |
| 5 | bbb-transcript-agent | TranscriptChunkSender — service complete | ✓ Done |
| 6 | bbb-ai-bot | Transcript endpoint + session forwarding | ✓ Done |
| 6A | bbb-plugin-server | Optional transcript engagement payload propagation | ✓ Done |
| 7 | bbb-ai-bot | EngagementManager + engagement skill | ✓ Done |
| 8 | Both | Integration testing + hardening | ✓ Done |
| 9 | bbb-transcript-agent | FreeSWITCH audio source (ESL + mod\_audio\_fork) | ✓ Done |

Each step builds on the previous. Steps 1–5 can be completed and tested
independently of any bbb-ai-bot changes. Steps 6–7 can begin once Step 5
is working. Step 8 requires both sides to be running. Step 9 is independent
of Steps 6–8 and can be implemented in parallel with or after them.
