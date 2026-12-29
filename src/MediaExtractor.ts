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

// MediaExtractor.ts — spawns yt-dlp + ffmpeg to extract audio from a URL as 16kHz mono PCM

import { spawn, type ChildProcess } from 'child_process';
import { Logger } from './logger.js';

const logger = new Logger('MediaExtractor');

/** Domains that need yt-dlp to resolve the actual media stream URL. */
const YTDLP_DOMAINS = /youtube\.com|youtu\.be|vimeo\.com|dailymotion\.com|twitch\.tv/i;

const FRAME_BYTES = 640; // 20 ms at 16 kHz, 16-bit mono
const FRAME_DURATION_MS = 20; // each frame = 20 ms of audio

export interface MediaExtractorOptions {
    url: string;
    seekSeconds: number;
    playbackRate: number;
    onAudioFrame: (pcm: Buffer) => void;
    onError: (err: Error) => void;
    onEnd: () => void;
}

export class MediaExtractor {
    private readonly options: MediaExtractorOptions;
    private readonly ytdlpPath: string;
    private readonly ffmpegPath: string;
    private running = false;
    private ytdlpProc: ChildProcess | null = null;
    private ffmpegProc: ChildProcess | null = null;
    private remainder: Buffer = Buffer.alloc(0);
    private frameCount = 0;
    private totalBytesReceived = 0;

    // Throttling: emit frames at real-time pace (adjusted for playbackRate)
    private pendingFrames: Buffer[] = [];
    private drainTimer: ReturnType<typeof setInterval> | null = null;
    private startedAt = 0; // wall-clock ms when extraction started
    private emittedFrames = 0; // frames actually delivered to onAudioFrame
    private extractionDone = false; // true once ffmpeg exits cleanly

    constructor(options: MediaExtractorOptions) {
        this.options = options;
        this.ytdlpPath = process.env.BBBTRANSCRIPT_YTDLP_PATH ?? 'yt-dlp';
        this.ffmpegPath = process.env.BBBTRANSCRIPT_FFMPEG_PATH ?? 'ffmpeg';
    }

    /** Whether yt-dlp is needed for this URL. */
    private needsYtdlp(): boolean {
        try {
            const hostname = new URL(this.options.url).hostname;
            return YTDLP_DOMAINS.test(hostname);
        } catch {
            return false;
        }
    }

    start(): void {
        if (this.running) return;
        this.running = true;
        this.extractionDone = false;
        this.startedAt = Date.now();

        const { url, seekSeconds, playbackRate } = this.options;

        logger.info('Starting media extraction', { url, seekSeconds, playbackRate });

        const ffmpegArgs = this.buildFfmpegArgs(seekSeconds, playbackRate, !this.needsYtdlp() ? url : undefined);

        if (this.needsYtdlp()) {
            // yt-dlp → ffmpeg pipeline
            this.ytdlpProc = spawn(this.ytdlpPath, ['-f', 'bestaudio', '-o', '-', url], {
                stdio: ['ignore', 'pipe', 'pipe'],
            });

            this.ffmpegProc = spawn(this.ffmpegPath, ffmpegArgs, {
                stdio: ['pipe', 'pipe', 'pipe'],
            });

            // Pipe yt-dlp stdout → ffmpeg stdin
            this.ytdlpProc.stdout!.pipe(this.ffmpegProc.stdin!);

            this.ytdlpProc.stderr!.on('data', (data: Buffer) => {
                const msg = data.toString().trim();
                if (msg) logger.info('yt-dlp stderr', { msg });
            });

            this.ytdlpProc.on('error', (err) => {
                logger.error('yt-dlp process error', { error: err.message });
                this.handleError(new Error(`yt-dlp process error: ${err.message}`));
            });

            this.ytdlpProc.on('exit', (code) => {
                logger.info('yt-dlp process exited', { code, totalBytesReceived: this.totalBytesReceived });
                if (code !== 0 && this.running) {
                    logger.warn('yt-dlp exited with non-zero code', { code });
                }
            });
        } else {
            // ffmpeg directly with URL
            this.ffmpegProc = spawn(this.ffmpegPath, ffmpegArgs, {
                stdio: ['ignore', 'pipe', 'pipe'],
            });
        }

        this.ffmpegProc.stderr!.on('data', (data: Buffer) => {
            const msg = data.toString().trim();
            if (msg) logger.info('ffmpeg stderr', { msg });
        });

        this.ffmpegProc.stdout!.on('data', (data: Buffer) => {
            if (!this.running) return;
            this.totalBytesReceived += data.length;
            this.queueFrames(data);
        });

        this.ffmpegProc.on('error', (err) => {
            logger.error('ffmpeg process error', { error: err.message });
            this.handleError(new Error(`ffmpeg process error: ${err.message}`));
        });

        this.ffmpegProc.on('exit', (code) => {
            if (!this.running) return;
            // Flush any remaining partial frame into the queue
            if (this.remainder.length > 0) {
                const padded = Buffer.alloc(FRAME_BYTES);
                this.remainder.copy(padded);
                this.pendingFrames.push(padded);
                this.frameCount++;
                this.remainder = Buffer.alloc(0);
            }
            if (code !== 0) {
                this.running = false;
                this.stopDrainTimer();
                logger.warn('ffmpeg exited with non-zero code', { code, framesEmitted: this.frameCount, totalBytesReceived: this.totalBytesReceived });
                this.options.onError(new Error(`ffmpeg exited with code ${code}`));
            } else {
                // Mark extraction as done; the drain timer will call onEnd
                // once all queued frames have been emitted.
                this.extractionDone = true;
                logger.info('Media extraction finished, draining remaining frames', {
                    url: this.options.url,
                    framesDecoded: this.frameCount,
                    framesEmitted: this.emittedFrames,
                    pendingFrames: this.pendingFrames.length,
                    totalBytesReceived: this.totalBytesReceived,
                });
                // Start drain timer if not already running
                this.ensureDrainTimer();
            }
        });
    }

