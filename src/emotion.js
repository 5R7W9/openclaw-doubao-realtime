import { DOUBAO_INPUT_SAMPLE_RATE, PCM16_BYTES_PER_SAMPLE } from './audio.js';
import { readString } from './values.js';

const DASHSCOPE_QWEN_ASR_PATH = '/api/v1/services/aigc/multimodal-generation/generation';
const EMOTION_TAGS = Object.freeze({
  angry: '怒',
  happy: '喜',
  sad: '低',
  surprised: '惊',
  disgusted: '厌',
  fearful: '惧',
  neutral: '平',
});

export function createDashScopeEmotionTagger(config = {}, options = {}) {
  if (!config?.enabled || !config.apiKey) {
    return undefined;
  }
  return new DashScopeEmotionTagger(config, options);
}

export class DashScopeEmotionTagger {
  constructor(config, options = {}) {
    this.config = {
      ...config,
      baseUrl: trimTrailingSlash(config.baseUrl),
    };
    this.fetch = options.fetch ?? globalThis.fetch;
    this.sampleRateHz = options.sampleRateHz ?? DOUBAO_INPUT_SAMPLE_RATE;
    this.logger = options.logger;
    this.onEvent = options.onEvent;
    this.activeTurnId = undefined;
    this.preTurnAudio = Buffer.alloc(0);
    this.audio = Buffer.alloc(0);
    this.inFlight = undefined;
    this.submittedTurnId = undefined;
    this.readyTags = new Map();
    this.disabled = typeof this.fetch !== 'function';
  }

  startTurn(turnId) {
    this.activeTurnId = turnId;
    this.audio = Buffer.from(this.preTurnAudio);
    this.submittedTurnId = undefined;
    this.emitEvent('emotion_turn_started', {
      turnId,
      audioMs: pcmBytesToMs(this.audio.length, this.sampleRateHz),
    });
    return this.maybeSubmit();
  }

  offerAudio(audio) {
    if (this.disabled) {
      return undefined;
    }
    const chunk = Buffer.isBuffer(audio) ? audio : Buffer.from(audio);
    if (chunk.length === 0) {
      return undefined;
    }

    this.preTurnAudio = appendAndTrimPcm(this.preTurnAudio, chunk, this.maxBytes);
    if (this.activeTurnId === undefined) {
      return undefined;
    }
    this.audio = appendAndTrimPcm(this.audio, chunk, this.maxBytes);
    return this.maybeSubmit();
  }

  maybeSubmit() {
    if (this.disabled || this.inFlight || this.activeTurnId === undefined || this.audio.length < this.triggerBytes || this.submittedTurnId === this.activeTurnId) {
      return undefined;
    }
    const turnId = this.activeTurnId;
    const snapshot = Buffer.from(this.audio);
    this.submittedTurnId = turnId;
    this.emitEvent('emotion_request_started', {
      turnId,
      audioMs: pcmBytesToMs(snapshot.length, this.sampleRateHz),
    });
    const pending = this.recognize(snapshot, turnId).finally(() => {
      if (this.inFlight === pending) {
        this.inFlight = undefined;
        const next = this.maybeSubmit();
        if (next && typeof next.catch === 'function') {
          next.catch(() => undefined);
        }
      }
    });
    this.inFlight = pending;
    pending.catch(() => undefined);
    return pending;
  }

  consumeReadyTag(turnId) {
    const tag = this.readyTags.get(turnId);
    this.readyTags.delete(turnId);
    return tag;
  }

  close() {
    this.disabled = true;
    this.preTurnAudio = Buffer.alloc(0);
    this.audio = Buffer.alloc(0);
    this.readyTags.clear();
  }

  get triggerBytes() {
    return Math.max(1, Math.round(this.config.triggerAudioMs * this.sampleRateHz * PCM16_BYTES_PER_SAMPLE / 1000));
  }

  get maxBytes() {
    return Math.max(this.triggerBytes, Math.round(this.config.maxAudioSeconds * this.sampleRateHz * PCM16_BYTES_PER_SAMPLE));
  }

  async recognize(pcm16, turnId) {
    try {
      const tag = await recognizeDashScopeEmotion({
        config: this.config,
        fetch: this.fetch,
        pcm16,
        sampleRateHz: this.sampleRateHz,
      });
      if (tag) {
        this.readyTags.set(turnId, tag);
        this.emitEvent('emotion_ready', {
          turnId,
          emotionTag: tag,
        });
      } else {
        this.emitEvent('emotion_omitted', {
          turnId,
          reason: 'neutral_or_unmapped',
        });
      }
    } catch (error) {
      if (isAuthError(error)) {
        this.disabled = true;
      }
      this.emitEvent('emotion_failed', {
        turnId,
        reason: errorMessage(error),
        status: error?.status,
      });
      this.logWarn(error);
    }
  }

