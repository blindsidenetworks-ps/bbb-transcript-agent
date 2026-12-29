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

// WebhookReceiver.ts — POST /session/start, /session/end

import { Router, Request, Response, NextFunction } from 'express';
import { Logger } from './logger.js';
import { SessionRegistry, ConflictError } from './SessionRegistry.js';
import { SessionStartPayloadSchema, SessionEndPayloadSchema, MediaStartPayloadSchema, MediaStopPayloadSchema } from './types.js';

const logger = new Logger('WebhookReceiver');

export class WebhookReceiver {
    private readonly router: Router;
    private readonly registry: SessionRegistry;
    private readonly webhookSecret: string;

    constructor(registry: SessionRegistry) {
        this.registry = registry;
        this.webhookSecret = process.env.BBBTRANSCRIPT_WEBHOOK_SECRET ?? '';
        this.router = Router();
        this.setupRoutes();
    }

    private authenticate(req: Request, res: Response, next: NextFunction): void {
        if (!this.webhookSecret) {
            return next();
        }

        const authHeader = req.headers.authorization;
        if (!authHeader) {
            res.status(401).json({ error: 'Authorization header required' });
            return;
        }

        const [scheme, token] = authHeader.split(' ');
        if (scheme !== 'Bearer' || token !== this.webhookSecret) {
            res.status(401).json({ error: 'Invalid authorization token' });
            return;
        }

        next();
    }

    private setupRoutes(): void {
        this.router.post('/session/start', this.authenticate.bind(this), (req: Request, res: Response) => {
            const parsed = SessionStartPayloadSchema.safeParse(req.body);
            if (!parsed.success) {
                logger.warn('/session/start validation failed', { issues: parsed.error.issues.map((i) => i.message) });
                res.status(422).json({ error: 'Invalid request payload', code: 'INVALID_REQUEST_PAYLOAD' });
                return;
            }

            const audioSource = parsed.data.audioSource ?? 'livekit';
            if (audioSource === 'freeswitch') {
                const fswPassword = process.env.BBBTRANSCRIPT_FREESWITCH_ESL_PASSWORD?.trim();
                if (!fswPassword) {
                    logger.error('/session/start rejected: FreeSWITCH ESL password not configured');
                    res.status(400).json({
                        error: 'FreeSWITCH ESL password not configured: BBBTRANSCRIPT_FREESWITCH_ESL_PASSWORD',
                        code: 'FREESWITCH_CONFIG_MISSING',
                    });
                    return;
                }
            } else {
                const lkUrl = process.env.BBBTRANSCRIPT_LIVEKIT_URL?.trim();
                const lkKey = process.env.BBBTRANSCRIPT_LIVEKIT_API_KEY?.trim();
                const lkSecret = process.env.BBBTRANSCRIPT_LIVEKIT_API_SECRET?.trim();
                if (!lkUrl || !lkKey || !lkSecret) {
                    const missingVars = [
                        !lkUrl && 'BBBTRANSCRIPT_LIVEKIT_URL',
                        !lkKey && 'BBBTRANSCRIPT_LIVEKIT_API_KEY',
                        !lkSecret && 'BBBTRANSCRIPT_LIVEKIT_API_SECRET',
                    ].filter(Boolean).join(', ');
                    logger.error('/session/start rejected: LiveKit config missing', { missingVars });
                    res.status(400).json({ error: `LiveKit configuration missing: ${missingVars}`, code: 'LIVEKIT_CONFIG_MISSING' });
                    return;
                }
            }

            try {
                this.registry.create(parsed.data);
                logger.info('/session/start accepted', { meetingId: parsed.data.meetingId });
                res.status(200).json({ status: 'started', meetingId: parsed.data.meetingId });
            } catch (err) {
                if (err instanceof ConflictError) {
                    logger.warn('/session/start conflict', { meetingId: parsed.data.meetingId });
                    res.status(409).json({ error: err.message, code: 'SESSION_CONFLICT' });
                    return;
                }
                throw err;
            }
        });

        this.router.post('/session/end', this.authenticate.bind(this), (req: Request, res: Response) => {
            const parsed = SessionEndPayloadSchema.safeParse(req.body);
            if (!parsed.success) {
                logger.warn('/session/end validation failed', { issues: parsed.error.issues.map((i) => i.message) });
                res.status(422).json({ error: 'Invalid request payload', code: 'INVALID_REQUEST_PAYLOAD' });
                return;
            }

            this.registry.destroy(parsed.data.meetingId);
            logger.info('/session/end accepted', { meetingId: parsed.data.meetingId });
            res.status(200).json({ status: 'ended', meetingId: parsed.data.meetingId });
        });

        this.router.get('/sessions/active', this.authenticate.bind(this), (_req: Request, res: Response) => {
            const meetingIds = this.registry.list();
            res.status(200).json({ count: meetingIds.length, meetingIds });
        });

        this.router.post('/session/media-start', this.authenticate.bind(this), (req: Request, res: Response) => {
            const parsed = MediaStartPayloadSchema.safeParse(req.body);
            if (!parsed.success) {
                logger.warn('/session/media-start validation failed', { issues: parsed.error.issues.map((i) => i.message) });
                res.status(422).json({ error: 'Invalid request payload', code: 'INVALID_REQUEST_PAYLOAD' });
                return;
            }

            const session = this.registry.get(parsed.data.meetingId);
            if (!session) {
                logger.warn('/session/media-start: no active session', { meetingId: parsed.data.meetingId });
                res.status(404).json({ error: 'No active session for this meetingId', code: 'SESSION_NOT_FOUND' });
                return;
            }

            session.startMediaExtraction(parsed.data.url, parsed.data.seekSeconds, parsed.data.playbackRate);
            logger.info('/session/media-start accepted', {
                meetingId: parsed.data.meetingId,
                url: parsed.data.url,
                seekSeconds: parsed.data.seekSeconds,
                playbackRate: parsed.data.playbackRate,
            });
            res.status(200).json({ status: 'media-started', meetingId: parsed.data.meetingId });
        });

        this.router.post('/session/media-stop', this.authenticate.bind(this), (req: Request, res: Response) => {
            const parsed = MediaStopPayloadSchema.safeParse(req.body);
            if (!parsed.success) {
                logger.warn('/session/media-stop validation failed', { issues: parsed.error.issues.map((i) => i.message) });
                res.status(422).json({ error: 'Invalid request payload', code: 'INVALID_REQUEST_PAYLOAD' });
                return;
            }

            const session = this.registry.get(parsed.data.meetingId);
            if (session) {
                session.stopMediaExtraction();
            }
            logger.info('/session/media-stop accepted', { meetingId: parsed.data.meetingId });
            res.status(200).json({ status: 'media-stopped', meetingId: parsed.data.meetingId });
        });
    }

    getRouter(): Router {
        return this.router;
    }
}
