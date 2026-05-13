// Minimal type declarations for the `modesl` npm package (no @types/modesl available).
// modesl is a maintained fork of the original node-esl FreeSWITCH ESL library.

declare module 'modesl' {
    interface EslEvent {
        getHeader(name: string): string | undefined;
        getBody(): string;
    }

    class Connection {
        constructor(
            host: string,
            port: number,
            password: string,
            readyCallback?: () => void,
        );
        on(event: string, listener: (...args: any[]) => void): this;
        once(event: string, listener: (...args: any[]) => void): this;
        emit(event: string, ...args: any[]): boolean;
        removeListener(event: string, listener: (...args: any[]) => void): this;
        subscribe(events: string[]): void;
        api(command: string, callback?: (result: EslEvent) => void): void;
        end(): void;
    }

    export { Connection, EslEvent };
}
