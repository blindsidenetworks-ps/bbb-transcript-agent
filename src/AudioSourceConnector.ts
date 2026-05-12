// AudioSourceConnector.ts — common interface for audio source backends

export interface AudioSourceConnector {
    connect(): Promise<void>;
    disconnect(): void;
}
