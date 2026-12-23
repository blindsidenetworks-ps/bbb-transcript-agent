import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// ── Hoisted shared state ──────────────────────────────────────────────────────
// vi.hoisted() values are accessible inside vi.mock() factories — they are
// created before the mock factory runs. Module-level `let` declarations are
// NOT accessible there (temporal dead zone).

const state = vi.hoisted(() => ({
    capturedReadyCallback: null as (() => void) | null,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    mockConn: null as any,
}));

// ── Mock modesl ───────────────────────────────────────────────────────────────
// Custom event emitter that avoids importing EventEmitter (which would be in
// the TDZ when the hoisted factory runs).

vi.mock('modesl', () => {
    class MockConnection {
        subscribed: string[][] = [];
        apiCalls: string[] = [];
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        private readonly _listeners: Record<string, Array<(...args: any[]) => void>> = {};

        constructor(
            _host: string,
            _port: number,
            _password: string,
            readyCallback?: () => void,
        ) {
            state.mockConn = this;
            state.capturedReadyCallback = readyCallback ?? null;
        }

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        on(event: string, listener: (...args: any[]) => void): this {
            if (!this._listeners[event]) this._listeners[event] = [];
            this._listeners[event].push(listener);
            return this;
        }

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        emit(event: string, ...args: any[]): void {
            this._listeners[event]?.forEach((l) => l(...args));
        }

        subscribe(events: string[]): void {
            this.subscribed.push(events);
        }

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        api(command: string, callback?: (result: any) => void): void {
            if (command.includes(' list')) {
                // Conference list query — fire callback with empty response, don't track as audio fork call.
                callback?.({ getBody: () => '-ERR Conference not found\n' });
            } else {
                this.apiCalls.push(command);
            }
        }

        end(): void {
            this.emit('end');
        }
    }

    return { Connection: MockConnection };
});

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeEnv(): void {
    process.env.BBBTRANSCRIPT_FREESWITCH_ESL_HOST = '127.0.0.1';
    process.env.BBBTRANSCRIPT_FREESWITCH_ESL_PORT = '8021';
    process.env.BBBTRANSCRIPT_FREESWITCH_ESL_PASSWORD = 'test-password';
}

function buildMemberEvent(
    action: string,
    conferenceId: string,
    uuid: string,
    memberType: string,
): { getHeader: (name: string) => string | undefined } {
    const headers: Record<string, string> = {
        'Event-Subclass': 'conference::maintenance',
        'Action': action,
        'Conference-Name': conferenceId,
        'Channel-Call-UUID': uuid,
        'Member-Type': memberType,
    };
    return { getHeader: (name: string) => headers[name] };
}

