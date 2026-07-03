import { DoubaoRealtimeVoiceBridge } from './bridge.js';
import { readString } from './values.js';

export const PROVIDER_ID = 'doubao-realtime';
export const PROVIDER_LABEL = 'Doubao Realtime Voice';
export const DEFAULT_URL = 'wss://openspeech.bytedance.com/api/v3/realtime/dialogue';
export const DEFAULT_RESOURCE_ID = 'volc.speech.dialog';
export const DEFAULT_MODEL = '1.2.1.1';
export const DEFAULT_SPEAKER = 'zh_female_vv_jupiter_bigtts';
export const DEFAULT_INPUT_MODE = 'keep_alive';
export const DEFAULT_ASR_END_SMOOTH_WINDOW_MS = 500;
export const DEFAULT_EMOTION_PROVIDER = 'dashscope-qwen-asr-flash';
export const DEFAULT_DASHSCOPE_BASE_URL = 'https://dashscope.aliyuncs.com';
export const DEFAULT_DASHSCOPE_EMOTION_MODEL = 'qwen3-asr-flash';
export const DEFAULT_EMOTION_TIMEOUT_MS = 1400;
export const DEFAULT_EMOTION_TRIGGER_AUDIO_MS = 1200;
export const DEFAULT_EMOTION_MAX_AUDIO_SECONDS = 4;
export const REALTIME_MODELS = Object.freeze(['1.2.1.1', '2.2.0.0']);
export const REALTIME_VOICES = Object.freeze([
  'zh_female_vv_jupiter_bigtts',
  'zh_male_lanyinmianbao_uranus_bigtts',
]);

export const REALTIME_VOICE_AUDIO_FORMAT_PCM16_24KHZ = Object.freeze({
  encoding: 'pcm16',
  sampleRateHz: 24000,
  channels: 1,
});

export function buildDoubaoRealtimeVoiceProvider() {
  return {
    id: PROVIDER_ID,
    label: PROVIDER_LABEL,
    defaultModel: DEFAULT_MODEL,
    models: REALTIME_MODELS,
    voices: REALTIME_VOICES,
    capabilities: {
      transports: ['gateway-relay'],
      inputAudioFormats: [REALTIME_VOICE_AUDIO_FORMAT_PCM16_24KHZ],
      outputAudioFormats: [REALTIME_VOICE_AUDIO_FORMAT_PCM16_24KHZ],
      supportsBrowserSession: false,
      supportsBargeIn: true,
      supportsToolCalls: true,
    },
    resolveConfig: ({ rawConfig, env }) => normalizeDoubaoRealtimeConfig(rawConfig, env),
    isConfigured: ({ providerConfig, env }) => isDoubaoRealtimeConfigured(normalizeDoubaoRealtimeConfig(providerConfig, env)),
    createBridge: (req) => new DoubaoRealtimeVoiceBridge({
      ...req,
      doubaoConfig: normalizeDoubaoRealtimeConfig(req.providerConfig, req.env),
    }),
  };
}

export function normalizeDoubaoRealtimeConfig(rawConfig = {}, env = process.env) {
  const raw = rawConfig && typeof rawConfig === 'object' ? rawConfig : {};
  const model = readString(raw.model) ?? readString(env.VOLCENGINE_REALTIME_MODEL) ?? DEFAULT_MODEL;
  const speaker = readString(raw.voice) ?? readString(raw.speaker) ?? readString(env.VOLCENGINE_REALTIME_SPEAKER) ?? DEFAULT_SPEAKER;
  return {
    appId: readString(raw.appId) ?? readString(env.VOLCENGINE_REALTIME_APP_ID) ?? readString(env.DOUBAO_REALTIME_APP_ID),
    accessKey: readString(raw.accessKey) ?? readString(raw.apiKey) ?? readString(env.VOLCENGINE_REALTIME_ACCESS_KEY) ?? readString(env.VOLCENGINE_REALTIME_API_KEY) ?? readString(env.DOUBAO_REALTIME_ACCESS_KEY),
    appKey: readString(raw.appKey) ?? readString(env.VOLCENGINE_REALTIME_APP_KEY),
    resourceId: readString(raw.resourceId) ?? readString(env.VOLCENGINE_REALTIME_RESOURCE_ID) ?? DEFAULT_RESOURCE_ID,
    url: readString(raw.url) ?? readString(env.VOLCENGINE_REALTIME_URL) ?? DEFAULT_URL,
    model,
    speaker,
    botName: readString(raw.botName) ?? readString(env.VOLCENGINE_REALTIME_BOT_NAME),
    systemRole: readString(raw.systemRole) ?? readString(env.VOLCENGINE_REALTIME_SYSTEM_ROLE),
    speakingStyle: readString(raw.speakingStyle) ?? readString(env.VOLCENGINE_REALTIME_SPEAKING_STYLE),
    characterManifest: readString(raw.characterManifest) ?? readString(env.VOLCENGINE_REALTIME_CHARACTER_MANIFEST),
    dialogId: readString(raw.dialogId) ?? readString(env.VOLCENGINE_REALTIME_DIALOG_ID),
    inputMode: readString(raw.inputMode) ?? readString(env.VOLCENGINE_REALTIME_INPUT_MODE) ?? DEFAULT_INPUT_MODE,
    asrEndSmoothWindowMs: readInteger(raw.asrEndSmoothWindowMs, 500, 50_000)
      ?? readInteger(raw.endSmoothWindowMs, 500, 50_000)
      ?? readInteger(raw.end_smooth_window_ms, 500, 50_000)
      ?? readInteger(env.VOLCENGINE_REALTIME_ASR_END_SMOOTH_WINDOW_MS, 500, 50_000)
      ?? DEFAULT_ASR_END_SMOOTH_WINDOW_MS,
    strictAudit: readBoolean(raw.strictAudit),
    allowProviderDirectResponses: readBoolean(raw.allowProviderDirectResponses) === true,
    tts2Model: readString(raw.tts2Model)
      ?? readString(raw.tts20Model)
      ?? readString(raw.tts_2_0_model)
      ?? readString(raw['tts_2.0_model'])
      ?? readString(env.VOLCENGINE_REALTIME_TTS_2_0_MODEL)
      ?? inferTts2Model({ model, speaker }),
    speechRate: readInteger(raw.speechRate, -50, 100),
    loudnessRate: readInteger(raw.loudnessRate, -50, 100),
    emotionTagging: normalizeEmotionTaggingConfig(raw, env),
  };
}

