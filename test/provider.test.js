import test from 'node:test';
import assert from 'node:assert/strict';

import doubaoRealtimePlugin from '../index.js';
import {
  buildDoubaoRealtimeVoiceProvider,
  normalizeDoubaoRealtimeConfig,
} from '../src/provider.js';

test('plugin registers one realtime voice provider and no Telegram routes', () => {
  const registrations = [];
  const routes = [];
  const tools = [];
  doubaoRealtimePlugin.register({
    registerRealtimeVoiceProvider(provider) {
      registrations.push(provider);
    },
    registerHttpRoute(route) {
      routes.push(route);
    },
    registerTool(tool) {
      tools.push(tool);
    },
  });

  assert.equal(doubaoRealtimePlugin.id, 'doubao-realtime');
  assert.equal(registrations.length, 1);
  assert.equal(registrations[0].id, 'doubao-realtime');
  assert.deepEqual(registrations[0].capabilities.transports, ['gateway-relay']);
  assert.equal(registrations[0].capabilities.supportsBargeIn, true);
  assert.equal(registrations[0].capabilities.supportsToolCalls, true);
  assert.deepEqual(routes, []);
  assert.deepEqual(tools, []);
});

test('provider advertises known realtime models and public voices', () => {
  const provider = buildDoubaoRealtimeVoiceProvider();

  assert.ok(provider.models.includes(provider.defaultModel));
  assert.ok(provider.models.includes('2.2.0.0'));
  assert.ok(provider.voices.includes('zh_female_vv_jupiter_bigtts'));
  assert.ok(provider.voices.includes('zh_male_lanyinmianbao_uranus_bigtts'));
});

test('provider configuration requires app id, access key, and app key', () => {
  const provider = buildDoubaoRealtimeVoiceProvider();

  assert.equal(provider.isConfigured({ providerConfig: {}, env: {} }), false);
  assert.equal(provider.isConfigured({
    providerConfig: {
      appId: 'app',
      accessKey: 'token',
    },
    env: {},
  }), false);
  assert.equal(provider.isConfigured({
    providerConfig: {
      appId: 'app',
      accessKey: 'token',
      appKey: 'app-key',
    },
    env: {},
  }), true);
  assert.equal(provider.isConfigured({
    providerConfig: {},
    env: {
      VOLCENGINE_REALTIME_APP_ID: 'app-from-env',
      VOLCENGINE_REALTIME_ACCESS_KEY: 'token-from-env',
    },
  }), false);
  assert.equal(provider.isConfigured({
    providerConfig: {},
    env: {
      VOLCENGINE_REALTIME_APP_ID: 'app-from-env',
      VOLCENGINE_REALTIME_ACCESS_KEY: 'token-from-env',
      VOLCENGINE_REALTIME_APP_KEY: 'app-key-from-env',
    },
  }), true);
});

test('normalizes defaults without exposing missing secrets as configured', () => {
  const config = normalizeDoubaoRealtimeConfig({
    appId: 'app',
    accessKey: 'token',
  }, {});

  assert.equal(config.appId, 'app');
  assert.equal(config.accessKey, 'token');
  assert.equal(config.appKey, undefined);
  assert.equal(config.resourceId, 'volc.speech.dialog');
  assert.equal(config.model, '1.2.1.1');
  assert.equal(config.speaker, 'zh_female_vv_jupiter_bigtts');
  assert.equal(config.inputMode, 'keep_alive');
  assert.equal(config.asrEndSmoothWindowMs, 500);
  assert.equal(config.allowProviderDirectResponses, false);
});

test('normalizes ASR end smooth window from raw config or environment', () => {
  assert.equal(normalizeDoubaoRealtimeConfig({
    appId: 'app',
    accessKey: 'token',
    asrEndSmoothWindowMs: 650,
  }, {}).asrEndSmoothWindowMs, 650);

  assert.equal(normalizeDoubaoRealtimeConfig({
    appId: 'app',
    accessKey: 'token',
  }, {
    VOLCENGINE_REALTIME_ASR_END_SMOOTH_WINDOW_MS: '900',
  }).asrEndSmoothWindowMs, 900);

  assert.equal(normalizeDoubaoRealtimeConfig({
    appId: 'app',
    accessKey: 'token',
    asrEndSmoothWindowMs: 499,
  }, {}).asrEndSmoothWindowMs, 500);
});

test('normalizes Gateway relay voice override as Doubao speaker', () => {
  const config = normalizeDoubaoRealtimeConfig({
    appId: 'app',
    accessKey: 'token',
    voice: 'S_profile_voice',
  }, {});

  assert.equal(config.speaker, 'S_profile_voice');
});

test('Gateway relay voice override wins over provider speaker default', () => {
  const config = normalizeDoubaoRealtimeConfig({
    appId: 'app',
    accessKey: 'token',
    speaker: 'S_default_voice',
    voice: 'S_profile_voice',
  }, {});

  assert.equal(config.speaker, 'S_profile_voice');
});

test('infers expressive O2 clone TTS model for realtime cloned speakers', () => {
  const expressive = normalizeDoubaoRealtimeConfig({
    appId: 'app',
    accessKey: 'token',
    model: '1.2.1.1',
    voice: 'S_profile_voice',
  }, {});
  const sc = normalizeDoubaoRealtimeConfig({
    appId: 'app',
    accessKey: 'token',
    model: '2.2.0.0',
    voice: 'S_profile_voice',
  }, {});
  const publicVoice = normalizeDoubaoRealtimeConfig({
    appId: 'app',
    accessKey: 'token',
    model: '1.2.1.1',
    voice: 'zh_male_lanyinmianbao_uranus_bigtts',
  }, {});

  assert.equal(expressive.tts2Model, 'expressive');
  assert.equal(sc.tts2Model, undefined);
  assert.equal(publicVoice.tts2Model, undefined);
});

test('normalizes optional DashScope emotion tagging config', () => {
  const config = normalizeDoubaoRealtimeConfig({
    appId: 'app',
    accessKey: 'token',
    emotionTagging: {
      enabled: true,
      timeoutMs: 900,
      triggerAudioMs: 800,
      maxAudioSeconds: 3,
    },
  }, {
    DASHSCOPE_API_KEY: 'dashscope-key',
    DASHSCOPE_API_BASE_URL: 'https://dashscope.example.test',
  });

  assert.deepEqual(config.emotionTagging, {
    enabled: true,
    provider: 'dashscope-qwen-asr-flash',
    apiKey: 'dashscope-key',
    baseUrl: 'https://dashscope.example.test',
    model: 'qwen3-asr-flash',
    timeoutMs: 900,
    triggerAudioMs: 800,
    maxAudioSeconds: 3,
    omitNeutral: true,
  });
});
