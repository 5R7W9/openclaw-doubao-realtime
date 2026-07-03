import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createDashScopeEmotionTagger,
  mapEmotionToTag,
  parseDashScopeEmotionResponse,
} from '../src/emotion.js';

test('maps DashScope emotion names to short call tags', () => {
  assert.equal(mapEmotionToTag('angry'), '怒');
  assert.equal(mapEmotionToTag('happy'), '喜');
  assert.equal(mapEmotionToTag('sad'), '低');
  assert.equal(mapEmotionToTag('neutral'), undefined);
  assert.equal(mapEmotionToTag('neutral', { omitNeutral: false }), '平');
});

test('parses emotion from DashScope native and compatible responses', () => {
  assert.equal(parseDashScopeEmotionResponse({
    output: {
      choices: [{
        message: {
          annotations: [{ type: 'audio_info', emotion: 'angry' }],
        },
      }],
    },
  }), 'angry');

  assert.equal(parseDashScopeEmotionResponse({
    choices: [{
      message: {
        annotations: [{ type: 'audio_info', emotion: 'happy' }],
      },
    }],
  }), 'happy');
});

test('recognizes a ready DashScope emotion tag from a background audio snapshot', async () => {
  const requests = [];
  const tagger = createDashScopeEmotionTagger({
    enabled: true,
    apiKey: 'dashscope-key',
    baseUrl: 'https://dashscope.example.test',
    model: 'qwen3-asr-flash',
    timeoutMs: 1000,
    triggerAudioMs: 40,
    maxAudioSeconds: 1,
    omitNeutral: true,
  }, {
    fetch: async (url, init) => {
      requests.push({
        url,
        headers: init.headers,
        body: JSON.parse(init.body),
      });
      return new Response(JSON.stringify({
        output: {
          choices: [{
            message: {
              annotations: [{ type: 'audio_info', emotion: 'angry', language: 'en' }],
              content: [{ text: 'I am angry.' }],
            },
          }],
        },
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });

  tagger.startTurn(7);
  await tagger.offerAudio(Buffer.alloc(1600));

  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://dashscope.example.test/api/v1/services/aigc/multimodal-generation/generation');
  assert.equal(requests[0].headers.Authorization, 'Bearer dashscope-key');
  assert.equal(requests[0].body.model, 'qwen3-asr-flash');
  assert.match(requests[0].body.input.messages[0].content[0].audio, /^data:audio\/wav;base64,/);
  assert.equal(tagger.consumeReadyTag(7), '怒');
  assert.equal(tagger.consumeReadyTag(7), undefined);
});

test('uses buffered pre-turn audio when ASR turn starts later', async () => {
  let calls = 0;
  const tagger = createDashScopeEmotionTagger({
    enabled: true,
    apiKey: 'dashscope-key',
    baseUrl: 'https://dashscope.example.test',
    model: 'qwen3-asr-flash',
    timeoutMs: 1000,
    triggerAudioMs: 40,
    maxAudioSeconds: 1,
  }, {
    fetch: async () => {
      calls += 1;
      return new Response(JSON.stringify({
        output: {
          choices: [{
            message: {
              annotations: [{ type: 'audio_info', emotion: 'angry' }],
            },
          }],
        },
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });

  assert.equal(tagger.offerAudio(Buffer.alloc(1600)), undefined);
  assert.equal(calls, 0);

  await tagger.startTurn(9);

  assert.equal(calls, 1);
  assert.equal(tagger.consumeReadyTag(9), '怒');
});

test('skips failed DashScope emotion requests without throwing into the call path', async () => {
  const tagger = createDashScopeEmotionTagger({
    enabled: true,
    apiKey: 'dashscope-key',
    baseUrl: 'https://dashscope.example.test',
    model: 'qwen3-asr-flash',
    timeoutMs: 1000,
    triggerAudioMs: 40,
    maxAudioSeconds: 1,
  }, {
    fetch: async () => new Response(JSON.stringify({
      code: 'InvalidApiKey',
      message: 'Invalid API-key provided.',
    }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    }),
  });

  tagger.startTurn(3);
  await tagger.offerAudio(Buffer.alloc(1600));

  assert.equal(tagger.consumeReadyTag(3), undefined);
});

test('allows a later turn to submit after the previous background request finishes', async () => {
  let calls = 0;
  const tagger = createDashScopeEmotionTagger({
    enabled: true,
    apiKey: 'dashscope-key',
    baseUrl: 'https://dashscope.example.test',
    model: 'qwen3-asr-flash',
    timeoutMs: 1000,
    triggerAudioMs: 40,
    maxAudioSeconds: 1,
  }, {
    fetch: async () => {
      calls += 1;
      return new Response(JSON.stringify({
        output: {
          choices: [{
            message: {
              annotations: [{ type: 'audio_info', emotion: calls === 1 ? 'happy' : 'sad' }],
            },
          }],
        },
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });

  tagger.startTurn(1);
  await tagger.offerAudio(Buffer.alloc(1600));
  await tagger.startTurn(2);

  assert.equal(calls, 2);
  assert.equal(tagger.consumeReadyTag(1), '喜');
  assert.equal(tagger.consumeReadyTag(2), '低');
});
