import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'net';
import type { Server } from 'http';
import express from 'express';
import { SessionRegistry } from '../src/SessionRegistry.js';
import { WebhookReceiver } from '../src/WebhookReceiver.js';

const VALID_PAYLOAD = {
    meetingId: 'meeting-abc',
    livekitUrl: 'wss://livekit.example.com',
    livekitToken: 'token-xyz',
    presenterIdentity: 'presenter-1',
};

function buildApp(webhookSecret: string): { app: express.Application; registry: SessionRegistry } {
    process.env.BBBTRANSCRIPT_WEBHOOK_SECRET = webhookSecret;
    // Satisfy the LiveKit credential pre-check added in Step 8 hardening
    process.env.BBBTRANSCRIPT_LIVEKIT_URL = 'wss://livekit.test';
    process.env.BBBTRANSCRIPT_LIVEKIT_API_KEY = 'test-key';
    process.env.BBBTRANSCRIPT_LIVEKIT_API_SECRET = 'test-secret';
    const registry = new SessionRegistry();
    const receiver = new WebhookReceiver(registry);
    const app = express();
    app.use(express.json());
    app.use('/', receiver.getRouter());
    return { app, registry };
}

async function startServer(app: express.Application): Promise<{ server: Server; baseUrl: string }> {
    return new Promise((resolve) => {
        const server = app.listen(0, () => {
            const port = (server.address() as AddressInfo).port;
            resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
        });
    });
}

async function closeServer(server: Server): Promise<void> {
    return new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
    });
}

describe('WebhookReceiver — session lifecycle', () => {
    let server: Server;
    let baseUrl: string;
    const originalSecret = process.env.BBBTRANSCRIPT_WEBHOOK_SECRET;

    beforeEach(async () => {
        const { app } = buildApp('');
        ({ server, baseUrl } = await startServer(app));
    });

    afterEach(async () => {
        await closeServer(server);
        process.env.BBBTRANSCRIPT_WEBHOOK_SECRET = originalSecret;
    });

    it('POST /session/start with valid payload returns 200', async () => {
        const res = await fetch(`${baseUrl}/session/start`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(VALID_PAYLOAD),
        });
        const body = await res.json();
        expect(res.status).toBe(200);
        expect(body.meetingId).toBe(VALID_PAYLOAD.meetingId);
    });

    it('POST /session/start twice with same meetingId returns 409', async () => {
        await fetch(`${baseUrl}/session/start`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(VALID_PAYLOAD),
        });

        const res = await fetch(`${baseUrl}/session/start`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(VALID_PAYLOAD),
        });
        const body = await res.json();
        expect(res.status).toBe(409);
        expect(body.code).toBe('SESSION_CONFLICT');
    });

    it('POST /session/start with missing required fields returns 422', async () => {
        const res = await fetch(`${baseUrl}/session/start`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ meetingId: 'only-id' }),
        });
        const body = await res.json();
        expect(res.status).toBe(422);
        expect(body.code).toBe('INVALID_REQUEST_PAYLOAD');
    });

    it('POST /session/end for an active session returns 200', async () => {
        await fetch(`${baseUrl}/session/start`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(VALID_PAYLOAD),
        });

        const res = await fetch(`${baseUrl}/session/end`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ meetingId: VALID_PAYLOAD.meetingId }),
        });
        const body = await res.json();
        expect(res.status).toBe(200);
        expect(body.meetingId).toBe(VALID_PAYLOAD.meetingId);
    });

    it('POST /session/end for a non-existent session returns 200 (idempotent)', async () => {
        const res = await fetch(`${baseUrl}/session/end`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ meetingId: 'never-started' }),
        });
        expect(res.status).toBe(200);
    });

    it('POST /session/start after end allows re-start with same meetingId', async () => {
        await fetch(`${baseUrl}/session/start`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(VALID_PAYLOAD),
        });
        await fetch(`${baseUrl}/session/end`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ meetingId: VALID_PAYLOAD.meetingId }),
        });

        const res = await fetch(`${baseUrl}/session/start`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(VALID_PAYLOAD),
        });
        expect(res.status).toBe(200);
    });
});

