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

// FreeSwitchConnector.ts — audio source backend using FreeSWITCH ESL + mod_audio_fork

import { WebSocketServer } from 'ws';
import type { AddressInfo } from 'net';
import { Connection as EslConnection } from 'modesl';
import { Logger } from './logger.js';
import type { AudioSourceConnector } from './AudioSourceConnector.js';

const logger = new Logger('FreeSwitchConnector');

const BACKOFF_INITIAL_MS = 1_000;
const BACKOFF_MAX_MS = 30_000;

export class FreeSwitchConnector implements AudioSourceConnector {
    private readonly meetingId: string;
    private readonly conferenceName: string;
    private readonly onAudioFrame: (pcm: Buffer) => void;
    private readonly eslHost: string;
    private readonly eslPort: number;
    private readonly eslPassword: string;

    private stopped = false;
    private backoffMs = BACKOFF_INITIAL_MS;
    private eslConn: EslConnection | null = null;
    private wss: WebSocketServer | null = null;
    private wssPort = 0;
    private presenterUuid: string | null = null;

    constructor(meetingId: string, onAudioFrame: (pcm: Buffer) => void, conferenceName?: string) {
        this.meetingId = meetingId;
        this.conferenceName = conferenceName ?? meetingId;
        this.onAudioFrame = onAudioFrame;
        this.eslHost = process.env.BBBTRANSCRIPT_FREESWITCH_ESL_HOST?.trim() ?? '127.0.0.1';
        this.eslPort = parseInt(process.env.BBBTRANSCRIPT_FREESWITCH_ESL_PORT ?? '8021', 10);
        const password = process.env.BBBTRANSCRIPT_FREESWITCH_ESL_PASSWORD?.trim();
        if (!password) {
            throw new Error('BBBTRANSCRIPT_FREESWITCH_ESL_PASSWORD is required');
        }
        this.eslPassword = password;
    }

    async connect(): Promise<void> {
        this.stopped = false;
        this.backoffMs = BACKOFF_INITIAL_MS;
        await this.startWss();
        await this.connectEsl();
    }

    disconnect(): void {
        this.stopped = true;
        this.stopAudioFork();
        this.wss?.close();
        this.wss = null;
        (this.eslConn as any)?.disconnect?.();
        this.eslConn = null;
    }

    // Exposed for tests — returns the ephemeral port the WebSocket server is on.
    get audioWssPort(): number {
        return this.wssPort;
    }

    private startWss(): Promise<void> {
        return new Promise((resolve, reject) => {
            const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
            wss.once('error', reject);
            wss.once('listening', () => {
                this.wss = wss;
                this.wssPort = (wss.address() as AddressInfo).port;
                logger.debug('Audio WebSocket server listening', { port: this.wssPort, meetingId: this.meetingId });
                resolve();
            });
            wss.on('connection', (ws) => {
                ws.on('message', (data) => {
                    this.onAudioFrame(data as Buffer);
                });
                ws.on('error', (err) => {
                    if (!this.stopped) {
                        logger.warn('Audio WebSocket client error', {
                            meetingId: this.meetingId,
                            error: err.message,
                        });
                    }
                });
            });
        });
    }

    private connectEsl(): Promise<void> {
        return new Promise((resolve, reject) => {
            let settled = false;
            const settle = (fn: () => void): void => {
                if (!settled) {
                    settled = true;
                    fn();
                }
            };

            const conn = new EslConnection(
                this.eslHost,
                this.eslPort,
                this.eslPassword,
                () => {
                    this.eslConn = conn;
                    conn.subscribe(['CUSTOM conference::maintenance']);
                    conn.on('esl::event::CUSTOM::*', (evt) => this.handleConferenceEvent(evt));
                    conn.on('end', () => this.handleEslDisconnect());
                    logger.info('Connected to FreeSWITCH ESL', {
                        host: this.eslHost,
                        port: this.eslPort,
                        meetingId: this.meetingId,
                        watchingConference: this.conferenceName,
                    });
                    this.queryExistingMembers();
                    settle(resolve);
                },
            );

            conn.on('error', (err: Error) => {
                settle(() => reject(err));
            });
        });
    }

