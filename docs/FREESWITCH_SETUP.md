# FreeSWITCH Audio Source Setup

This guide covers everything needed to run bbb-transcript-agent using
FreeSWITCH as the audio source instead of LiveKit.

## When to use this path

BBB 3.x ships with FreeSWITCH as the default audio server. LiveKit is an
optional, separately configured component that many installations do not
enable. Use `audioSource: 'freeswitch'` when your BBB server does not have
LiveKit running (the common case for standard installations).

---

## Prerequisites

### 1. Verify mod_audio_fork is installed

```bash
fs_cli -x "module_exists mod_audio_fork"
```

Expected output: `true`

If the output is `false` or the command fails, see the installation section below.

### 2. Verify the module is loaded

```bash
fs_cli -x "show modules" | grep mod_audio_fork
```

If it appears in the list, it is loaded and ready.

---

## Installing mod_audio_fork

`mod_audio_fork` is maintained by SignalWire and is not included in the
standard FreeSWITCH build. It must be installed separately.

### Option A — pre-built package (recommended)

Check the FreeSWITCH package repositories for your distribution:

```bash
# Debian / Ubuntu (BBB default)
apt-cache search mod-audio-fork
# If available:
apt-get install freeswitch-mod-audio-fork
```

### Option B — build from source

```bash
# Clone the module
git clone https://github.com/drachtio/drachtio-freeswitch-modules.git
cd drachtio-freeswitch-modules/modules/mod_audio_fork

# Build (requires FreeSWITCH development headers)
make
sudo make install

# The .so ends up in /usr/lib/freeswitch/mod/
```

### Enable the module

Add the following line to FreeSWITCH's `modules.conf.xml`:

```xml
<!-- /etc/freeswitch/autoload_configs/modules.conf.xml -->
<load module="mod_audio_fork"/>
```

Then reload modules without restarting FreeSWITCH:

```bash
fs_cli -x "load mod_audio_fork"
```

Confirm it loaded:

```bash
fs_cli -x "module_exists mod_audio_fork"
# → true
```

---

## Finding the ESL password

The Event Socket Layer (ESL) password is set in FreeSWITCH's configuration.
On BBB servers it is typically in one of these locations:

```
/etc/freeswitch/autoload_configs/event_socket.conf.xml
/etc/bigbluebutton/freeswitch/conf/autoload_configs/event_socket.conf.xml
```

Look for the `<param name="password" value="..."/>` line:

```xml
<configuration name="event_socket.conf" description="Socket Client">
  <settings>
    <param name="listen-ip" value="127.0.0.1"/>
    <param name="listen-port" value="8021"/>
    <param name="password" value="YOUR_PASSWORD_HERE"/>
  </settings>
</configuration>
```

Copy the password value into `BBBTRANSCRIPT_FREESWITCH_ESL_PASSWORD` in your
`.env` file.

---

## BBB conference name vs. meeting ID

BBB uses a numeric voice conference number (e.g. `75832`) as the FreeSWITCH
conference name. This is different from the BBB internal meeting UUID.

When bbb-ai-bot sends `POST /session/start` to bbb-transcript-agent with
`audioSource: 'freeswitch'`, the `meetingId` field is used to filter
conference events. For FreeSWITCH sessions, **pass the voice conference
number** as the `meetingId` so FreeSWITCH events are matched correctly.

The voice conference number for a running meeting can be found in the BBB
API response (`voiceBridge` field) or in FreeSWITCH:

```bash
fs_cli -x "conference list"
```

A future enhancement may add a separate `freeswitchConferenceName` field to
the session start payload to avoid repurposing `meetingId`.

---

## Configuration (.env)

```ini
# Use FreeSWITCH as the audio source for this deployment
# (passed per-session in the audioSource field of /session/start)

BBBTRANSCRIPT_FREESWITCH_ESL_HOST=127.0.0.1
BBBTRANSCRIPT_FREESWITCH_ESL_PORT=8021
BBBTRANSCRIPT_FREESWITCH_ESL_PASSWORD=your-esl-password
```

LiveKit credentials are not needed when using the FreeSWITCH path exclusively.

---

## End-to-end test

1. Start bbb-transcript-agent:

```bash
cd packages/bbb-transcript-agent
npm run dev
```

2. Start a BBB meeting, note the voice conference number from `fs_cli -x "conference list"`.

3. Send a session start request (replace `75832` with the actual voice conference number):

```bash
curl -X POST http://localhost:4000/session/start \
  -H "Authorization: Bearer $BBBTRANSCRIPT_WEBHOOK_SECRET" \
  -H "Content-Type: application/json" \
  -d '{
    "meetingId": "75832",
    "presenterIdentity": "presenter",
    "audioSource": "freeswitch"
  }'
```

Expected response: `{ "status": "started", "meetingId": "75832" }`

4. Have the presenter speak in the BBB meeting for at least 30 seconds.

5. Watch bbb-transcript-agent logs for:
   - `Moderator joined conference, starting audio fork`
   - `uuid_audio_fork issued`
   - Transcription tick log entries once the 30-second interval fires

6. Check bbb-ai-bot logs for incoming `/transcript/chunk` requests.

7. End the session:

```bash
curl -X POST http://localhost:4000/session/end \
  -H "Authorization: Bearer $BBBTRANSCRIPT_WEBHOOK_SECRET" \
  -H "Content-Type: application/json" \
  -d '{ "meetingId": "75832" }'
```

---

## Troubleshooting

| Symptom | Likely cause |
|---------|--------------|
| ESL connection refused | FreeSWITCH is not running, or ESL is not listening on port 8021 |
| ESL authentication failed | Wrong password in `BBBTRANSCRIPT_FREESWITCH_ESL_PASSWORD` |
| No `Moderator joined` log after presenter speaks | Conference name mismatch — confirm `meetingId` matches the FreeSWITCH conference name |
| No audio frames received | `mod_audio_fork` is not installed or not loaded |
| Transcription chunks empty | Audio format mismatch — mod_audio_fork should be sending 8kHz or 16kHz PCM; confirm AudioBuffer configuration |