// Starts the connector and fires the ESL ready callback so connect() resolves.
// setImmediate fires after the I/O phase, by which time startWss() has
// resolved and connectEsl() has created the mock connection.
async function connectAndReady(
    connector: import('../src/FreeSwitchConnector.js').FreeSwitchConnector,
): Promise<void> {
    const connectPromise = connector.connect();
    await new Promise<void>((resolve) => setImmediate(resolve));
    state.capturedReadyCallback?.();
    await connectPromise;
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('FreeSwitchConnector', () => {
    let FreeSwitchConnector: typeof import('../src/FreeSwitchConnector.js').FreeSwitchConnector;

    beforeEach(async () => {
        makeEnv();
        state.capturedReadyCallback = null;
        state.mockConn = null;
        ({ FreeSwitchConnector } = await import('../src/FreeSwitchConnector.js'));
    });

    afterEach(() => {
        vi.clearAllMocks();
        delete process.env.BBBTRANSCRIPT_FREESWITCH_ESL_PASSWORD;
    });

    it('throws at construction if ESL password is missing', () => {
        delete process.env.BBBTRANSCRIPT_FREESWITCH_ESL_PASSWORD;
        expect(() => new FreeSwitchConnector('meeting-1', vi.fn())).toThrow(
            'BBBTRANSCRIPT_FREESWITCH_ESL_PASSWORD is required',
        );
    });

    it('connects and subscribes to conference::maintenance events', async () => {
        const connector = new FreeSwitchConnector('meeting-1', vi.fn());
        await connectAndReady(connector);

        expect(state.mockConn).not.toBeNull();
        expect(state.mockConn.subscribed.length).toBeGreaterThanOrEqual(1);
        expect(state.mockConn.subscribed[0]).toContain('CUSTOM conference::maintenance');

        connector.disconnect();
    });

    it('exposes an ephemeral wssPort after connect', async () => {
        const connector = new FreeSwitchConnector('meeting-1', vi.fn());
        await connectAndReady(connector);

        expect(connector.audioWssPort).toBeGreaterThan(0);
        expect(connector.audioWssPort).toBeLessThanOrEqual(65535);

        connector.disconnect();
    });

    it('issues uuid_audio_fork when a participant starts talking in the matching conference', async () => {
        const connector = new FreeSwitchConnector('conf-42', vi.fn());
        await connectAndReady(connector);

        state.mockConn.emit(
            'esl::event::CUSTOM::*',
            buildMemberEvent('start-talking', 'conf-42', 'uuid-abc', 'member'),
        );

        expect(state.mockConn.apiCalls.length).toBe(1);
        expect(state.mockConn.apiCalls[0]).toMatch(
            /^uuid_audio_fork uuid-abc start ws:\/\/127\.0\.0\.1:\d+ mono 16000$/,
        );

        connector.disconnect();
    });

    it('does NOT issue uuid_audio_fork on add-member alone (requires start-talking)', async () => {
        const connector = new FreeSwitchConnector('conf-42', vi.fn());
        await connectAndReady(connector);

        state.mockConn.emit(
            'esl::event::CUSTOM::*',
            buildMemberEvent('add-member', 'conf-42', 'uuid-student', 'member'),
        );

        expect(state.mockConn.apiCalls.length).toBe(0);

        connector.disconnect();
    });

    it('does NOT issue uuid_audio_fork for a different conference', async () => {
        const connector = new FreeSwitchConnector('conf-42', vi.fn());
        await connectAndReady(connector);

        state.mockConn.emit(
            'esl::event::CUSTOM::*',
            buildMemberEvent('start-talking', 'conf-99', 'uuid-other', 'member'),
        );

        expect(state.mockConn.apiCalls.length).toBe(0);

        connector.disconnect();
    });

    it('forwards PCM frames received on the WebSocket to onAudioFrame', async () => {
        const onAudioFrame = vi.fn();
        const connector = new FreeSwitchConnector('conf-42', onAudioFrame);
        await connectAndReady(connector);

        const { WebSocket } = await import('ws');
        const ws = new WebSocket(`ws://127.0.0.1:${connector.audioWssPort}`);
        await new Promise<void>((resolve) => ws.once('open', resolve));

        const testFrame = Buffer.from([0x01, 0x02, 0x03, 0x04]);
        ws.send(testFrame);

        await new Promise((resolve) => setTimeout(resolve, 50));

        expect(onAudioFrame).toHaveBeenCalledWith(testFrame);

        ws.close();
        connector.disconnect();
    });

    it('stops the audio fork when the speaker leaves', async () => {
        const connector = new FreeSwitchConnector('conf-42', vi.fn());
        await connectAndReady(connector);

        state.mockConn.emit(
            'esl::event::CUSTOM::*',
            buildMemberEvent('start-talking', 'conf-42', 'uuid-mod', 'member'),
        );
        expect(state.mockConn.apiCalls.length).toBe(1);
        expect(state.mockConn.apiCalls[0]).toContain('start');

        state.mockConn.emit(
            'esl::event::CUSTOM::*',
            buildMemberEvent('del-member', 'conf-42', 'uuid-mod', 'member'),
        );
        expect(state.mockConn.apiCalls.length).toBe(2);
        expect(state.mockConn.apiCalls[1]).toContain('stop');

        connector.disconnect();
    });

    it('does not stop fork when a different UUID leaves', async () => {
        const connector = new FreeSwitchConnector('conf-42', vi.fn());
        await connectAndReady(connector);

        state.mockConn.emit(
            'esl::event::CUSTOM::*',
            buildMemberEvent('start-talking', 'conf-42', 'uuid-mod', 'member'),
        );

        state.mockConn.emit(
            'esl::event::CUSTOM::*',
            buildMemberEvent('del-member', 'conf-42', 'uuid-other', 'member'),
        );

        expect(state.mockConn.apiCalls.length).toBe(1);
        expect(state.mockConn.apiCalls[0]).toContain('start');

        connector.disconnect();
    });

    it('attempts ESL reconnect after disconnect', async () => {
        const connector = new FreeSwitchConnector('conf-42', vi.fn());
        await connectAndReady(connector);

        const firstConn = state.mockConn;
        state.capturedReadyCallback = null;
        state.mockConn = null;

        // Switch to fake timers AFTER the initial connect (which relies on I/O)
        vi.useFakeTimers();

        // Simulate ESL drop
        firstConn.emit('end');

        // Advance past the initial 1 s backoff
        vi.advanceTimersByTime(1100);
        await Promise.resolve();
        await Promise.resolve();

        // Fire ready callback for the new connection
        state.capturedReadyCallback?.();
        await Promise.resolve();

        expect(state.mockConn).not.toBeNull();
        expect(state.mockConn).not.toBe(firstConn);

        vi.useRealTimers();
        connector.disconnect();
    });

    it('does not attempt reconnect after explicit disconnect()', async () => {
        const connector = new FreeSwitchConnector('conf-42', vi.fn());
        await connectAndReady(connector);

        connector.disconnect();
        state.capturedReadyCallback = null;
        state.mockConn = null;

        vi.useFakeTimers();
        vi.advanceTimersByTime(5000);
        await Promise.resolve();

        // No new connection should have been created
        expect(state.mockConn).toBeNull();

        vi.useRealTimers();
    });
});
