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

// LiveKitConnector.ts — connects to LiveKit room as a passive audio subscriber

import { Room, RoomEvent, AudioStream, TrackKind } from '@livekit/rtc-node';
import type { Track } from '@livekit/rtc-node';
import { Logger } from './logger.js';
import type { AudioSourceConnector } from './AudioSourceConnector.js';

const logger = new Logger('LiveKitConnector');

const BACKOFF_INITIAL_MS = 1_000;
const BACKOFF_MAX_MS = 30_000;

export class LiveKitConnector implements AudioSourceConnector {
    private readonly livekitUrl: string;
    private readonly livekitToken: string;
    private readonly presenterIdentity: string;
    private readonly onAudioFrame: (pcm: Buffer) => void;

    private room: Room | null = null;
    private stopped = false;
    private backoffMs = BACKOFF_INITIAL_MS;

    constructor(
        livekitUrl: string,
        livekitToken: string,
        presenterIdentity: string,
        onAudioFrame: (pcm: Buffer) => void,
    ) {
        this.livekitUrl = livekitUrl;
        this.livekitToken = livekitToken;
        this.presenterIdentity = presenterIdentity;
        this.onAudioFrame = onAudioFrame;
    }

    async connect(): Promise<void> {
        this.stopped = false;
        this.backoffMs = BACKOFF_INITIAL_MS;
        await this.connectOnce();
    }

    disconnect(): void {
        this.stopped = true;
        this.room?.disconnect();
        this.room = null;
    }

    private async connectOnce(): Promise<void> {
        const room = new Room();
        this.room = room;

        room.on(RoomEvent.TrackSubscribed, (track, _pub, participant) => {
            if (participant.identity !== this.presenterIdentity) return;
            if (track.kind !== TrackKind.KIND_AUDIO) return;
            this.startAudioStream(track);
        });

        room.on(RoomEvent.Disconnected, () => this.handleDisconnect());

        await room.connect(this.livekitUrl, this.livekitToken);
        logger.info('Connected to LiveKit room', { presenterIdentity: this.presenterIdentity });

        // Subscribe to tracks already published before we joined
        for (const [, participant] of room.remoteParticipants) {
            if (participant.identity !== this.presenterIdentity) continue;
            for (const [, pub] of participant.trackPublications) {
                if (pub.kind !== TrackKind.KIND_AUDIO || !pub.track) continue;
                this.startAudioStream(pub.track);
            }
        }
    }

    private startAudioStream(track: Track): void {
        // Request 16 kHz mono — matches AudioBuffer's hardcoded WAV header
        const stream = new AudioStream(track, 16000, 1);
        void this.readAudioStream(stream);
    }

    private async readAudioStream(stream: ReadableStream<{ data: Int16Array }>): Promise<void> {
        const reader = stream.getReader();
        try {
            while (!this.stopped) {
                const { done, value } = await reader.read();
                if (done) break;
                const arr = value.data;
                this.onAudioFrame(Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength));
            }
        } catch (err) {
            if (!this.stopped) {
                logger.error('Audio stream error', {
                    error: err instanceof Error ? err.message : String(err),
                });
            }
        } finally {
            reader.releaseLock();
        }
    }

    private handleDisconnect(): void {
        if (this.stopped) return;
        logger.warn('LiveKit disconnected, reconnecting', { delayMs: this.backoffMs });
        const delay = this.backoffMs;
        this.backoffMs = Math.min(this.backoffMs * 2, BACKOFF_MAX_MS);
        setTimeout(() => void this.reconnect(), delay);
    }

    private async reconnect(): Promise<void> {
        if (this.stopped) return;
        try {
            await this.connectOnce();
            logger.info('Reconnected to LiveKit room');
            this.backoffMs = BACKOFF_INITIAL_MS;
        } catch (err) {
            if (this.stopped) return;
            logger.warn('Reconnect attempt failed, will retry', {
                delayMs: this.backoffMs,
                error: err instanceof Error ? err.message : String(err),
            });
            const delay = this.backoffMs;
            this.backoffMs = Math.min(this.backoffMs * 2, BACKOFF_MAX_MS);
            setTimeout(() => void this.reconnect(), delay);
        }
    }
}
