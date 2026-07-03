import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SERVER_EVENTS,
  CLIENT_EVENTS,
} from '../src/protocol.js';
import {
  DoubaoRealtimeVoiceBridge,
  buildStartSessionPayload,
} from '../src/bridge.js';

test('builds StartSession payload with Doubao-required audio formats and non-null extras', () => {
  const payload = buildStartSessionPayload({
    model: '1.2.1.1',
    speaker: 'zh_female_vv_jupiter_bigtts',
    botName: '豆包',
  });

  assert.deepEqual(payload.asr.audio_info, {
    format: 'pcm',
    sample_rate: 16000,
    channel: 1,
  });
  assert.deepEqual(payload.asr.extra, {});
  assert.equal(payload.dialog.bot_name, '豆包');
  assert.equal(payload.dialog.extra.model, '1.2.1.1');
  assert.equal(payload.tts.speaker, 'zh_female_vv_jupiter_bigtts');
  assert.deepEqual(payload.tts.audio_config, {
    channel: 1,
    format: 'pcm_s16le',
    sample_rate: 24000,
  });
  assert.deepEqual(payload.tts.extra, {});
});

test('passes O2 clone expressive model through Doubao TTS extras', () => {
  const payload = buildStartSessionPayload({
    model: '1.2.1.1',
    speaker: 'S_example_clone',
    tts2Model: 'expressive',
  });

  assert.equal(payload.tts.extra['tts_2.0_model'], 'expressive');
});

test('passes configured ASR end smooth window through Doubao ASR extras', () => {
  const payload = buildStartSessionPayload({
    model: '1.2.1.1',
    speaker: 'zh_female_vv_jupiter_bigtts',
    asrEndSmoothWindowMs: 800,
  });

  assert.deepEqual(payload.asr.extra, {
    enable_custom_vad: true,
    end_smooth_window_ms: 800,
  });
});

test('synthesizes OpenClaw consult tool call from final Doubao ASR transcript', () => {
  const transcripts = [];
  const toolCalls = [];
  const clears = [];
  const bridge = new DoubaoRealtimeVoiceBridge({
    doubaoConfig: {
      allowProviderDirectResponses: false,
    },
    tools: [{ name: 'openclaw_agent_consult' }],
    onTranscript: (...args) => transcripts.push(args),
    onToolCall: (call) => toolCalls.push(call),
    onClearAudio: () => clears.push(true),
  });

  bridge.handleAsrResponse({
    results: [{ text: '帮我查一下今天日程', is_interim: false }],
  });

  assert.deepEqual(transcripts, [['user', '帮我查一下今天日程', true]]);
  assert.equal(toolCalls.length, 1);
  assert.equal(toolCalls[0].name, 'openclaw_agent_consult');
  assert.equal(toolCalls[0].args.question, '帮我查一下今天日程');
  assert.equal(toolCalls[0].args.context, '来自 OpenClaw Talk 实时语音。');
  assert.equal(clears.length, 1);
});

test('appends ready call emotion tag to synthetic consult context', () => {
  const toolCalls = [];
  const latencyMarks = [];
  const bridge = new DoubaoRealtimeVoiceBridge({
    doubaoConfig: {
      allowProviderDirectResponses: false,
    },
    tools: [{ name: 'openclaw_agent_consult' }],
    emotionTagger: {
      startTurn: () => {},
      offerAudio: () => undefined,
      consumeReadyTag: () => '怒',
    },
    onTranscript: () => {},
    onToolCall: (call) => toolCalls.push(call),
    onClearAudio: () => {},
    onLatencyMark: (entry) => latencyMarks.push(entry),
  });

  bridge.handleAsrResponse({
    results: [{ text: '你听我说', is_interim: false }],
  });

  assert.equal(toolCalls.length, 1);
  assert.equal(toolCalls[0].args.context, '来自 OpenClaw Talk 实时语音。情绪:怒');
  assert.equal(latencyMarks.at(-1).mark, 'emotion_appended');
  assert.equal(latencyMarks.at(-1).emotionTag, '怒');
});

