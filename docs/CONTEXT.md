# bbb-transcript-agent — Context Document

**Version:** 0.1.0-1
**Status:** Active development
**Last updated:** 2026-05-12

---

## Purpose

bbb-transcript-agent introduces near-live speech awareness into BigBlueButton
sessions (originally for the bbb-ai-participant system). Its sole purpose is to listen to the lecturer's audio stream during a live
BigBlueButton session, produce rolling transcript chunks, and deliver them to
bbb-ai-bot so that the AI participant can ask contextually relevant questions to
keep students engaged.

This component fills a gap in the existing architecture: bbb-ai-bot understands
text (chat messages), but has no awareness of what is being said aloud in the
session. bbb-transcript-agent bridges the spoken classroom and the AI layer.

---

## The Problem It Solves

In a live online lecture, students can become passive. The AI participant
(bbb-ai-bot) currently responds only when a student or instructor writes in
chat. It has no way to independently sense what topic is being taught or when a
good moment to ask a question has arrived.

bbb-transcript-agent solves this by:

1. Tapping the lecturer's live audio — via LiveKit or FreeSWITCH, depending
   on how the BBB server is configured
2. Transcribing it in near-real-time using Whisper
3. Forwarding transcript chunks to bbb-ai-bot on a rolling basis
4. Allowing bbb-ai-bot to detect topic shifts and fire engagement questions
   through the existing bot chat infrastructure — without any human prompt

---

## Position in the System

bbb-transcript-agent is a **supporting service** to bbb-ai-bot. It has no
direct relationship with BBB chat, the LLM, or the LMS. It is a focused
audio pipeline that produces text and hands it off.

```
BBB audio infrastructure
  |
  ├─ LiveKit path (when BBB uses LiveKit for WebRTC audio)
  │    LiveKit Server SDK — passive audio subscription
  │
  └─ FreeSWITCH path (default BBB 3.x audio stack)
       ESL connection + mod_audio_fork — presenter channel audio
  |
  v
bbb-transcript-agent          ← this service
  |
  | POST /transcript/chunk    (HTTP, shared secret)
  v
bbb-ai-bot → EngagementManager → BotClient → BBB public chat
```

The service is **session-scoped**: it starts when bbb-ai-bot notifies it that
a meeting has begun, and stops when the meeting ends. It holds no persistent
state between sessions.

The audio source backend is selected per-session via the `audioSource` field
in the `/session/start` payload (`"livekit"` or `"freeswitch"`). Both
backends deliver the same PCM audio frames to the same downstream pipeline.

---

## Relationship to Existing Components

### bbb-ai-bot
bbb-transcript-agent is a data source for bbb-ai-bot. It delivers
`TranscriptChunk` payloads to a new HTTP endpoint on bbb-ai-bot. It does
not call the LLM, does not access BBB chat, and does not make engagement
decisions. Those responsibilities remain entirely in bbb-ai-bot.

bbb-ai-bot notifies bbb-transcript-agent of session lifecycle via two
webhooks: `POST /session/start` and `POST /session/end`. This makes
bbb-transcript-agent a downstream consumer of session lifecycle events,
not a participant in session orchestration.

### bbb-plugin-server
bbb-transcript-agent has no direct relationship with bbb-plugin-server.
Session lifecycle signals flow from bbb-plugin-server → bbb-ai-bot, and
bbb-ai-bot then forwards the relevant subset to bbb-transcript-agent.
This preserves the existing dependency stack and avoids adding a new
consumer to bbb-plugin-server's webhook fan-out.

If engagement behaviour is meant to be controlled by LMS-provided config,
bbb-plugin-server still needs a contract update on the ai-participant path:
the current actuator payload builder only forwards the core bot fields
(`skillId`, `botName`, `subject`, `language`, `customInstructions`,
`institution`, `role`, `llm`). Transcript-specific settings such as
`engagementEnabled`, `engagementIntervalSeconds`, or `engagementMode` are
not currently propagated downstream.

### FreeSWITCH
When using the FreeSWITCH audio source, bbb-transcript-agent connects directly
to FreeSWITCH's Event Socket Layer (ESL) on the same host. This is the only
direct runtime dependency on the BBB server infrastructure itself (as opposed
to separate services). The ESL connection uses the same password that BBB's
own internal services use, and it operates on the loopback interface only.

### bbb-bot
bbb-transcript-agent does not use or import bbb-bot. It connects to the audio
source (LiveKit SDK or FreeSWITCH ESL) directly. BBB audio infrastructure and
BBB chat infrastructure (GraphQL/WebSocket) are separate systems, so there is
no shared client.

### plugin-ai-participant (browser plugin)
bbb-transcript-agent has no relationship with the browser plugin. The plugin
remains UI-only. Optionally, a future version of the plugin may display an
"engagement mode active" indicator, but that is driven by bbb-ai-bot state,
not by this service.

### LMS (Moodle / Canvas)
bbb-transcript-agent is not configured by the LMS directly. Its behaviour
is controlled by fields that bbb-ai-bot makes available at session start.
If the project wants engagement behaviour to be controlled per meeting from
LMS config, then `bbb-plugin-server` and `bbb-ai-bot` must first be extended
to accept and propagate fields such as `engagementEnabled`,
`engagementIntervalSeconds`, and `engagementMode`.

---

## What This Service Is Not

- It is not a general-purpose transcription service
- It is not responsible for storing or logging transcript content
- It is not responsible for deciding when to ask questions (that is EngagementManager in bbb-ai-bot)
- It is not a BBB plugin or a BBB server modification
- It is not a replacement for Whisper's existing post-recording transcription pipeline

---

## Constraints and Design Principles

**Stateless between sessions.** All session state is discarded when a session
ends. No transcript content is written to disk or database.

**Lecturer audio only.** The service captures only the presenter/moderator
audio track. In the LiveKit path this is a single subscriber to the
presenter's track. In the FreeSWITCH path this is a fork of the presenter's
conference channel — not the mixed conference output. Student audio is never
captured or transcribed.

**No direct LLM access.** This service does not call any AI provider. It
produces raw text and nothing else.

**Minimal footprint.** The service should not add any runtime dependency to
bbb-plugin-server or bbb-bot. It does require new integration code in
bbb-ai-bot, and it may require a small ai-participant contract update in
bbb-plugin-server if engagement settings must flow from LMS config rather
than from bbb-ai-bot environment/config.

**Follows existing security model.** Authentication between services uses
the shared-secret Bearer token pattern already established between
bbb-plugin-server and bbb-ai-bot.

---

## Engagement Concept

The engagement feature enabled by this service works as follows:

- The lecturer speaks. bbb-transcript-agent delivers rolling 30-second
  transcript chunks to bbb-ai-bot.
- bbb-ai-bot's EngagementManager accumulates these chunks into a
  TranscriptBuffer representing the last ~5 minutes of lecture.
- A trigger fires when either a 2-minute timer elapses or a topic shift
  is detected in the transcript (whichever comes first), subject to a
  cooldown and suppression rules.
- The EngagementManager calls the LLM with the `engagement` skill,
  providing the transcript context and LMS subject as input.
- The LLM returns one question — open or multiple-choice — appropriate
  to the lecture content and subject level.
- bbb-ai-bot posts the question to BBB public chat via the existing
  BotClient.sendPublicMessage() path.
- Students respond in chat. The existing tutor skill handles any
  follow-up questions naturally.

bbb-transcript-agent's role in this loop is narrow and well-defined:
it produces transcript chunks. The engagement intelligence lives in
bbb-ai-bot, not here.
