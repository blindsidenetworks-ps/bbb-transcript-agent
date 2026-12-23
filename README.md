# bbb-transcript-agent

Live audio transcription sidecar for bbb-ai-participant. Captures meeting audio, transcribes it with Whisper, and delivers transcript chunks to `bbb-ai-bot` to drive proactive engagement.

---

## What It Does

`bbb-transcript-agent` is a Node.js service that:

1. Receives a session start command from `bbb-ai-bot`
2. Connects to the meeting's audio stream (via **LiveKit** or **FreeSWITCH**)
3. Buffers audio in configurable intervals (default: 30 seconds)
4. Sends each audio chunk to **Whisper** for transcription
5. POSTs transcript text back to `bbb-ai-bot` as structured chunks
6. Optionally extracts and transcribes audio from **shared external videos** (YouTube, etc.)

It has no AI logic. Engagement decisions are made by `bbb-ai-bot`; this service delivers raw text only.

---

## Prerequisites

### Required for All Deployments

- **Node.js 20 LTS**
- A running **bbb-ai-bot** instance (receives transcript chunks at `/transcript/chunk`)
- Either LiveKit or FreeSWITCH credentials for audio capture (see [Audio Sources](#audio-sources))
- Either an OpenAI API key or a running local Whisper server (see [Whisper Setup](#whisper-setup))

### Optional (Shared Media Transcription)

- **`yt-dlp`** — in `$PATH` or set `BBBTRANSCRIPT_YTDLP_PATH`
- **`ffmpeg`** — in `$PATH` or set `BBBTRANSCRIPT_FFMPEG_PATH`

---

## Installation

### Build from Source

```bash
# From monorepo root
npm install
npm run build --workspace bbb-transcript-agent
```

### Production Deploy

```bash
cd packages/bbb-transcript-agent
./deploy.sh           # deploy + restart systemd service
./deploy.sh --reset   # clean reinstall
```

The deploy script installs to `/usr/local/bbb-ai-participant/bbb-transcript-agent/` and manages two systemd services: `bbb-transcript-agent` (Node.js) and `bbb-transcript-agent-whisper` (Python, if using local Whisper).

---

## Configuration

Copy the example and fill in your values:

```bash
cp .env.example .env
```

All configuration is via environment variables. In production, values live in `/etc/default/bbb-transcript-agent`.

### Required Variables

| Variable | Description |
|---|---|
| `BBBTRANSCRIPT_WEBHOOK_SECRET` | Bearer token — validates inbound requests from the caller that starts sessions |
| `BBBTRANSCRIPT_WHISPER_PROVIDER` | `openai` or `local` |

### Where transcripts go (all optional)

| Variable | Description |
|---|---|
| `BBBTRANSCRIPT_SINK_URL` / `BBBTRANSCRIPT_SINK_SECRET` | Full URL that receives each chunk (POST) and its Bearer secret |
| `BBBTRANSCRIPT_SINK_URL=file:///<dir>` | Instead of HTTP: append chunks to `<dir>/<meetingId>.jsonl` (keeps text when no receiver runs) |
| `BBBTRANSCRIPT_SINKS` | JSON array of `{url, secret?}` for several sinks |
| `BBBTRANSCRIPT_AIBOT_URL` / `_SECRET` | **Deprecated**: same as a sink at `<url>/transcript/chunk` (keeps bbb-ai-bot working) |

A session can also pass `sink` in `/session/start`. The session API and chunk format are
documented in [docs/CONTRACT.md](docs/CONTRACT.md).

### Server

| Variable | Default | Description |
|---|---|---|
| `BBBTRANSCRIPT_PORT` | `4000` | HTTP server port |
| `BBBTRANSCRIPT_LOG_LEVEL` | `info` | `debug\|info\|warn\|error` |

### Audio Chunk Settings

| Variable | Default | Description |
|---|---|---|
| `BBBTRANSCRIPT_CHUNK_INTERVAL_MS` | `30000` | How often (ms) to flush audio to Whisper |

### Whisper (OpenAI API)

| Variable | Description |
|---|---|
| `BBBTRANSCRIPT_WHISPER_API_KEY` | OpenAI API key |
| `BBBTRANSCRIPT_WHISPER_MODEL` | Model name — use `whisper-1` |
| `BBBTRANSCRIPT_WHISPER_LANGUAGE` | Language code (default: `en`) |

### Whisper (Local Server)

| Variable | Default | Description |
|---|---|---|
| `BBBTRANSCRIPT_WHISPER_LOCAL_URL` | `http://localhost:9000` | Local Whisper server URL |
| `BBBTRANSCRIPT_WHISPER_MODEL` | `base` | Model name (`tiny\|base\|small\|medium\|large`) |
| `BBBTRANSCRIPT_WHISPER_LANGUAGE` | `en` | Language hint sent to the local server |

### LiveKit Audio Source

| Variable | Description |
|---|---|
| `BBBTRANSCRIPT_LIVEKIT_URL` | LiveKit WebSocket URL (e.g. `wss://bbb.example.com:7443`) |
| `BBBTRANSCRIPT_LIVEKIT_API_KEY` | LiveKit API key |
| `BBBTRANSCRIPT_LIVEKIT_API_SECRET` | LiveKit API secret |

### FreeSWITCH Audio Source

| Variable | Default | Description |
|---|---|---|
| `BBBTRANSCRIPT_FREESWITCH_ESL_HOST` | `127.0.0.1` | FreeSWITCH Event Socket host |
| `BBBTRANSCRIPT_FREESWITCH_ESL_PORT` | `8021` | FreeSWITCH Event Socket port |
| `BBBTRANSCRIPT_FREESWITCH_ESL_PASSWORD` | — | ESL password (required) |

See [docs/FREESWITCH_SETUP.md](../../docs/FREESWITCH_SETUP.md) for prerequisites and setup instructions.

### External Media Extraction

| Variable | Default | Description |
|---|---|---|
| `BBBTRANSCRIPT_YTDLP_PATH` | `yt-dlp` | Path to yt-dlp binary |
| `BBBTRANSCRIPT_FFMPEG_PATH` | `ffmpeg` | Path to ffmpeg binary |

---

## Audio Sources

### LiveKit (Default — BBB 3.x)

BigBlueButton 3.x uses LiveKit for WebRTC audio. The transcript agent joins the same LiveKit room as a subscriber-only participant and captures the audio track of the presenter.

**How it works:**
- Generates a LiveKit access token using your API key/secret
- Joins the LiveKit room named after the BBB meeting ID
- Subscribes to the audio track of the participant identified by `presenterIdentity`
- Receives raw PCM audio frames in real time

**Required config:** `BBBTRANSCRIPT_LIVEKIT_URL`, `BBBTRANSCRIPT_LIVEKIT_API_KEY`, `BBBTRANSCRIPT_LIVEKIT_API_SECRET`

The LiveKit credentials come from your BBB server configuration. On a standard BBB 3.x install:
```bash
# LiveKit API key/secret
grep -A5 'api_key\|api_secret' /etc/bigbluebutton/livekit/livekit.yaml
# or
cat /etc/bigbluebutton/bbb-webrtc-sfu/production.yml | grep livekit
```

### FreeSWITCH (Alternative Audio Source)

Uses FreeSWITCH's Event Socket Library (ESL) and the `uuid_audio_fork` command to stream raw PCM audio from a conference channel.

**How it works:**
- Connects to FreeSWITCH ESL
- Subscribes to `conference::maintenance` events
- When a participant starts talking, issues `uuid_audio_fork {uuid} start ws://127.0.0.1:{port} mono 16000`
- FreeSWITCH streams 16kHz, 16-bit mono PCM audio to the transcript agent
- ESL reconnects automatically on disconnect (exponential backoff, max 30s)

**Prerequisite:** `mod_audio_fork` must be loaded in FreeSWITCH. See [docs/FREESWITCH_SETUP.md](../../docs/FREESWITCH_SETUP.md).

**Required config:** `BBBTRANSCRIPT_FREESWITCH_ESL_PASSWORD`

---

## Whisper Setup

### Option A — OpenAI API

Set in `.env`:
```bash
BBBTRANSCRIPT_WHISPER_PROVIDER=openai
BBBTRANSCRIPT_WHISPER_API_KEY=sk-...
BBBTRANSCRIPT_WHISPER_MODEL=whisper-1
```

No local installation needed. Audio is sent to `https://api.openai.com/v1/audio/transcriptions`.

### Option B — Local Whisper Server

The repository ships `whisper_server.py`, a minimal HTTP server wrapping the `openai-whisper` Python library. It loads the model into memory at startup and processes audio chunks on demand.

**Setup:**

```bash
cd packages/bbb-transcript-agent

# Create a Python virtual environment
python3 -m venv .venv
.venv/bin/pip install -r requirements-whisper.txt
# requirements-whisper.txt contains: openai-whisper

# Test it
WHISPER_MODEL=base .venv/bin/python whisper_server.py
# Loads model then: Whisper HTTP server listening on http://127.0.0.1:9000

# Verify
curl http://localhost:9000/health
# → {"status": "ok", "model": "base"}
```

**Environment variables for the Python server** (can be set in the same `/etc/default/bbb-transcript-agent` file):

| Variable | Default | Description |
|---|---|---|
| `WHISPER_SERVER_PORT` | `9000` | Port for the HTTP server |
| `WHISPER_MODEL` | `base` | Model name: `tiny\|base\|small\|medium\|large` |
| `WHISPER_MODEL_DIR` | `/var/bigbluebutton/whisper-models` | Where models are cached/downloaded |
| `WHISPER_LANGUAGE` | `en` | Default language for transcription |

**Choosing a model:**

| Model | Disk | Speed (30s, CPU) | Accuracy |
|---|---|---|---|
| `tiny` | 39 MB | ~5s | Lower |
| `base` | 74 MB | ~8s | Good (default) |
| `small` | 244 MB | ~20s | Better |
| `medium` | 769 MB | ~60s | Best practical |

`base` is the recommended starting point. GPU (CUDA) reduces processing time by 5–10×.

**Node.js client config** (what the transcript agent sends to the local server):
```bash
BBBTRANSCRIPT_WHISPER_PROVIDER=local
BBBTRANSCRIPT_WHISPER_LOCAL_URL=http://localhost:9000
BBBTRANSCRIPT_WHISPER_MODEL=base
BBBTRANSCRIPT_WHISPER_LANGUAGE=en
```

---

## Running Locally

```bash
# 1. Copy and fill in .env
cp packages/bbb-transcript-agent/.env.example packages/bbb-transcript-agent/.env
# Set: BBBTRANSCRIPT_WEBHOOK_SECRET, BBBTRANSCRIPT_SINK_URL, BBBTRANSCRIPT_SINK_SECRET (or the deprecated BBBTRANSCRIPT_AIBOT_*),
#       BBBTRANSCRIPT_WHISPER_PROVIDER, and LiveKit or FreeSWITCH credentials

# 2. Build
npm run build --workspace bbb-transcript-agent

# 3. Start local Whisper server (if using local provider)
cd packages/bbb-transcript-agent
.venv/bin/python whisper_server.py &

# 4. Start the service
node dist/index.js
# → [INFO] Server started port=4000 service=bbb-transcript-agent
```

### Smoke Test

```bash
SECRET=your-webhook-secret

# Health check (no auth)
curl http://localhost:4000/health

# Start a session
curl -X POST http://localhost:4000/session/start \
  -H "Authorization: Bearer $SECRET" \
  -H "Content-Type: application/json" \
  -d '{"meetingId":"m1","presenterIdentity":"w_abc123","audioSource":"livekit"}'
# → {"status":"started","meetingId":"m1"}

# List active sessions
curl -H "Authorization: Bearer $SECRET" http://localhost:4000/sessions/active
# → {"count":1,"meetingIds":["m1"]}

# End the session
curl -X POST http://localhost:4000/session/end \
  -H "Authorization: Bearer $SECRET" \
  -H "Content-Type: application/json" \
  -d '{"meetingId":"m1"}'
# → {"status":"ended","meetingId":"m1"}
```

---

## HTTP API

All routes except `/health` require `Authorization: Bearer {BBBTRANSCRIPT_WEBHOOK_SECRET}`.

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/health` | None | `{ status, service, activeSessions }` |
| `GET` | `/health/detailed` | Bearer | Adds `uptime` (seconds) |
| `POST` | `/session/start` | Bearer | Start transcript session |
| `POST` | `/session/end` | Bearer | Stop transcript session |
| `GET` | `/sessions/active` | Bearer | `{ count, meetingIds }` |
| `POST` | `/session/media-start` | Bearer | Start external video extraction |
| `POST` | `/session/media-stop` | Bearer | Stop external video extraction |

Full request/response schemas: [docs/api-reference.md](../../docs/api-reference.md).

---

## Tests

```bash
cd packages/bbb-transcript-agent
npx vitest run
```

Six test files cover: `AudioBuffer`, `FreeSwitchConnector`, `MediaExtractor`, `TranscriptChunkSender`, `WebhookReceiver`, `WhisperClient`.

---

## Known Limitations

- **No session recovery after restart** — process restart drops all active sessions; bbb-ai-bot will attempt to restart them only if a new `/session/start` is triggered
- **Single presenter audio** — LiveKit mode subscribes to one presenterIdentity per session; FreeSWITCH mode forks the first participant to start talking
- **30s minimum latency** — default chunk interval is 30 seconds; the first engagement message cannot arrive sooner than one full interval after session start
- **`mod_audio_fork` required for FreeSWITCH** — not a standard BBB module; requires manual installation
- **CPU Whisper is slow** — on CPU, `base` model takes ~8s to process 30s audio; `small` takes ~20s; consider GPU deployment or OpenAI API for low-latency needs