  logWarn(error) {
    try {
      this.logger?.warn?.(`[doubao-realtime] Emotion tagging skipped: ${errorMessage(error)}`);
    } catch {
      // Optional telemetry must never disturb the call path.
    }
  }

  emitEvent(type, detail = {}) {
    try {
      this.onEvent?.({
        type,
        ...detail,
      });
    } catch {
      // Optional telemetry must never disturb the call path.
    }
  }
}

export async function recognizeDashScopeEmotion({ config, fetch, pcm16, sampleRateHz = DOUBAO_INPUT_SAMPLE_RATE }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);
  timer.unref?.();
  try {
    const response = await fetch(`${trimTrailingSlash(config.baseUrl)}${DASHSCOPE_QWEN_ASR_PATH}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(buildDashScopeEmotionRequest({
        model: config.model,
        pcm16,
        sampleRateHz,
      })),
      signal: controller.signal,
    });
    const text = await response.text();
    const json = parseJson(text);
    if (!response.ok) {
      throw new DashScopeEmotionError(readDashScopeError(json) ?? `DashScope emotion request failed with HTTP ${response.status}`, response.status);
    }
    return mapEmotionToTag(parseDashScopeEmotionResponse(json), {
      omitNeutral: config.omitNeutral,
    });
  } finally {
    clearTimeout(timer);
  }
}

export function buildDashScopeEmotionRequest({ model, pcm16, sampleRateHz = DOUBAO_INPUT_SAMPLE_RATE }) {
  const wav = encodePcm16Wav(pcm16, { sampleRateHz });
  return {
    model,
    input: {
      messages: [{
        role: 'user',
        content: [{
          audio: `data:audio/wav;base64,${wav.toString('base64')}`,
        }],
      }],
    },
    parameters: {
      asr_options: {
        enable_itn: false,
      },
    },
  };
}

export function parseDashScopeEmotionResponse(value) {
  const annotations = [
    value?.output?.choices?.[0]?.message?.annotations,
    value?.choices?.[0]?.message?.annotations,
  ];
  for (const list of annotations) {
    if (!Array.isArray(list)) {
      continue;
    }
    for (const annotation of list) {
      const emotion = readString(annotation?.emotion);
      if (emotion) {
        return emotion.toLowerCase();
      }
    }
  }
  return undefined;
}

export function mapEmotionToTag(emotion, options = {}) {
  const key = readString(emotion)?.toLowerCase();
  if (!key) {
    return undefined;
  }
  if (key === 'neutral' && options.omitNeutral !== false) {
    return undefined;
  }
  return EMOTION_TAGS[key];
}

export function encodePcm16Wav(pcm16, { sampleRateHz = DOUBAO_INPUT_SAMPLE_RATE } = {}) {
  const audio = Buffer.isBuffer(pcm16) ? pcm16 : Buffer.from(pcm16);
  const header = Buffer.alloc(44);
  const byteRate = sampleRateHz * PCM16_BYTES_PER_SAMPLE;
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + audio.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRateHz, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(PCM16_BYTES_PER_SAMPLE, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(audio.length, 40);
  return Buffer.concat([header, audio]);
}

class DashScopeEmotionError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'DashScopeEmotionError';
    this.status = status;
  }
}

function appendAndTrimPcm(previous, chunk, maxBytes) {
  const combined = previous.length > 0 ? Buffer.concat([previous, chunk]) : Buffer.from(chunk);
  return combined.length > maxBytes
    ? combined.subarray(combined.length - maxBytes)
    : combined;
}

function pcmBytesToMs(bytes, sampleRateHz) {
  return Math.round(bytes / Math.max(1, sampleRateHz * PCM16_BYTES_PER_SAMPLE) * 1000);
}

function trimTrailingSlash(value) {
  return readString(value)?.replace(/\/+$/, '') ?? '';
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function readDashScopeError(json) {
  const code = readString(json?.code) ?? readString(json?.error?.code);
  const message = readString(json?.message) ?? readString(json?.error?.message);
  return code && message ? `${code}: ${message}` : message ?? code;
}

function isAuthError(error) {
  return error?.status === 401 || error?.status === 403;
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}
