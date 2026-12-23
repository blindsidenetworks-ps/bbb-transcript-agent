import { describe, expect, it } from 'vitest';
import { describeSink, resolveDefaultSinks } from '../src/sinks.js';

describe('resolveDefaultSinks', () => {
    it('has no sinks and no deprecation when nothing is configured', () => {
        expect(resolveDefaultSinks({})).toEqual({ sinks: [], deprecation: undefined });
    });

    it('reads BBBTRANSCRIPT_SINK_URL and _SECRET', () => {
        const r = resolveDefaultSinks({ BBBTRANSCRIPT_SINK_URL: 'https://x.test/in', BBBTRANSCRIPT_SINK_SECRET: 's' });
        expect(r.sinks).toEqual([{ url: 'https://x.test/in', secret: 's' }]);
        expect(r.deprecation).toBeUndefined();
    });

    it('maps the old AIBOT variables to <url>/transcript/chunk with a deprecation note', () => {
        const r = resolveDefaultSinks({ BBBTRANSCRIPT_AIBOT_URL: 'http://127.0.0.1:3200/', BBBTRANSCRIPT_AIBOT_SECRET: 'old' });
        expect(r.sinks).toEqual([{ url: 'http://127.0.0.1:3200/transcript/chunk', secret: 'old' }]);
        expect(r.deprecation).toMatch(/deprecated/);
        expect(r.deprecation).not.toMatch(/old/);
    });

    it('combines new and old variables and drops duplicate URLs', () => {
        const r = resolveDefaultSinks({
            BBBTRANSCRIPT_SINK_URL: 'http://127.0.0.1:3200/transcript/chunk',
            BBBTRANSCRIPT_AIBOT_URL: 'http://127.0.0.1:3200',
            BBBTRANSCRIPT_SINKS: JSON.stringify([{ url: 'http://other.test/in' }]),
        });
        expect(r.sinks.map((s) => s.url)).toEqual(['http://127.0.0.1:3200/transcript/chunk', 'http://other.test/in']);
    });

    it('rejects invalid configuration', () => {
        expect(() => resolveDefaultSinks({ BBBTRANSCRIPT_SINK_URL: 'not a url' })).toThrow();
        expect(() => resolveDefaultSinks({ BBBTRANSCRIPT_SINK_URL: 'ftp://x.test/in' })).toThrow();
        expect(() => resolveDefaultSinks({ BBBTRANSCRIPT_SINKS: '{' })).toThrow(/JSON/);
    });
});

describe('describeSink', () => {
    it('hides query string and credentials', () => {
        expect(describeSink({ url: 'https://u:p@x.test/in?token=abc' })).toBe('https://x.test/in');
    });
});
