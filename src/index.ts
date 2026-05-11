// index.ts — entry point, starts the Express server

import { config as loadEnv } from 'dotenv';
import * as path from 'path';
import express from 'express';
import { Logger } from './logger.js';
import { SessionRegistry } from './SessionRegistry.js';
import { WebhookReceiver } from './WebhookReceiver.js';

const DEFAULT_PORT = 4000;
const logger = new Logger('bbb-transcript-agent');

async function main(): Promise<void> {
    loadEnv({ path: path.join(process.cwd(), '.env') });

    const port = parseInt(process.env.BBBTRANSCRIPT_PORT ?? '', 10) || DEFAULT_PORT;

    const registry = new SessionRegistry();
    const webhookReceiver = new WebhookReceiver(registry);

    const app = express();
    app.use(express.json());

    app.get('/health', (_req, res) => {
        res.json({ status: 'ok', service: 'bbb-transcript-agent', activeSessions: registry.activeCount() });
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