describe('WebhookReceiver — GET /sessions/active', () => {
    let server: Server;
    let baseUrl: string;
    const originalSecret = process.env.BBBTRANSCRIPT_WEBHOOK_SECRET;

    beforeEach(async () => {
        const { app } = buildApp('');
        ({ server, baseUrl } = await startServer(app));
    });

    afterEach(async () => {
        await closeServer(server);
        process.env.BBBTRANSCRIPT_WEBHOOK_SECRET = originalSecret;
    });

    it('returns empty list when no sessions are active', async () => {
        const res = await fetch(`${baseUrl}/sessions/active`);
        const body = await res.json() as { count: number; meetingIds: string[] };
        expect(res.status).toBe(200);
        expect(body.count).toBe(0);
        expect(body.meetingIds).toEqual([]);
    });

    it('reflects a started session', async () => {
        await fetch(`${baseUrl}/session/start`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(VALID_PAYLOAD),
        });

        const res = await fetch(`${baseUrl}/sessions/active`);
        const body = await res.json() as { count: number; meetingIds: string[] };
        expect(body.count).toBe(1);
        expect(body.meetingIds).toContain(VALID_PAYLOAD.meetingId);
    });

    it('removes session from active list after end', async () => {
        await fetch(`${baseUrl}/session/start`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(VALID_PAYLOAD),
        });
        await fetch(`${baseUrl}/session/end`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ meetingId: VALID_PAYLOAD.meetingId }),
        });

        const res = await fetch(`${baseUrl}/sessions/active`);
        const body = await res.json() as { count: number; meetingIds: string[] };
        expect(body.count).toBe(0);
        expect(body.meetingIds).toEqual([]);
    });

    it('returns 401 on /sessions/active when secret is required', async () => {
        await closeServer(server);
        const { app } = buildApp('guarded-secret');
        ({ server, baseUrl } = await startServer(app));

        const res = await fetch(`${baseUrl}/sessions/active`);
        expect(res.status).toBe(401);
    });
});

describe('WebhookReceiver — FreeSWITCH audio source', () => {
    let server: Server;
    let baseUrl: string;
    const originalEnv = {
        secret: process.env.BBBTRANSCRIPT_WEBHOOK_SECRET,
        fswPassword: process.env.BBBTRANSCRIPT_FREESWITCH_ESL_PASSWORD,
        lkUrl: process.env.BBBTRANSCRIPT_LIVEKIT_URL,
        lkKey: process.env.BBBTRANSCRIPT_LIVEKIT_API_KEY,
        lkSecret: process.env.BBBTRANSCRIPT_LIVEKIT_API_SECRET,
    };

    beforeEach(async () => {
        const { app } = buildApp('');
        process.env.BBBTRANSCRIPT_FREESWITCH_ESL_PASSWORD = 'test-fsw-password';
        ({ server, baseUrl } = await startServer(app));
    });

    afterEach(async () => {
        await closeServer(server);
        process.env.BBBTRANSCRIPT_WEBHOOK_SECRET = originalEnv.secret;
        process.env.BBBTRANSCRIPT_FREESWITCH_ESL_PASSWORD = originalEnv.fswPassword;
        process.env.BBBTRANSCRIPT_LIVEKIT_URL = originalEnv.lkUrl;
        process.env.BBBTRANSCRIPT_LIVEKIT_API_KEY = originalEnv.lkKey;
        process.env.BBBTRANSCRIPT_LIVEKIT_API_SECRET = originalEnv.lkSecret;
    });

    it('POST /session/start with audioSource=freeswitch returns 200', async () => {
        const res = await fetch(`${baseUrl}/session/start`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ...VALID_PAYLOAD, audioSource: 'freeswitch' }),
        });
        const body = await res.json();
        expect(res.status).toBe(200);
        expect(body.meetingId).toBe(VALID_PAYLOAD.meetingId);
    });

    it('POST /session/start with audioSource=freeswitch succeeds without LiveKit env vars', async () => {
        delete process.env.BBBTRANSCRIPT_LIVEKIT_URL;
        delete process.env.BBBTRANSCRIPT_LIVEKIT_API_KEY;
        delete process.env.BBBTRANSCRIPT_LIVEKIT_API_SECRET;

        const res = await fetch(`${baseUrl}/session/start`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ...VALID_PAYLOAD, audioSource: 'freeswitch' }),
        });
        expect(res.status).toBe(200);
    });

    it('POST /session/start with audioSource=freeswitch returns 400 when ESL password is missing', async () => {
        delete process.env.BBBTRANSCRIPT_FREESWITCH_ESL_PASSWORD;

        const res = await fetch(`${baseUrl}/session/start`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ...VALID_PAYLOAD, audioSource: 'freeswitch' }),
        });
        const body = await res.json() as { code: string };
        expect(res.status).toBe(400);
        expect(body.code).toBe('FREESWITCH_CONFIG_MISSING');
    });

    it('POST /session/start with default audioSource still uses LiveKit path', async () => {
        // LiveKit env vars are set by buildApp(); leaving them in place
        const res = await fetch(`${baseUrl}/session/start`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(VALID_PAYLOAD), // no audioSource → defaults to 'livekit'
        });
        expect(res.status).toBe(200);
    });

    it('POST /session/start with invalid audioSource value returns 422', async () => {
        const res = await fetch(`${baseUrl}/session/start`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ...VALID_PAYLOAD, audioSource: 'invalid-source' }),
        });
        const body = await res.json() as { code: string };
        expect(res.status).toBe(422);
        expect(body.code).toBe('INVALID_REQUEST_PAYLOAD');
    });
});

