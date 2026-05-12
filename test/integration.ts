#!/usr/bin/env tsx
// integration.ts — end-to-end integration test for bbb-transcript-agent
//
// This script starts a mock bbb-ai-bot server, triggers a real transcript
// session against a running bbb-transcript-agent instance, and asserts that
// transcript chunks flow through the pipeline end-to-end.
//
// Prerequisites:
//   - bbb-transcript-agent running and reachable at BBBTRANSCRIPT_AGENT_URL
//   - A LiveKit room active with BBBTRANSCRIPT_LIVEKIT_* credentials configured
//     in the transcript-agent's environment
//   - TEST_PRESENTER_IDENTITY set to the LiveKit identity of the audio source
//
// Usage:
//   npx tsx test/integration.ts
//
// Required env vars (for the test runner itself):
//   BBBTRANSCRIPT_AGENT_URL      — transcript-agent base URL (default: http://localhost:4000)
//   BBBTRANSCRIPT_WEBHOOK_SECRET — shared secret for auth (must match agent config)
//   TEST_PRESENTER_IDENTITY      — LiveKit identity of the presenter to subscribe to
//
// Optional:
//   INTEGRATION_MOCK_PORT        — port for mock bbb-ai-bot server (default: 9988)
//   INTEGRATION_WAIT_SECONDS     — how long to wait for chunks (default: 65)

import express from 'express';
import type { Request, Response } from 'express';
import http from 'http';

// ---------------------------------------------------------------------------
// Config from environment
// ---------------------------------------------------------------------------

const AGENT_URL = process.env.BBBTRANSCRIPT_AGENT_URL ?? 'http://localhost:4000';
const WEBHOOK_SECRET = process.env.BBBTRANSCRIPT_WEBHOOK_SECRET ?? '';
const PRESENTER_IDENTITY = process.env.TEST_PRESENTER_IDENTITY ?? 'presenter';
const MOCK_PORT = parseInt(process.env.INTEGRATION_MOCK_PORT ?? '9988', 10);
const WAIT_SECONDS = parseInt(process.env.INTEGRATION_WAIT_SECONDS ?? '65', 10);
const MEETING_ID = `integration-test-${Date.now()}`;

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

const chunksReceived: Array<{ meetingId: string; text: string; sequenceNumber: number }> = [];
let passed = 0;
let failed = 0;

// ---------------------------------------------------------------------------
// Assertion helpers
// ---------------------------------------------------------------------------

function assert(condition: boolean, message: string): void {
    if (condition) {
        console.log(`  PASS  ${message}`);
        passed++;
    } else {
        console.error(`  FAIL  ${message}`);
        failed++;
    }
}

// ---------------------------------------------------------------------------
// Mock bbb-ai-bot server — accepts /transcript/chunk
// ---------------------------------------------------------------------------

function startMockBotServer(): Promise<http.Server> {
    return new Promise((resolve) => {
        const app = express();
        app.use(express.json());

        app.post('/transcript/chunk', (req: Request, res: Response) => {
            const chunk = req.body as { meetingId?: string; text?: string; sequenceNumber?: number };
            console.log(`  [mock-bot] chunk received: seq=${chunk.sequenceNumber ?? '?'} textLen=${String(chunk.text ?? '').length}`);
            chunksReceived.push({
                meetingId: chunk.meetingId ?? '',
                text: chunk.text ?? '',
                sequenceNumber: chunk.sequenceNumber ?? -1,
            });
            res.json({ status: 'ok' });
        });

        const server = app.listen(MOCK_PORT, () => {
            console.log(`  [mock-bot] Listening on port ${MOCK_PORT}`);
            resolve(server);
        });
    });
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

async function postJson(url: string, body: unknown): Promise<{ status: number; body: unknown }> {
    const res = await fetch(url, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...(WEBHOOK_SECRET ? { Authorization: `Bearer ${WEBHOOK_SECRET}` } : {}),
        },
        body: JSON.stringify(body),
    });
    const responseBody = (await res.json()) as unknown;
    return { status: res.status, body: responseBody };
}

