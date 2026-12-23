# bbb-transcript-agent contract (version 1)

The agent is a standalone service. It has no AI logic: it captures a meeting's audio,
transcribes it with Whisper and delivers the text to one or more **sinks**. Any authorized
caller can start a session; nothing here depends on bbb-ai-bot.

Contract version: **1** (`version` field of every chunk; bump on incompatible changes. New
optional fields may be added without a bump, so receivers must ignore unknown fields).

## Session API

Base URL: `http://<host>:4000` (`BBBTRANSCRIPT_PORT`). All endpoints except `/health` need
`Authorization: Bearer <BBBTRANSCRIPT_WEBHOOK_SECRET>` (401 otherwise; with the secret unset
the agent accepts any caller, so always set it). Bodies are JSON. Errors are
`{ "error": string, "code": string }`: 422 `INVALID_REQUEST_PAYLOAD`, 409 `SESSION_CONFLICT`,
404 `SESSION_NOT_FOUND`, 400 `LIVEKIT_CONFIG_MISSING` / `FREESWITCH_CONFIG_MISSING`.

| Endpoint | Request | Response |
|---|---|---|
| `POST /session/start` | `meetingId` (string, required), `presenterIdentity` (string, required: the audio participant to capture), `audioSource` (`livekit` default \| `freeswitch`), `freeswitchConferenceName` (string, default `meetingId`), `subject`, `language` (strings, echoed in chunks), `sink` (see below) | 200 `{ "status": "started", "meetingId" }` |
| `POST /session/end` | `{ "meetingId" }` | 200 `{ "status": "ended", "meetingId" }` (idempotent) |
| `POST /session/media-start` | `meetingId`, `url` (shared video, via yt-dlp + ffmpeg; needs the media feature enabled), `seekSeconds` (default 0), `playbackRate` (default 1) | 200 `{ "status": "media-started", "meetingId" }`; 404 without a session |
| `POST /session/media-stop` | `{ "meetingId" }` | 200 `{ "status": "media-stopped", "meetingId" }` |
| `GET /sessions/active` | | 200 `{ "count", "meetingIds": [] }` |
| `GET /health` | (no auth) | 200 `{ "status": "ok", "service", "activeSessions" }` |
| `GET /health/detailed` | | 200 `{ "status", "activeSessions", "uptime" }` (seconds) |

One session per `meetingId`; starting a second returns 409.

## Sinks: where the text goes

A sink is `{ "url": "https://…", "secret": "…" }` (`secret` optional). The agent POSTs each
chunk to `url` as given (no path is added) with `Authorization: Bearer <secret>` when a secret
is set. A 2xx response means delivered; anything else (or a network error) is retried once
after 2 s, then dropped with a warning. Delivery never blocks transcription.

Configuration, in the environment (`/etc/default/bbb-transcript-agent`):

| Variable | Meaning |
|---|---|
| `BBBTRANSCRIPT_SINK_URL`, `BBBTRANSCRIPT_SINK_SECRET` | default sink for every session |
| `BBBTRANSCRIPT_SINKS` | JSON array `[{"url":…,"secret":…}]`, several default sinks (delivered in parallel) |
| `BBBTRANSCRIPT_AIBOT_URL`, `BBBTRANSCRIPT_AIBOT_SECRET` | **deprecated.** Same as a sink at `<AIBOT_URL>/transcript/chunk`. Logs a deprecation warning at startup. Keeps bbb-ai-bot working unchanged |

**File sink:** `BBBTRANSCRIPT_SINK_URL=file:///var/lib/bbb-transcript-agent` (a directory, created
0700) appends every chunk as one JSON line (the chunk format below) to `<dir>/<meetingId>.jsonl`
(0600; characters other than `A-Za-z0-9._-` in the id become `_`). It keeps transcripts when no
bot or receiver is running. The directory must be writable by the service user (`bigbluebutton`).
File sinks can only be set in the environment; a session's `sink` must be http(s). The files hold
meeting speech: protect and expire them as you would recordings.

A `sink` in `/session/start` **replaces** the defaults for that session. No sink at all is
valid: the service starts, transcribes, and logs that nothing is delivered. A bad sink URL
(not http/https, or file:// for a session) is rejected at startup (environment) or with 422 (session). The caller is
trusted with the webhook secret, so it can point a session at any URL the agent can reach.

## Chunk (POST to a sink)

```json
{
  "version": 1,
  "meetingId": "abc-123",
  "source": "presenter",
  "userId": "alice",
  "sequenceNumber": 12,
  "timestamp": "2026-12-23T15:45:00.123Z",
  "text": "…transcribed speech…",
  "language": "en",
  "subject": "Weekly sync"
}
```

| Field | Type | Notes |
|---|---|---|
| `version` | integer | Contract version (1) |
| `meetingId` | string | The id given in `/session/start` |
| `source` | `presenter` \| `media` | Live speech of `presenterIdentity`, or audio of a shared video |
| `userId` | string, optional | `presenterIdentity` for `presenter`; absent for `media` |
| `sequenceNumber` | integer ≥ 0 | Counts from 0 **per (meetingId, source)**, gap-free in order of creation. Sinks should de-duplicate on (meetingId, source, sequenceNumber), since a retry after a lost response can deliver a chunk twice |
| `timestamp` | ISO 8601 UTC | When the chunk was produced (after transcription), not when it was spoken. Presenter chunks cover roughly the `BBBTRANSCRIPT_CHUNK_INTERVAL_MS` (30 s) before it; media chunks up to 30 s of media audio. Empty transcriptions are skipped, so chunks may be sparse |
| `text` | string | Whisper output for the interval |
| `language`, `subject` | string, optional | Echo of `/session/start` |

Chunks of different sinks are independent. Ordering across the two sources is not defined.

## Privacy

Transcript text is only sent to sinks. Logs (journald) carry meeting ids, sequence numbers and
text lengths at info level; the text itself is logged only at `BBBTRANSCRIPT_LOG_LEVEL=debug`.
Sink URLs are logged without query string; secrets are never logged.

## bbb-ai-bot

bbb-ai-bot is one consumer: its `TranscriptForwarder` starts sessions
(`BBBAIBOT_TRANSCRIPT_AGENT_URL`, `_WEBHOOK_SECRET`), and its `/transcript/chunk` endpoint
(`BBBAIBOT_TRANSCRIPT_AGENT_INGRESS_SECRET`) accepts chunks. Point a sink at
`<bot>/transcript/chunk` with that secret, or keep the deprecated `BBBTRANSCRIPT_AIBOT_*`.