describe('WebhookReceiver — Bearer token authentication', () => {
    let server: Server;
    let baseUrl: string;
    const originalSecret = process.env.BBBTRANSCRIPT_WEBHOOK_SECRET;

    beforeEach(async () => {
        const { app } = buildApp('super-secret');
        ({ server, baseUrl } = await startServer(app));
    });

    afterEach(async () => {
        await closeServer(server);
        process.env.BBBTRANSCRIPT_WEBHOOK_SECRET = originalSecret;
    });

    it('returns 401 when Authorization header is missing', async () => {
        const res = await fetch(`${baseUrl}/session/start`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(VALID_PAYLOAD),
        });
        expect(res.status).toBe(401);
    });

    it('returns 401 when Bearer token is wrong', async () => {
        const res = await fetch(`${baseUrl}/session/start`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                authorization: 'Bearer wrong-token',
            },
            body: JSON.stringify(VALID_PAYLOAD),
        });
        expect(res.status).toBe(401);
    });

    it('returns 200 when correct Bearer token is provided', async () => {
        const res = await fetch(`${baseUrl}/session/start`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                authorization: 'Bearer super-secret',
            },
            body: JSON.stringify(VALID_PAYLOAD),
        });
        expect(res.status).toBe(200);
    });

    it('returns 401 on /session/end with wrong token', async () => {
        const res = await fetch(`${baseUrl}/session/end`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                authorization: 'Bearer wrong-token',
            },
            body: JSON.stringify({ meetingId: 'meeting-abc' }),
        });
        expect(res.status).toBe(401);
    });
});

describe('WebhookReceiver — media extraction endpoints', () => {
    let server: Server;
    let baseUrl: string;
    const originalSecret = process.env.BBBTRANSCRIPT_WEBHOOK_SECRET;

    beforeEach(async () => {
        const { app } = buildApp('');
        ({ server, baseUrl } = await startServer(app));
    });

    afterEach(async () => {
        await closeServer(server);
        process.env.BBBTRANSCRIPT_WEBHOOK_SECRET = originalSecret;
    });

    it('POST /session/media-start returns 404 when no active session', async () => {
        const res = await fetch(`${baseUrl}/session/media-start`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                meetingId: 'nonexistent',
                url: 'https://example.com/video.mp4',
                seekSeconds: 0,
                playbackRate: 1.0,
            }),
        });
        expect(res.status).toBe(404);
    });

    it('POST /session/media-start with invalid payload returns 422', async () => {
        const res = await fetch(`${baseUrl}/session/media-start`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ meetingId: 'test', url: '' }),
        });
        expect(res.status).toBe(422);
    });

    it('POST /session/media-start with active session returns 200', async () => {
        await fetch(`${baseUrl}/session/start`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(VALID_PAYLOAD),
        });

        const res = await fetch(`${baseUrl}/session/media-start`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                meetingId: VALID_PAYLOAD.meetingId,
                url: 'https://example.com/video.mp4',
                seekSeconds: 10,
                playbackRate: 1.0,
            }),
        });
        expect(res.status).toBe(200);
    });

    it('POST /session/media-stop returns 200 even without active session (idempotent)', async () => {
        const res = await fetch(`${baseUrl}/session/media-stop`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ meetingId: 'nonexistent' }),
        });
        expect(res.status).toBe(200);
    });
});
