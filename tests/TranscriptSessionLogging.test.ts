import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/WhisperClient.js', () => ({
    WhisperClient: class {
        async transcribe(): Promise<string> {
            return 'confidential words spoken in the meeting';
        }
    },
}));

const originalEnv = { ...process.env };
const SECRET_TEXT = 'confidential words spoken in the meeting';

async function runTick(level: string | undefined): Promise<{ logs: string; sent: unknown[] }> {
    if (level) process.env.BBBTRANSCRIPT_LOG_LEVEL = level;
    else delete process.env.BBBTRANSCRIPT_LOG_LEVEL;
    vi.resetModules();
    const lines: string[] = [];
    for (const m of ['log', 'warn', 'error'] as const) {
        vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void lines.push(a.join(' ')));
    }
    const sent: unknown[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_u, init) => {
        sent.push(JSON.parse((init as RequestInit).body as string));
        return { ok: true, status: 200 } as Response;
    });

    const { TranscriptSession } = await import('../src/TranscriptSession.js');
    const session = new TranscriptSession({
        meetingId: 'm1',
        presenterIdentity: 'alice',
        audioSource: 'livekit',
        sink: { url: 'http://127.0.0.1:9/in', secret: 'sink-secret' },
    });
    const internals = session as unknown as {
        audioBuffer: { append(b: Buffer): void };
        mediaAudioBuffer: { append(b: Buffer): void };
        onTick(): Promise<void>;
        processOneMediaChunk(reason: string): Promise<void>;
    };
    internals.audioBuffer.append(Buffer.alloc(3200));
    internals.mediaAudioBuffer.append(Buffer.alloc(3200));
    await internals.onTick();
    await internals.processOneMediaChunk('test');
    return { logs: lines.join('\n'), sent };
}

describe('TranscriptSession logging', () => {
    beforeEach(() => {
        delete process.env.BBBTRANSCRIPT_AIBOT_URL;
    });
    afterEach(() => {
        process.env = { ...originalEnv };
        vi.restoreAllMocks();
    });

    it('does not log transcript text at info level, only lengths', async () => {
        const { logs, sent } = await runTick(undefined);
        expect(logs).not.toContain(SECRET_TEXT);
        expect(logs).not.toContain('sink-secret');
        expect(logs).toContain('Transcript chunk ready');
        expect(logs).toContain('Media transcript chunk ready');
        expect(logs).toContain(`"chars":${SECRET_TEXT.length}`);
        // the text is still delivered to the sink
        expect(sent).toHaveLength(2);
        expect(sent[0]).toMatchObject({ text: SECRET_TEXT, userId: 'alice', source: 'presenter', version: 1 });
    });

    it('logs transcript text at debug level', async () => {
        const { logs } = await runTick('debug');
        expect(logs).toContain(SECRET_TEXT);
    });
});