    // Called once after ESL connects to catch moderators already in the conference.
    // FreeSWITCH conference list line format (semicolon-separated):
    //   <id>;<codec>;<uuid>;<caller-id-name>;<caller-id-num>;<flags>;<...>
    //   flags field (index 5) contains pipe-separated values e.g. "hear|speak|moderator|floor"
    private queryExistingMembers(): void {
        if (!this.eslConn) return;
        this.eslConn.api(`conference ${this.conferenceName} list`, (result) => {
            const raw = result.getBody();
            logger.info('conference list result', { meetingId: this.meetingId, conferenceName: this.conferenceName, raw });
            for (const line of raw.split('\n')) {
                const parts = line.split(';');
                if (parts.length < 6) continue;
                const uuid = parts[2]?.trim();
                if (!uuid || this.presenterUuid) continue;
                logger.info('Found existing member in conference, starting audio fork', {
                    meetingId: this.meetingId,
                    conferenceName: this.conferenceName,
                    uuid,
                });
                this.presenterUuid = uuid;
                this.startAudioFork(uuid);
            }
        });
    }

    private handleConferenceEvent(evt: import('modesl').EslEvent): void {
        const subclass = evt.getHeader('Event-Subclass');
        const action = evt.getHeader('Action');
        const confName = evt.getHeader('Conference-Name');

        if (subclass !== 'conference::maintenance') return;

        logger.info('conference event received', {
            meetingId: this.meetingId,
            confName,
            action,
            memberType: evt.getHeader('Member-Type'),
            callerRole: evt.getHeader('Caller-Role'),
            uuid: evt.getHeader('Channel-Call-UUID'),
            watching: this.conferenceName,
        });

        if (confName !== this.conferenceName) return;

        if (action === 'start-talking') {
            const uuid = evt.getHeader('Channel-Call-UUID');
            if (!uuid || this.presenterUuid) return; // already forking someone
            logger.info('Participant started talking, starting audio fork', {
                meetingId: this.meetingId,
                conferenceName: this.conferenceName,
                uuid,
            });
            this.presenterUuid = uuid;
            this.startAudioFork(uuid);
        } else if (action === 'del-member') {
            const uuid = evt.getHeader('Channel-Call-UUID');
            if (uuid && uuid === this.presenterUuid) {
                logger.info('Presenter left conference, stopping audio fork', {
                    meetingId: this.meetingId,
                    uuid,
                });
                this.stopAudioFork();
            }
        }
    }

    private startAudioFork(uuid: string): void {
        if (!this.eslConn || !this.wssPort) return;
        const forkUrl = `ws://127.0.0.1:${this.wssPort}`;
        this.eslConn.api(`uuid_audio_fork ${uuid} start ${forkUrl} mono 16000`, (result) => {
            logger.info('uuid_audio_fork start result', { uuid, forkUrl, result: result.getBody().trim() });
        });
    }

    private stopAudioFork(): void {
        if (!this.presenterUuid || !this.eslConn) return;
        const uuid = this.presenterUuid;
        this.eslConn.api(`uuid_audio_fork ${uuid} stop`, (result) => {
            logger.info('uuid_audio_fork stop result', { uuid, result: result.getBody().trim() });
        });
        this.presenterUuid = null;
    }

    private handleEslDisconnect(): void {
        if (this.stopped) return;
        this.presenterUuid = null;
        logger.warn('FreeSWITCH ESL disconnected, reconnecting', {
            meetingId: this.meetingId,
            delayMs: this.backoffMs,
        });
        const delay = this.backoffMs;
        this.backoffMs = Math.min(this.backoffMs * 2, BACKOFF_MAX_MS);
        setTimeout(() => void this.reconnectEsl(), delay);
    }

    private async reconnectEsl(): Promise<void> {
        if (this.stopped) return;
        try {
            await this.connectEsl();
            logger.info('Reconnected to FreeSWITCH ESL', { meetingId: this.meetingId });
            this.backoffMs = BACKOFF_INITIAL_MS;
        } catch (err) {
            if (this.stopped) return;
            logger.warn('ESL reconnect attempt failed, will retry', {
                meetingId: this.meetingId,
                delayMs: this.backoffMs,
                error: err instanceof Error ? err.message : String(err),
            });
            const delay = this.backoffMs;
            this.backoffMs = Math.min(this.backoffMs * 2, BACKOFF_MAX_MS);
            setTimeout(() => void this.reconnectEsl(), delay);
        }
    }
}
