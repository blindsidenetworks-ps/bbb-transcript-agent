// WhisperClient.ts — sends audio to Whisper (OpenAI API or local endpoint), returns text

import OpenAI, { toFile } from 'openai';
import { Logger } from './logger.js';

const logger = new Logger('WhisperClient');

type WhisperProvider = 'openai' | 'local';

export class WhisperClient {
    private readonly provider: WhisperProvider;
    private readonly model: string;
    private readonly localUrl: string;
    private readonly openaiClient: OpenAI | null;

    constructor(openaiClient?: OpenAI) {
        const raw = process.env.BBBTRANSCRIPT_WHISPER_PROVIDER ?? 'openai';
        if (raw !== 'openai' && raw !== 'local') {
            throw new Error(`Unknown BBBTRANSCRIPT_WHISPER_PROVIDER: ${raw}`);
        }
        this.provider = raw;
        this.model = process.env.BBBTRANSCRIPT_WHISPER_MODEL ?? 'whisper-1';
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

        const response = await fetch(this.localUrl, { method: 'POST', body: formData });
        if (!response.ok) {
            throw new Error(`Local Whisper HTTP ${response.status}`);
        }
        const json = await response.json() as { text?: string };
        return json.text ?? '';
    }
}