    stop(): void {
        if (!this.running) return;
        this.running = false;
        logger.info('Stopping media extraction', { url: this.options.url });

        this.stopDrainTimer();
        this.pendingFrames = [];
        this.killProc(this.ytdlpProc);
        this.ytdlpProc = null;
        this.killProc(this.ffmpegProc);
        this.ffmpegProc = null;
        this.remainder = Buffer.alloc(0);
    }

    isRunning(): boolean {
        return this.running;
    }

    /** Build ffmpeg argument list. If inputUrl is provided, ffmpeg reads directly from it. */
    private buildFfmpegArgs(seekSeconds: number, playbackRate: number, inputUrl?: string): string[] {
        const args: string[] = [];
        if (inputUrl) {
            args.push('-i', inputUrl);
        } else {
            args.push('-i', 'pipe:0');
        }
        if (seekSeconds > 0) {
            args.push('-ss', String(seekSeconds));
        }
        const filters: string[] = [];
        if (playbackRate !== 1.0) {
            filters.push(`atempo=${playbackRate}`);
        }
        if (filters.length > 0) {
            args.push('-af', filters.join(','));
        }
        args.push('-f', 's16le', '-ar', '16000', '-ac', '1', 'pipe:1');
        return args;
    }

    /** Accumulate raw bytes and queue fixed-size PCM frames for throttled emission. */
    private queueFrames(data: Buffer): void {
        let buf = this.remainder.length > 0 ? Buffer.concat([this.remainder, data]) : data;
        let offset = 0;
        while (offset + FRAME_BYTES <= buf.length) {
            this.pendingFrames.push(buf.subarray(offset, offset + FRAME_BYTES));
            this.frameCount++;
            offset += FRAME_BYTES;
        }
        this.remainder = offset < buf.length ? Buffer.from(buf.subarray(offset)) : Buffer.alloc(0);

        // Start the drain timer once we have frames
        this.ensureDrainTimer();
    }

    /**
     * Drain pending frames at real-time pace.
     * At playbackRate=1, each frame = 20ms of audio → emit ~50 frames/s.
     * Runs every 100ms and emits however many frames correspond to elapsed wall time.
     */
    private ensureDrainTimer(): void {
        if (this.drainTimer) return;
        this.drainTimer = setInterval(() => this.drainFrames(), 100);
    }

    private stopDrainTimer(): void {
        if (this.drainTimer) {
            clearInterval(this.drainTimer);
            this.drainTimer = null;
        }
    }

    private drainFrames(): void {
        if (!this.running) {
            this.stopDrainTimer();
            return;
        }

        const elapsedMs = Date.now() - this.startedAt;
        const rate = this.options.playbackRate || 1;
        // How many frames *should* have been emitted by now
        // playbackRate > 1 means more audio time per wall-clock second
        const targetFrames = Math.floor((elapsedMs * rate) / FRAME_DURATION_MS);
        const toEmit = Math.min(targetFrames - this.emittedFrames, this.pendingFrames.length);

        for (let i = 0; i < toEmit; i++) {
            this.options.onAudioFrame(this.pendingFrames[i]);
        }
        if (toEmit > 0) {
            this.pendingFrames.splice(0, toEmit);
            this.emittedFrames += toEmit;
        }

        // If extraction is done and all frames drained, signal completion
        if (this.extractionDone && this.pendingFrames.length === 0) {
            this.running = false;
            this.stopDrainTimer();
            logger.info('All media frames drained', {
                url: this.options.url,
                framesEmitted: this.emittedFrames,
                totalBytesReceived: this.totalBytesReceived,
            });
            this.options.onEnd();
        }
    }

    private handleError(err: Error): void {
        if (!this.running) return;
        this.stop();
        this.options.onError(err);
    }

    private killProc(proc: ChildProcess | null): void {
        if (!proc || proc.killed) return;
        try {
            proc.kill('SIGTERM');
        } catch {
            // process already dead
        }
    }
}
