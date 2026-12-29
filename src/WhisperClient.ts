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

// WhisperClient.ts — sends audio to Whisper (OpenAI API or local endpoint), returns text

import OpenAI, { toFile } from 'openai';
import { Logger } from './logger.js';

const logger = new Logger('WhisperClient');

type WhisperProvider = 'openai' | 'local';

// 120 seconds — generous timeout for 30-second audio chunks on CPU
const WHISPER_REQUEST_TIMEOUT_MS = 120_000;

export class WhisperClient {
    private readonly provider: WhisperProvider;
    private readonly model: string;
    private readonly language: string;
    private readonly localUrl: string;
    private readonly openaiClient: OpenAI | null;

    constructor(openaiClient?: OpenAI) {
        const raw = process.env.BBBTRANSCRIPT_WHISPER_PROVIDER ?? 'openai';
        if (raw !== 'openai' && raw !== 'local') {
            throw new Error(`Unknown BBBTRANSCRIPT_WHISPER_PROVIDER: ${raw}`);
        }
        this.provider = raw;
        this.model = process.env.BBBTRANSCRIPT_WHISPER_MODEL ?? 'whisper-1';
        this.language = process.env.BBBTRANSCRIPT_WHISPER_LANGUAGE ?? 'en';
        this.localUrl = process.env.BBBTRANSCRIPT_WHISPER_LOCAL_URL ?? '';
        this.openaiClient = openaiClient ?? (this.provider === 'openai'
            ? new OpenAI({ apiKey: process.env.BBBTRANSCRIPT_WHISPER_API_KEY })
            : null);
    }

    async transcribe(audioBuffer: Buffer): Promise<string> {
        try {
            const text = this.provider === 'openai'
                ? await this.transcribeWithOpenAI(audioBuffer)
                : await this.transcribeWithLocal(audioBuffer);
            logger.debug('Transcription complete', { provider: this.provider, chars: text.length });
            return text;
        } catch (err) {
            logger.error('Transcription failed', {
                provider: this.provider,
                error: err instanceof Error ? err.message : String(err),
            });
            throw err;
        }
    }

    private async transcribeWithOpenAI(audioBuffer: Buffer): Promise<string> {
        const file = await toFile(audioBuffer, 'audio.wav', { type: 'audio/wav' });
        const result = await this.openaiClient!.audio.transcriptions.create({
            file,
            model: this.model,
            language: this.language,
        });
        return result.text ?? '';
    }

    private async transcribeWithLocal(audioBuffer: Buffer): Promise<string> {
        if (!this.localUrl) {
            throw new Error('BBBTRANSCRIPT_WHISPER_LOCAL_URL is required for local provider');
        }
        const formData = new FormData();
        formData.append('file', new Blob([audioBuffer], { type: 'audio/wav' }), 'audio.wav');
        formData.append('model', this.model);
        formData.append('language', this.language);

        const response = await fetch(this.localUrl, {
            method: 'POST',
            body: formData,
            signal: AbortSignal.timeout(WHISPER_REQUEST_TIMEOUT_MS),
        });
        if (!response.ok) {
            throw new Error(`Local Whisper HTTP ${response.status}`);
        }
        const json = await response.json() as { text?: string };
        return json.text ?? '';
    }
}
