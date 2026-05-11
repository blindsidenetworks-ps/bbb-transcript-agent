import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type OpenAI from 'openai';
import { WhisperClient } from '../src/WhisperClient.js';

const originalEnv = { ...process.env };

function makeOpenAIMock(text: string): OpenAI {
    return {
        audio: {
            transcriptions: {
                create: vi.fn().mockResolvedValue({ text }),
            },
        },
    } as unknown as OpenAI;
}

describe('WhisperClient — openai provider', () => {
    beforeEach(() => {
        process.env.BBBTRANSCRIPT_WHISPER_PROVIDER = 'openai';
        process.env.BBBTRANSCRIPT_WHISPER_MODEL = 'whisper-1';
    });

    afterEach(() => {
        process.env = { ...originalEnv };
    });

    it('returns transcribed text from the OpenAI SDK', async () => {
        const mock = makeOpenAIMock('hello world');
        const client = new WhisperClient(mock);
        const result = await client.transcribe(Buffer.alloc(100));
        expect(result).toBe('hello world');
    });

    it('calls audio.transcriptions.create with the configured model', async () => {
        process.env.BBBTRANSCRIPT_WHISPER_MODEL = 'whisper-2';
        const mock = makeOpenAIMock('ok');
        const client = new WhisperClient(mock);
        await client.transcribe(Buffer.alloc(64));
        expect(mock.audio.transcriptions.create).toHaveBeenCalledOnce();
        const call = (mock.audio.transcriptions.create as ReturnType<typeof vi.fn>).mock.calls[0][0];
        expect(call.model).toBe('whisper-2');
    });

    it('returns empty string when API returns no text', async () => {
        const mock = {
            audio: { transcriptions: { create: vi.fn().mockResolvedValue({}) } },
        } as unknown as OpenAI;
        const client = new WhisperClient(mock);
        const result = await client.transcribe(Buffer.alloc(32));
        expect(result).toBe('');
    });

    it('re-throws when the OpenAI SDK throws', async () => {
        const mock = {
            audio: {
                transcriptions: {
                    create: vi.fn().mockRejectedValue(new Error('rate limit')),
                },
            },
        } as unknown as OpenAI;
        const client = new WhisperClient(mock);
        await expect(client.transcribe(Buffer.alloc(32))).rejects.toThrow('rate limit');
    });
});

describe('WhisperClient — constructor validation', () => {
    afterEach(() => {
        process.env = { ...originalEnv };
    });

    it('throws on unknown BBBTRANSCRIPT_WHISPER_PROVIDER', () => {
        process.env.BBBTRANSCRIPT_WHISPER_PROVIDER = 'google';
        expect(() => new WhisperClient()).toThrow('Unknown BBBTRANSCRIPT_WHISPER_PROVIDER');
    });

    it('defaults provider to openai when env var is unset', () => {
        delete process.env.BBBTRANSCRIPT_WHISPER_PROVIDER;
        expect(() => new WhisperClient(makeOpenAIMock(''))).not.toThrow();
    });
});

describe('WhisperClient — local provider', () => {
    beforeEach(() => {
        process.env.BBBTRANSCRIPT_WHISPER_PROVIDER = 'local';
        process.env.BBBTRANSCRIPT_WHISPER_LOCAL_URL = 'http://127.0.0.1:9999/transcribe';
    });

    afterEach(() => {
        process.env = { ...originalEnv };
        vi.restoreAllMocks();
    });

    it('POSTs to the local URL and returns transcribed text', async () => {
        const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
            ok: true,
            json: async () => ({ text: 'local result' }),
        } as Response);

        const client = new WhisperClient();
        const result = await client.transcribe(Buffer.alloc(64));
        expect(result).toBe('local result');
        expect(fetchMock).toHaveBeenCalledOnce();
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('http://127.0.0.1:9999/transcribe');
        expect((init as RequestInit).method).toBe('POST');
    });

    it('throws when local endpoint returns non-2xx', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValue({
            ok: false,
            status: 503,
        } as Response);

        const client = new WhisperClient();
        await expect(client.transcribe(Buffer.alloc(64))).rejects.toThrow('HTTP 503');
    });

    it('throws when BBBTRANSCRIPT_WHISPER_LOCAL_URL is not set', async () => {
        delete process.env.BBBTRANSCRIPT_WHISPER_LOCAL_URL;
        const client = new WhisperClient();
        await expect(client.transcribe(Buffer.alloc(64))).rejects.toThrow('BBBTRANSCRIPT_WHISPER_LOCAL_URL');
    });
});
