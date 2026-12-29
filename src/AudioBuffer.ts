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

    get byteLength(): number {
        return this.totalBytes;
    }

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

    /**
     * Take up to maxPcmBytes of PCM from the front of the buffer, return as WAV.
     * The remainder stays in the buffer for the next take/flush.
     */
    take(maxPcmBytes: number): Buffer {
        const pcm = Buffer.concat(this.chunks, this.totalBytes);
        const takeBytes = Math.min(maxPcmBytes, pcm.length);
        const taken = pcm.subarray(0, takeBytes);
        const remaining = pcm.subarray(takeBytes);
        this.chunks = remaining.length > 0 ? [Buffer.from(remaining)] : [];
        this.totalBytes = remaining.length;
        return Buffer.concat([buildWavHeader(taken.length), taken]);
    }

    isEmpty(): boolean {
        return this.totalBytes === 0;
    }
}
