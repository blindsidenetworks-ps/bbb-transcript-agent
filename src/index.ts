// index.ts — entry point, starts the Express server

import { config as loadEnv } from 'dotenv';
import * as path from 'path';
import express from 'express';
import { Logger } from './logger.js';
import { SessionRegistry } from './SessionRegistry.js';
import { WebhookReceiver } from './WebhookReceiver.js';

const DEFAULT_PORT = 4000;
const logger = new Logger('bbb-transcript-agent');

const REQUIRED_ENV_VARS = [
    'BBBTRANSCRIPT_WEBHOOK_SECRET',
    'BBBTRANSCRIPT_WHISPER_PROVIDER',
    'BBBTRANSCRIPT_LIVEKIT_API_KEY',
    'BBBTRANSCRIPT_LIVEKIT_API_SECRET',
    'BBBTRANSCRIPT_LIVEKIT_URL',
    'BBBTRANSCRIPT_AIBOT_URL',
    'BBBTRANSCRIPT_AIBOT_SECRET',
];

async function main(): Promise<void> {
    loadEnv({ path: path.join(process.cwd(), '.env') });

    const missing = REQUIRED_ENV_VARS.filter((v) => !process.env[v]?.trim());
    if (missing.length > 0) {
        throw new Error(
            `Missing required environment variables:\n${missing.map((v) => `  - ${v}`).join('\n')}\n` +
            `Set these in your .env file or environment before starting.`,
        );
    }

    const startedAt = Date.now();
    const port = parseInt(process.env.BBBTRANSCRIPT_PORT ?? '', 10) || DEFAULT_PORT;
    const webhookSecret = process.env.BBBTRANSCRIPT_WEBHOOK_SECRET ?? '';

    const registry = new SessionRegistry();
    const webhookReceiver = new WebhookReceiver(registry);

    const app = express();
    app.use(express.json());

    app.get('/health', (_req, res) => {
        res.json({ status: 'ok', service: 'bbb-transcript-agent', activeSessions: registry.activeCount() });
    });

    app.get('/health/detailed', (req, res) => {
        const authHeader = req.headers.authorization;
        const [scheme, token] = authHeader?.split(' ') ?? [];
        if (!webhookSecret || scheme !== 'Bearer' || token !== webhookSecret) {
            res.status(401).json({ error: 'Authorization required' });
            return;
        }
        res.json({
            status: 'ok',
            activeSessions: registry.activeCount(),
            uptime: Math.floor((Date.now() - startedAt) / 1000),
        });
    });

    app.use('/', webhookReceiver.getRouter());

    const server = app.listen(port, () => {
        logger.info('Server started', { port, service: 'bbb-transcript-agent' });
    });

    const shutdown = async (signal: string) => {
        logger.info('Shutting down', { signal });
        server.close(() => process.exit(0));
    };

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((error) => {
    console.error('[bbb-transcript-agent] Fatal error:', error);
    process.exit(1);
});

/*
 * Manual smoke-test checklist (run after `npm start`):
 *
 * 1. Health check
 *    curl http://localhost:4000/health
 *    → { "status": "ok", "service": "bbb-transcript-agent", "activeSessions": 0 }
 *
 * 2. Start a session
 *    curl -X POST http://localhost:4000/session/start \
 *      -H "Authorization: Bearer $BBBTRANSCRIPT_WEBHOOK_SECRET" \
 *      -H "Content-Type: application/json" \
 *      -d '{"meetingId":"m1","livekitUrl":"wss://lk.example.com","livekitToken":"<token>","presenterIdentity":"alice"}'
 *    → { "status": "started", "meetingId": "m1" }
 *
 * 3. Confirm session is visible
 *    curl -H "Authorization: Bearer $BBBTRANSCRIPT_WEBHOOK_SECRET" \
 *      http://localhost:4000/sessions/active
 *    → { "count": 1, "meetingIds": ["m1"] }
 *
 * 4. End the session
 *    curl -X POST http://localhost:4000/session/end \
 *      -H "Authorization: Bearer $BBBTRANSCRIPT_WEBHOOK_SECRET" \
 *      -H "Content-Type: application/json" \
 *      -d '{"meetingId":"m1"}'
 *    → { "status": "ended", "meetingId": "m1" }
 *
 * 5. Confirm session is removed
 *    curl -H "Authorization: Bearer $BBBTRANSCRIPT_WEBHOOK_SECRET" \
 *      http://localhost:4000/sessions/active
 *    → { "count": 0, "meetingIds": [] }
 *
 * 6. End-to-end (requires Step 6 bbb-ai-bot changes):
 *    - Start a BBB meeting with an AI participant
 *    - Start a session via bbb-ai-bot's TranscriptForwarder
 *    - Speak into the presenter mic for > 30 s
 *    - Check bbb-ai-bot logs for incoming /transcript/chunk requests
 */