async function getJson(url: string): Promise<{ status: number; body: unknown }> {
    const res = await fetch(url, {
        headers: WEBHOOK_SECRET ? { Authorization: `Bearer ${WEBHOOK_SECRET}` } : {},
    });
    const responseBody = (await res.json()) as unknown;
    return { status: res.status, body: responseBody };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
    console.log('');
    console.log('=== bbb-transcript-agent integration test ===');
    console.log(`  Agent URL:          ${AGENT_URL}`);
    console.log(`  Meeting ID:         ${MEETING_ID}`);
    console.log(`  Presenter identity: ${PRESENTER_IDENTITY}`);
    console.log(`  Mock bot port:      ${MOCK_PORT}`);
    console.log(`  Wait:               ${WAIT_SECONDS}s`);
    console.log('');

    // Step 1: Start mock bbb-ai-bot server
    console.log('[1] Starting mock bbb-ai-bot server...');
    const mockServer = await startMockBotServer();

    // Note: the transcript-agent must be configured with
    //   BBBTRANSCRIPT_AIBOT_URL=http://localhost:<MOCK_PORT>
    // so it forwards chunks to our mock server.

    try {
        // Step 2: Check agent health
        console.log('\n[2] Checking /health...');
        const healthRes = await getJson(`${AGENT_URL}/health`);
        assert(healthRes.status === 200, `/health returns 200 (got ${healthRes.status})`);

        // Step 3: Start session
        console.log('\n[3] Sending /session/start...');
        const startRes = await postJson(`${AGENT_URL}/session/start`, {
            meetingId: MEETING_ID,
            presenterIdentity: PRESENTER_IDENTITY,
        });
        assert(startRes.status === 200, `/session/start returns 200 (got ${startRes.status})`);

        if (startRes.status !== 200) {
            console.error('  Cannot continue: session start failed. Response:', startRes.body);
            return;
        }

        // Step 4: Confirm session appears in /sessions/active
        console.log('\n[4] Checking /sessions/active...');
        const activeRes = await getJson(`${AGENT_URL}/sessions/active`);
        assert(activeRes.status === 200, '/sessions/active returns 200');
        const active = activeRes.body as { count: number; meetingIds: string[] };
        assert(active.meetingIds.includes(MEETING_ID), 'Meeting appears in /sessions/active');

        // Step 5: Check /health/detailed
        console.log('\n[5] Checking /health/detailed...');
        const detailedRes = await getJson(`${AGENT_URL}/health/detailed`);
        assert(detailedRes.status === 200, '/health/detailed returns 200');
        const detailed = detailedRes.body as { status?: string; activeSessions?: number; uptime?: number };
        assert(detailed.status === 'ok', '/health/detailed body has status=ok');
        assert(typeof detailed.activeSessions === 'number', '/health/detailed body has activeSessions');
        assert(typeof detailed.uptime === 'number', '/health/detailed body has uptime (seconds)');

        // Step 6: Wait for chunks from the transcription loop
        console.log(`\n[6] Waiting ${WAIT_SECONDS}s for transcript chunks...`);
        console.log('    (Speak into the presenter mic or play audio in the LiveKit room)');
        await new Promise<void>((r) => setTimeout(r, WAIT_SECONDS * 1000));

        // Step 7: Assert at least one chunk was received
        console.log('\n[7] Asserting chunks received...');
        assert(
            chunksReceived.length >= 1,
            `At least 1 chunk received by mock bot (got ${chunksReceived.length})`,
        );
        if (chunksReceived.length > 0) {
            const seqs = chunksReceived.map((c) => c.sequenceNumber).join(', ');
            console.log(`    Sequence numbers: ${seqs}`);
        }

        // Step 8: End session
        console.log('\n[8] Sending /session/end...');
        const endRes = await postJson(`${AGENT_URL}/session/end`, { meetingId: MEETING_ID });
        assert(endRes.status === 200, `/session/end returns 200 (got ${endRes.status})`);

        // Step 9: Confirm session is gone
        console.log('\n[9] Confirming session removed from /sessions/active...');
        const afterRes = await getJson(`${AGENT_URL}/sessions/active`);
        const after = afterRes.body as { count: number; meetingIds: string[] };
        assert(
            !after.meetingIds.includes(MEETING_ID),
            'Meeting removed from /sessions/active after end',
        );
    } finally {
        mockServer.close();
    }

    // Summary
    console.log('');
    console.log('=== Results ===');
    console.log(`  Passed: ${passed}`);
    console.log(`  Failed: ${failed}`);
    console.log('');

    if (failed > 0) {
        process.exit(1);
    }
}

main().catch((err: unknown) => {
    console.error('[integration] Unexpected error:', err instanceof Error ? err.message : String(err));
    process.exit(1);
});
