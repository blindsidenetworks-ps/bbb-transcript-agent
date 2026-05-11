import { describe, it, expect, beforeEach } from 'vitest';
import { AudioBuffer } from '../src/AudioBuffer.js';

describe('AudioBuffer', () => {
    let buf: AudioBuffer;

    beforeEach(() => {
        buf = new AudioBuffer();
    });

    it('isEmpty() is true on a fresh instance', () => {
        expect(buf.isEmpty()).toBe(true);
    });

    it('isEmpty() is false after append', () => {
        buf.append(Buffer.from([0x00, 0x01]));
        expect(buf.isEmpty()).toBe(false);
    });

    it('flush() returns a Buffer with RIFF/WAVE magic bytes', () => {
        buf.append(Buffer.alloc(32));
        const wav = buf.flush();
        expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
        expect(wav.toString('ascii', 8, 12)).toBe('WAVE');
        expect(wav.toString('ascii', 12, 16)).toBe('fmt ');
        expect(wav.toString('ascii', 36, 40)).toBe('data');
    });

    it('flush() encodes correct WAV header values for mono 16kHz 16-bit PCM', () => {
        const pcmBytes = 3200; // 100ms of 16kHz mono 16-bit
        buf.append(Buffer.alloc(pcmBytes));
        const wav = buf.flush();

        expect(wav.readUInt32LE(4)).toBe(36 + pcmBytes);      // RIFF chunk size
        expect(wav.readUInt16LE(20)).toBe(1);                  // PCM format
        expect(wav.readUInt16LE(22)).toBe(1);                  // mono
        expect(wav.readUInt32LE(24)).toBe(16000);              // sample rate
        expect(wav.readUInt32LE(28)).toBe(32000);              // byte rate
        expect(wav.readUInt16LE(32)).toBe(2);                  // block align
        expect(wav.readUInt16LE(34)).toBe(16);                 // bits per sample
        expect(wav.readUInt32LE(40)).toBe(pcmBytes);           // data chunk size
        expect(wav.byteLength).toBe(44 + pcmBytes);
    });

    it('flush() concatenates multiple appended chunks', () => {
        buf.append(Buffer.from([0x01, 0x02]));
        buf.append(Buffer.from([0x03, 0x04]));
        buf.append(Buffer.from([0x05, 0x06]));
        const wav = buf.flush();
        // 44-byte WAV header + 6 bytes PCM
        expect(wav.byteLength).toBe(50);
        expect(wav.readUInt32LE(40)).toBe(6); // data chunk size
    });

    it('isEmpty() is true after flush', () => {
        buf.append(Buffer.alloc(16));
        buf.flush();
        expect(buf.isEmpty()).toBe(true);
    });

    it('flush() on empty buffer returns a valid WAV header with zero data', () => {
        const wav = buf.flush();
        expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
        expect(wav.readUInt32LE(40)).toBe(0);
        expect(wav.byteLength).toBe(44);
    });

    it('flush() resets state so a second flush returns zero-data WAV', () => {
        buf.append(Buffer.alloc(64));
        buf.flush();
        const second = buf.flush();
        expect(second.readUInt32LE(40)).toBe(0);
    });
});
