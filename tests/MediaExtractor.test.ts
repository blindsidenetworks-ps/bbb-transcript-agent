import { describe, expect, it, vi } from 'vitest';
import { MediaExtractor, type MediaExtractorOptions } from '../src/MediaExtractor.js';

/**
 * MediaExtractor tests.
 *
 * Unit-level tests that validate argument building, frame splitting, etc.
 * Spawning real ffmpeg/yt-dlp is NOT tested here — those require integration
 * tests with the binaries installed.
 */

function makeOptions(overrides?: Partial<MediaExtractorOptions>): MediaExtractorOptions {
    return {
        url: 'https://example.com/video.mp4',
        seekSeconds: 0,
        playbackRate: 1.0,
        onAudioFrame: vi.fn(),
        onError: vi.fn(),
        onEnd: vi.fn(),
        ...overrides,
    };
}

describe('MediaExtractor — construction and state', () => {
    it('should not be running after construction', () => {
        const extractor = new MediaExtractor(makeOptions());
        expect(extractor.isRunning()).toBe(false);
    });

    it('stop() on non-running extractor is a no-op', () => {
        const extractor = new MediaExtractor(makeOptions());
        expect(() => extractor.stop()).not.toThrow();
        expect(extractor.isRunning()).toBe(false);
    });
});

describe('MediaExtractor — queueFrames (frame splitting)', () => {
    it('queues full 640-byte frames', () => {
        const extractor = new MediaExtractor(makeOptions());

        const queueFrames = (extractor as unknown as { queueFrames: (data: Buffer) => void }).queueFrames.bind(extractor);
        const getPending = () => (extractor as unknown as { pendingFrames: Buffer[] }).pendingFrames;

        // Send exactly 1280 bytes = 2 frames
        const data = Buffer.alloc(1280, 0xAB);
        queueFrames(data);

        expect(getPending().length).toBe(2);
        expect(getPending()[0].length).toBe(640);
        expect(getPending()[1].length).toBe(640);
    });

    it('buffers partial frames across calls', () => {
        const extractor = new MediaExtractor(makeOptions());
        const queueFrames = (extractor as unknown as { queueFrames: (data: Buffer) => void }).queueFrames.bind(extractor);
        const getPending = () => (extractor as unknown as { pendingFrames: Buffer[] }).pendingFrames;

        // Send 500 bytes first (less than one frame)
        queueFrames(Buffer.alloc(500, 0x01));
        expect(getPending().length).toBe(0);

        // Send another 500 bytes — total 1000, expect 1 frame (640), 360 remain
        queueFrames(Buffer.alloc(500, 0x02));
        expect(getPending().length).toBe(1);
        expect(getPending()[0].length).toBe(640);
    });

    it('queues nothing for empty input', () => {
        const extractor = new MediaExtractor(makeOptions());
        const queueFrames = (extractor as unknown as { queueFrames: (data: Buffer) => void }).queueFrames.bind(extractor);
        const getPending = () => (extractor as unknown as { pendingFrames: Buffer[] }).pendingFrames;

        queueFrames(Buffer.alloc(0));
        expect(getPending().length).toBe(0);
    });
});

describe('MediaExtractor — buildFfmpegArgs', () => {
    it('includes seek arg when seekSeconds > 0', () => {
        const extractor = new MediaExtractor(makeOptions({ seekSeconds: 42 }));
        const buildArgs = (extractor as unknown as {
            buildFfmpegArgs: (seek: number, rate: number, inputUrl?: string) => string[];
        }).buildFfmpegArgs.bind(extractor);

        const args = buildArgs(42, 1.0, 'https://example.com/video.mp4');
        expect(args).toContain('-ss');
        expect(args).toContain('42');
    });

    it('does not include seek when seekSeconds is 0', () => {
        const extractor = new MediaExtractor(makeOptions());
        const buildArgs = (extractor as unknown as {
            buildFfmpegArgs: (seek: number, rate: number, inputUrl?: string) => string[];
        }).buildFfmpegArgs.bind(extractor);

        const args = buildArgs(0, 1.0, 'https://example.com/video.mp4');
        expect(args).not.toContain('-ss');
    });

    it('includes atempo filter when playbackRate != 1.0', () => {
        const extractor = new MediaExtractor(makeOptions());
        const buildArgs = (extractor as unknown as {
            buildFfmpegArgs: (seek: number, rate: number, inputUrl?: string) => string[];
        }).buildFfmpegArgs.bind(extractor);

        const args = buildArgs(0, 1.5);
        expect(args).toContain('-af');
        expect(args).toContain('atempo=1.5');
    });

    it('uses pipe:0 as input when no inputUrl provided', () => {
        const extractor = new MediaExtractor(makeOptions());
        const buildArgs = (extractor as unknown as {
            buildFfmpegArgs: (seek: number, rate: number, inputUrl?: string) => string[];
        }).buildFfmpegArgs.bind(extractor);

        const args = buildArgs(0, 1.0);
        expect(args).toContain('pipe:0');
    });

    it('uses direct URL as input when inputUrl provided', () => {
        const extractor = new MediaExtractor(makeOptions());
        const buildArgs = (extractor as unknown as {
            buildFfmpegArgs: (seek: number, rate: number, inputUrl?: string) => string[];
        }).buildFfmpegArgs.bind(extractor);

        const args = buildArgs(0, 1.0, 'https://example.com/video.mp4');
        expect(args).toContain('https://example.com/video.mp4');
        expect(args).not.toContain('pipe:0');
    });

    it('always outputs s16le at 16kHz mono to pipe:1', () => {
        const extractor = new MediaExtractor(makeOptions());
        const buildArgs = (extractor as unknown as {
            buildFfmpegArgs: (seek: number, rate: number, inputUrl?: string) => string[];
        }).buildFfmpegArgs.bind(extractor);

        const args = buildArgs(0, 1.0);
        expect(args).toContain('-f');
        expect(args).toContain('s16le');
        expect(args).toContain('-ar');
        expect(args).toContain('16000');
        expect(args).toContain('-ac');
        expect(args).toContain('1');
        expect(args).toContain('pipe:1');
    });
});

describe('MediaExtractor — needsYtdlp', () => {
    const makeForUrl = (url: string) => {
        const extractor = new MediaExtractor(makeOptions({ url }));
        return (extractor as unknown as { needsYtdlp: () => boolean }).needsYtdlp.bind(extractor);
    };

    it('returns true for youtube.com', () => {
        expect(makeForUrl('https://www.youtube.com/watch?v=abc')()).toBe(true);
    });

    it('returns true for youtu.be', () => {
        expect(makeForUrl('https://youtu.be/abc')()).toBe(true);
    });

    it('returns true for vimeo.com', () => {
        expect(makeForUrl('https://vimeo.com/123')()).toBe(true);
    });

    it('returns false for a direct mp4 URL', () => {
        expect(makeForUrl('https://cdn.example.com/video.mp4')()).toBe(false);
    });

    it('returns false for an invalid URL', () => {
        expect(makeForUrl('not-a-url')()).toBe(false);
    });
});
