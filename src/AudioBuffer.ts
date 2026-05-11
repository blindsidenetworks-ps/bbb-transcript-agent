// AudioBuffer.ts — accumulates PCM audio frames, flushes as WAV blob

const SAMPLE_RATE = 16000;
const CHANNELS = 1;
const BITS_PER_SAMPLE = 16;
const BYTE_RATE = (SAMPLE_RATE * CHANNELS * BITS_PER_SAMPLE) / 8;
const BLOCK_ALIGN = (CHANNELS * BITS_PER_SAMPLE) / 8;

function buildWavHeader(dataByteLength: number): Buffer {
    const header = Buffer.alloc(44);
    header.write('RIFF', 0, 'ascii');
    header.writeUInt32LE(36 + dataByteLength, 4);
    header.write('WAVE', 8, 'ascii');
    header.write('fmt ', 12, 'ascii');
    header.writeUInt32LE(16, 16);             // PCM subchunk size
    header.writeUInt16LE(1, 20);              // audio format: PCM
    header.writeUInt16LE(CHANNELS, 22);
    header.writeUInt32LE(SAMPLE_RATE, 24);
    header.writeUInt32LE(BYTE_RATE, 28);
    header.writeUInt16LE(BLOCK_ALIGN, 32);
    header.writeUInt16LE(BITS_PER_SAMPLE, 34);
    header.write('data', 36, 'ascii');
    header.writeUInt32LE(dataByteLength, 40);
    return header;
}

export class AudioBuffer {
    private chunks: Buffer[] = [];
    private totalBytes = 0;

    append(pcmChunk: Buffer): void {
        this.chunks.push(pcmChunk);
        this.totalBytes += pcmChunk.byteLength;
    }

    flush(): Buffer {
        const pcm = Buffer.concat(this.chunks, this.totalBytes);
        this.chunks = [];
        this.totalBytes = 0;
        return Buffer.concat([buildWavHeader(pcm.byteLength), pcm]);
    }

    isEmpty(): boolean {
        return this.totalBytes === 0;
    }
}