test('records when a synthetic consult has no ready emotion tag', () => {
  const latencyMarks = [];
  const bridge = new DoubaoRealtimeVoiceBridge({
    doubaoConfig: {
      allowProviderDirectResponses: false,
    },
    tools: [{ name: 'openclaw_agent_consult' }],
    emotionTagger: {
      consumeReadyTag: () => undefined,
    },
    onTranscript: () => {},
    onToolCall: () => {},
    onClearAudio: () => {},
    onLatencyMark: (entry) => latencyMarks.push(entry),
  });

  bridge.handleAsrResponse({
    results: [{ text: '继续测试', is_interim: false }],
  });

  assert.equal(latencyMarks.at(-1).mark, 'emotion_not_ready');
  assert.equal(latencyMarks.at(-1).textChars, 4);
});

test('tees resampled user audio to the emotion tagger without waiting for it', () => {
  const offered = [];
  const bridge = new DoubaoRealtimeVoiceBridge({
    doubaoConfig: {},
    audioFormat: {
      sampleRateHz: 24000,
    },
    emotionTagger: {
      startTurn: () => {},
      offerAudio: (audio) => {
        offered.push(Buffer.from(audio));
        return new Promise(() => {});
      },
      consumeReadyTag: () => undefined,
    },
  });
  bridge.connected = true;
  bridge.sessionStarted = true;
  bridge.isSocketOpen = () => true;
  bridge.sendFrame = () => {};

  bridge.sendAudio(Buffer.alloc(480));

  assert.equal(offered.length, 1);
  assert.equal(offered[0].length, 320);
});

test('sends only documented Doubao RealtimeAPI authentication headers', () => {
  const bridge = new DoubaoRealtimeVoiceBridge({
    doubaoConfig: {
      appId: 'app',
      accessKey: 'test-access-key',
      appKey: 'app-key',
      resourceId: 'resource',
    },
  });

  const headers = bridge.buildHeaders();
  assert.equal(headers['X-Api-App-ID'], 'app');
  assert.equal(headers['X-Api-Access-Key'], 'test-access-key');
  assert.equal(headers['X-Api-Key'], undefined);
  assert.equal(headers['X-Api-App-Key'], 'app-key');
  assert.equal(headers['X-Api-Resource-Id'], 'resource');
});

test('connect rejects before opening a socket when Doubao app key is missing', async () => {
  const bridge = new DoubaoRealtimeVoiceBridge({
    doubaoConfig: {
      appId: 'app',
      accessKey: 'test-access-key',
      resourceId: 'resource',
      url: 'ws://127.0.0.1:9',
    },
  });

  await assert.rejects(
    () => bridge.connect(),
    /VOLCENGINE_REALTIME_APP_KEY/,
  );
});

test('throws terminal startup protocol errors so connect can reject before timeout', () => {
  const bridge = new DoubaoRealtimeVoiceBridge({
    doubaoConfig: {},
    onError: () => {
      throw new Error('onError should be called by the websocket message loop');
    },
  });

  assert.throws(
    () => bridge.handleFrame({
      eventId: SERVER_EVENTS.SessionFailed,
      payload: {
        message: 'InvalidSpeaker: speaker and model mismatch',
      },
    }),
    /InvalidSpeaker: speaker and model mismatch/,
  );
});

test('reports runtime dialog errors after ready without throwing', () => {
  const errors = [];
  const bridge = new DoubaoRealtimeVoiceBridge({
    doubaoConfig: {},
    onError: (error) => errors.push(error.message),
  });
  bridge.sessionStarted = true;

  bridge.handleFrame({
    eventId: SERVER_EVENTS.DialogCommonError,
    payload: {
      error: 'dialog turn failed',
    },
  });

  assert.deepEqual(errors, ['dialog turn failed']);
});

