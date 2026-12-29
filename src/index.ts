/*
 * This file is part of bbb-transcript-agent
 *
 * bbb-transcript-agent is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Lesser General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * bbb-transcript-agent is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Lesser General Public License for more details.
 *
 * You should have received a copy of the GNU Lesser General Public License
 * along with bbb-transcript-agent.  If not, see <https://www.gnu.org/licenses/>.
 *
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */

/**
 * @package   bbb-transcript-agent
 * @copyright 2026 onwards, Blindside Networks Inc
 * @license   https://www.gnu.org/licenses/lgpl-3.0.html GNU LGPL v3 or later
 * @author    Jesus Federico (jesus [at] blindsidenetworks [dt] com)
 */

// index.ts — entry point, starts the Express server

import { config as loadEnv } from 'dotenv';
import * as path from 'path';
import express from 'express';
import { Logger } from './logger.js';
import { SessionRegistry } from './SessionRegistry.js';
import { WebhookReceiver } from './WebhookReceiver.js';
import { describeSink, resolveDefaultSinks } from './sinks.js';

const DEFAULT_PORT = 4000;
const logger = new Logger('bbb-transcript-agent');

// LiveKit and FreeSWITCH credentials are validated per-session in WebhookReceiver.
const REQUIRED_ENV_VARS = [
    'BBBTRANSCRIPT_WEBHOOK_SECRET',
    'BBBTRANSCRIPT_WHISPER_PROVIDER',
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

    // Sinks are optional: a session may carry its own `sink`. Invalid configuration fails here.
    const { sinks, deprecation } = resolveDefaultSinks();
    if (deprecation) logger.warn(deprecation);
    if (sinks.length === 0) {
        logger.info('No default sink configured; each session must pass a "sink" or chunks are not delivered');
    } else {
        logger.info('Default sinks', { sinks: sinks.map(describeSink) });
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
 * 6. End-to-end: start a session (optionally with "sink": {"url": ..., "secret": ...}),
 *    speak into the presenter mic for > 30 s, and check the sink receives the chunk (docs/CONTRACT.md)
 */
