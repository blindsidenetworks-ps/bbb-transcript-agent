import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TranscriptChunkSender } from '../src/TranscriptChunkSender.js';

const originalEnv = { ...process.env };

function makeFetchMock(ok: boolean, status = 200): ReturnType<typeof vi.fn> {
    return vi.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok,
        status,
    } as Response);
}

describe('TranscriptChunkSender', () => {
    beforeEach(() => {
        delete process.env.BBBTRANSCRIPT_SINK_URL;
        delete process.env.BBBTRANSCRIPT_SINK_SECRET;
        delete process.env.BBBTRANSCRIPT_SINKS;
        process.env.BBBTRANSCRIPT_AIBOT_URL = 'http://127.0.0.1:3200';
        process.env.BBBTRANSCRIPT_AIBOT_SECRET = 'test-secret';
        vi.useFakeTimers();
    });

    afterEach(() => {
        process.env = { ...originalEnv };
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    it('legacy AIBOT variables: POSTs to /transcript/chunk with correct headers and body', async () => {
        const fetchMock = makeFetchMock(true);
        const sender = new TranscriptChunkSender();

        await sender.send('meeting-1', 'hello world', 0);

        expect(fetchMock).toHaveBeenCalledOnce();
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('http://127.0.0.1:3200/transcript/chunk');
        expect((init.headers as Record<string, string>)['authorization']).toBe('Bearer test-secret');
        expect((init.headers as Record<string, string>)['content-type']).toBe('application/json');

        const body = JSON.parse(init.body as string) as Record<string, unknown>;
        expect(body.meetingId).toBe('meeting-1');
        expect(body.text).toBe('hello world');
        expect(body.sequenceNumber).toBe(0);
        expect(typeof body.timestamp).toBe('string');
        expect(body.version).toBe(1);
    });

    it('posts to a generic sink URL as given, with its secret', async () => {
        delete process.env.BBBTRANSCRIPT_AIBOT_URL;
        process.env.BBBTRANSCRIPT_SINK_URL = 'http://127.0.0.1:9999/ingest?x=1';
        process.env.BBBTRANSCRIPT_SINK_SECRET = 'sink-secret';
        const fetchMock = makeFetchMock(true);

        await new TranscriptChunkSender().send('m', 'hi', 0, 'presenter', { userId: 'alice', language: 'en' });

        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('http://127.0.0.1:9999/ingest?x=1');
        expect((init.headers as Record<string, string>)['authorization']).toBe('Bearer sink-secret');
        const body = JSON.parse(init.body as string) as Record<string, unknown>;
        expect(body).toMatchObject({ version: 1, meetingId: 'm', userId: 'alice', language: 'en', source: 'presenter' });
    });

    it('omits the authorization header when the sink has no secret', async () => {
        delete process.env.BBBTRANSCRIPT_AIBOT_URL;
        const fetchMock = makeFetchMock(true);

        await new TranscriptChunkSender({ url: 'http://127.0.0.1:9999/in' }).send('m', 'hi', 0);

        const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect((init.headers as Record<string, string>)['authorization']).toBeUndefined();
    });

    it('a per-session sink replaces the configured defaults', async () => {
        const fetchMock = makeFetchMock(true);

        await new TranscriptChunkSender({ url: 'http://example.test/x', secret: 's' }).send('m', 'hi', 0);

        expect(fetchMock).toHaveBeenCalledOnce();
        expect((fetchMock.mock.calls[0] as [string])[0]).toBe('http://example.test/x');
    });

    it('delivers to several sinks independently', async () => {
        process.env.BBBTRANSCRIPT_SINKS = JSON.stringify([{ url: 'http://a.test/in' }, { url: 'http://b.test/in', secret: 'b' }]);
        delete process.env.BBBTRANSCRIPT_AIBOT_URL;
        const fetchMock = makeFetchMock(true);

        await new TranscriptChunkSender().send('m', 'hi', 0);

        expect(fetchMock.mock.calls.map((c) => (c as [string])[0]).sort()).toEqual(['http://a.test/in', 'http://b.test/in']);
    });

    it('succeeds on 2xx and does not retry', async () => {
        const fetchMock = makeFetchMock(true);
        const sender = new TranscriptChunkSender();

        await sender.send('meeting-1', 'ok', 1);

        expect(fetchMock).toHaveBeenCalledOnce();
    });

    it('retries once after 2s on non-2xx, succeeds on retry', async () => {
        const fetchMock = vi
            .spyOn(globalThis, 'fetch')
            .mockResolvedValueOnce({ ok: false, status: 503 } as Response)
            .mockResolvedValueOnce({ ok: true, status: 200 } as Response);

        const sender = new TranscriptChunkSender();
        const sendPromise = sender.send('meeting-1', 'retry-me', 2);
        await vi.runAllTimersAsync();
        await sendPromise;

        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('does not throw on second failure after retry', async () => {
        vi.spyOn(globalThis, 'fetch')
            .mockResolvedValueOnce({ ok: false, status: 503 } as Response)
            .mockResolvedValueOnce({ ok: false, status: 503 } as Response);

        const sender = new TranscriptChunkSender();
        const sendPromise = sender.send('meeting-1', 'fails-twice', 3);
        await vi.runAllTimersAsync();
        await expect(sendPromise).resolves.toBeUndefined();
    });

    it('does not throw on network error', async () => {
        vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('connection refused'));

        const sender = new TranscriptChunkSender();
        const sendPromise = sender.send('meeting-1', 'network-fail', 4);
        await vi.runAllTimersAsync();
        await expect(sendPromise).resolves.toBeUndefined();
    });

    it('skips send when no sink is configured', async () => {
        delete process.env.BBBTRANSCRIPT_AIBOT_URL;
        const fetchMock = makeFetchMock(true);
        const sender = new TranscriptChunkSender();

        await sender.send('meeting-1', 'no-url', 5);

        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('file sink appends one JSON line per chunk, per meeting, without any HTTP call', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sink-'));
        delete process.env.BBBTRANSCRIPT_AIBOT_URL;
        process.env.BBBTRANSCRIPT_SINK_URL = `file://${dir}/out`;
        const fetchMock = makeFetchMock(true);
        const sender = new TranscriptChunkSender();

        await sender.send('room 1/../x', 'one', 0, 'presenter', { userId: 'alice' });
        await sender.send('room 1/../x', 'two', 1, 'presenter');

        expect(fetchMock).not.toHaveBeenCalled();
        const files = fs.readdirSync(`${dir}/out`);
        expect(files).toEqual(['room_1_.._x.jsonl']);
        const lines = fs.readFileSync(`${dir}/out/${files[0]}`, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
        expect(lines.map((l) => l.text)).toEqual(['one', 'two']);
        expect(lines[0]).toMatchObject({ version: 1, userId: 'alice', meetingId: 'room 1/../x' });
        expect(fs.statSync(`${dir}/out/${files[0]}`).mode & 0o777).toBe(0o600);
        fs.rmSync(dir, { recursive: true });
    });

    it('file sink failure does not throw', async () => {
        delete process.env.BBBTRANSCRIPT_AIBOT_URL;
        // A directory below a regular file always fails with ENOTDIR, also when running as root
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sink-'));
        fs.writeFileSync(`${dir}/not-a-dir`, '');
        process.env.BBBTRANSCRIPT_SINK_URL = `file://${dir}/not-a-dir/out`;
        await expect(new TranscriptChunkSender().send('m', 'x', 0)).resolves.toBeUndefined();
        fs.rmSync(dir, { recursive: true });
    });
});