export function isDoubaoRealtimeConfigured(config) {
  return Boolean(config?.appId && config?.accessKey && config?.appKey);
}

function readBoolean(value) {
  return typeof value === 'boolean' ? value : undefined;
}

function readBooleanFlag(value) {
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(normalized)) {
    return true;
  }
  if (['false', '0', 'no', 'off'].includes(normalized)) {
    return false;
  }
  return undefined;
}

function readInteger(value, min, max) {
  const parsed = typeof value === 'string' && /^-?\d+$/.test(value.trim())
    ? Number.parseInt(value.trim(), 10)
    : value;
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    return undefined;
  }
  return parsed;
}

function inferTts2Model({ model, speaker }) {
  if (model !== DEFAULT_MODEL) {
    return undefined;
  }
  return isRealtimeCloneSpeaker(speaker) ? 'expressive' : undefined;
}

function isRealtimeCloneSpeaker(speaker) {
  return typeof speaker === 'string' && (speaker.startsWith('S_') || speaker.startsWith('saturn_'));
}

function normalizeEmotionTaggingConfig(raw = {}, env = process.env) {
  const source = raw.emotionTagging && typeof raw.emotionTagging === 'object' && !Array.isArray(raw.emotionTagging)
    ? raw.emotionTagging
    : {};
  const requested = readBoolean(source.enabled)
    ?? readBoolean(raw.emotionTaggingEnabled)
    ?? readBooleanFlag(env.DASHSCOPE_EMOTION_TAGGING_ENABLED)
    ?? false;
  if (!requested) {
    return undefined;
  }

  const apiKey = readString(source.apiKey)
    ?? readString(raw.dashscopeApiKey)
    ?? readString(env.DASHSCOPE_API_KEY);
  return {
    enabled: Boolean(apiKey),
    provider: readString(source.provider) ?? DEFAULT_EMOTION_PROVIDER,
    apiKey,
    baseUrl: readString(source.baseUrl)
      ?? readString(raw.dashscopeBaseUrl)
      ?? readString(env.DASHSCOPE_API_BASE_URL)
      ?? DEFAULT_DASHSCOPE_BASE_URL,
    model: readString(source.model)
      ?? readString(env.DASHSCOPE_EMOTION_MODEL)
      ?? DEFAULT_DASHSCOPE_EMOTION_MODEL,
    timeoutMs: readInteger(source.timeoutMs, 100, 10_000)
      ?? readInteger(env.DASHSCOPE_EMOTION_TIMEOUT_MS, 100, 10_000)
      ?? DEFAULT_EMOTION_TIMEOUT_MS,
    triggerAudioMs: readInteger(source.triggerAudioMs, 100, 10_000)
      ?? readInteger(env.DASHSCOPE_EMOTION_TRIGGER_AUDIO_MS, 100, 10_000)
      ?? DEFAULT_EMOTION_TRIGGER_AUDIO_MS,
    maxAudioSeconds: readInteger(source.maxAudioSeconds, 1, 20)
      ?? readInteger(env.DASHSCOPE_EMOTION_MAX_AUDIO_SECONDS, 1, 20)
      ?? DEFAULT_EMOTION_MAX_AUDIO_SECONDS,
    omitNeutral: readBoolean(source.omitNeutral)
      ?? readBooleanFlag(env.DASHSCOPE_EMOTION_OMIT_NEUTRAL)
      ?? true,
  };
}