test('routes tool results through ChatTextQuery without sending ClientInterrupt by default', () => {
  const sentEvents = [];
  const bridge = new DoubaoRealtimeVoiceBridge({
    doubaoConfig: {},
    onClearAudio: () => {},
  });
  bridge.isSocketOpen = () => true;
  bridge.sendJsonEvent = (eventId, payload) => sentEvents.push([eventId, payload]);
  bridge.emitClientEvent = () => {};

  bridge.submitToolResult('call-1', { text: '来自 OpenClaw 的回复' });

  assert.deepEqual(sentEvents.map(([eventId]) => eventId), [501]);
  assert.match(sentEvents[0][1].content, /来自 OpenClaw 的回复/);
});

test('streams marked tool-result chunks as one ChatTTSText stream after ASREnded', () => {
  const sentEvents = [];
  const bridge = new DoubaoRealtimeVoiceBridge({
    doubaoConfig: {},
    onClearAudio: () => {},
  });
  bridge.isSocketOpen = () => true;
  bridge.sendJsonEvent = (eventId, payload) => sentEvents.push([eventId, payload]);
  bridge.emitClientEvent = () => {};

  bridge.handleFrame({ eventId: SERVER_EVENTS.ASRInfo });
  bridge.submitToolResult('call-1', { text: '先说上半句。', streamSpeech: true }, { willContinue: true });
  bridge.submitToolResult('call-1', {
    text: '再说下半句。',
    streamSpeech: true,
    streamSpeechEnd: true,
  }, { suppressResponse: true });

  assert.deepEqual(sentEvents, []);

  bridge.handleFrame({ eventId: SERVER_EVENTS.ASREnded });

  assert.deepEqual(sentEvents.map(([eventId]) => eventId), [
    CLIENT_EVENTS.ChatTTSText,
    CLIENT_EVENTS.ChatTTSText,
    CLIENT_EVENTS.ChatTTSText,
  ]);
  assert.deepEqual(sentEvents[0][1], {
    start: true,
    content: '先说上半句。',
    end: false,
  });
  assert.deepEqual(sentEvents[1][1], {
    start: false,
    content: '再说下半句。',
    end: false,
  });
  assert.deepEqual(sentEvents[2][1], {
    start: false,
    content: '',
    end: true,
  });
});

test('marks ASR, ChatTTSText, and TTS latency milestones inside the Doubao bridge', () => {
  const marks = [];
  const bridge = new DoubaoRealtimeVoiceBridge({
    doubaoConfig: {
      allowProviderDirectResponses: false,
    },
    tools: [{ name: 'openclaw_agent_consult' }],
    onLatencyMark: (entry) => marks.push(entry),
    onToolCall: () => {},
    onClearAudio: () => {},
    onTranscript: () => {},
    onAudio: () => {},
  });
  bridge.isSocketOpen = () => true;
  bridge.sendFrame = () => {};

  bridge.handleFrame({ eventId: SERVER_EVENTS.ASRInfo });
  bridge.handleFrame({
    eventId: SERVER_EVENTS.ASRResponse,
    payload: {
      results: [{ text: '你好', is_interim: false }],
    },
  });
  bridge.submitToolResult('call-1', { text: '收到。', streamSpeech: true }, { willContinue: true });
  bridge.handleFrame({ eventId: SERVER_EVENTS.ASREnded });
  bridge.handleFrame({ eventId: SERVER_EVENTS.TTSResponse, payloadBuffer: Buffer.from([1, 2, 3, 4]) });

  assert.deepEqual(marks.map((entry) => entry.mark), [
    'asr_first_text',
    'asr_final',
    'emotion_not_ready',
    'asr_ended',
    'first_chat_tts_text',
    'first_tts_audio',
  ]);
  assert.equal(marks[0].textChars, 2);
  assert.equal(marks.at(-1).audioBytes, 4);
});

test('does not speak unmarked interim tool results by default', () => {
  const sentEvents = [];
  const bridge = new DoubaoRealtimeVoiceBridge({
    doubaoConfig: {},
    onClearAudio: () => {},
  });
  bridge.isSocketOpen = () => true;
  bridge.sendJsonEvent = (eventId, payload) => sentEvents.push([eventId, payload]);
  bridge.emitClientEvent = () => {};

  bridge.submitToolResult('call-1', { status: 'working', message: 'Checking with OpenClaw.' }, { willContinue: true });

  assert.deepEqual(sentEvents, []);
});
