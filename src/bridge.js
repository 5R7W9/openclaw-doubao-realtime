import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';

import {
  DOUBAO_FRAME_BYTES,
  DOUBAO_INPUT_SAMPLE_RATE,
  DoubaoPcmChunker,
  OPENCLAW_RELAY_SAMPLE_RATE,
  resamplePcm16Le,
} from './audio.js';
import { createDashScopeEmotionTagger } from './emotion.js';
import {
  CLIENT_EVENTS,
  MESSAGE_TYPES,
  SERVER_EVENTS,
  decodeFrame,
  encodeAudioEvent,
  encodeJsonEvent,
  eventName,
} from './protocol.js';
import { compactObject } from './values.js';

const AGENT_CONSULT_TOOL_NAME = 'openclaw_agent_consult';
const AGENT_CONSULT_CONTEXT = '来自 OpenClaw Talk 实时语音。';
const CONNECT_TIMEOUT_MS = 10000;
const MAX_PENDING_AUDIO_CHUNKS = 320;
const SPEAKABLE_RESULT_KEYS = ['text', 'result', 'output', 'message', 'answer', 'content', 'error'];

export class DoubaoRealtimeVoiceBridge {
  constructor(config) {
    this.config = config;
    this.doubaoConfig = config.doubaoConfig;
    this.supportsToolResultContinuation = true;
    this.ws = null;
    this.connected = false;
    this.sessionStarted = false;
    this.intentionallyClosed = false;
    this.connectId = randomUUID();
    this.sessionId = randomUUID();
    this.pendingAudio = [];
    this.chunker = new DoubaoPcmChunker(DOUBAO_FRAME_BYTES);
    this.suppressProviderAssistantOutput = false;
    this.speakingToolResult = false;
    this.syntheticConsultInFlight = false;
    this.latestMediaTimestamp = 0;
    this.chatTtsTextAllowed = true;
    this.chatTtsTextOpen = false;
    this.pendingChatTtsTextParts = [];
    this.turnIndex = 0;
    this.latencyMarks = new Set();
    this.emotionTagger = config.emotionTagger ?? createDashScopeEmotionTagger(this.doubaoConfig.emotionTagging, {
      logger: config.logger,
      onEvent: (event) => this.handleEmotionEvent(event),
    });
  }

  async connect() {
    if (!this.doubaoConfig.appId || !this.doubaoConfig.accessKey || !this.doubaoConfig.appKey) {
      throw new Error('Doubao Realtime voice requires VOLCENGINE_REALTIME_APP_ID, VOLCENGINE_REALTIME_ACCESS_KEY, and VOLCENGINE_REALTIME_APP_KEY');
    }

    this.intentionallyClosed = false;
    await new Promise((resolve, reject) => {
      let settled = false;
      const settleResolve = () => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const settleReject = (error) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        reject(error);
      };

      const timer = setTimeout(() => {
        this.closeSocketOnly('connect-timeout');
        settleReject(new Error('Doubao realtime connection timeout'));
      }, CONNECT_TIMEOUT_MS);

      const ws = new WebSocket(this.doubaoConfig.url, {
        headers: this.buildHeaders(),
      });
      this.ws = ws;

      ws.on('open', () => {
        this.connected = true;
        this.emitClientEvent(CLIENT_EVENTS.StartConnection);
        this.sendFrame(encodeJsonEvent({
          eventId: CLIENT_EVENTS.StartConnection,
          payload: {},
        }));
      });

      ws.on('message', (data) => {
        try {
          this.handleFrame(decodeFrame(data));
          if (this.sessionStarted) {
            settleResolve();
          }
        } catch (error) {
          const normalizedError = error instanceof Error ? error : new Error(String(error));
          this.config.onError?.(normalizedError);
          if (!settled) {
            settleReject(normalizedError);
          }
          this.closeSocketOnly('protocol-error');
        }
      });

      ws.on('error', (error) => {
        this.config.onError?.(error instanceof Error ? error : new Error(String(error)));
        if (!settled) {
          settleReject(error instanceof Error ? error : new Error(String(error)));
        }
      });

      ws.on('close', (code, reasonBuffer) => {
        this.connected = false;
        this.sessionStarted = false;
        const reason = reasonBuffer?.toString('utf8') || `code=${code}`;
        if (!this.intentionallyClosed && !settled) {
          settleReject(new Error(`Doubao realtime connection closed before ready: ${reason}`));
          return;
        }
        this.config.onClose?.(this.intentionallyClosed ? 'completed' : 'error');
      });
    });
  }

  sendAudio(audio) {
    if (!this.isConnected()) {
      if (this.pendingAudio.length < MAX_PENDING_AUDIO_CHUNKS) {
        this.pendingAudio.push(Buffer.from(audio));
      }
      return;
    }

    const sampleRate = this.config.audioFormat?.sampleRateHz ?? OPENCLAW_RELAY_SAMPLE_RATE;
    const doubaoPcm = resamplePcm16Le(audio, sampleRate, DOUBAO_INPUT_SAMPLE_RATE);
    this.offerEmotionAudio(doubaoPcm);
    for (const chunk of this.chunker.push(doubaoPcm)) {
      this.sendFrame(encodeAudioEvent({
        eventId: CLIENT_EVENTS.TaskRequest,
        sessionId: this.sessionId,
        audio: chunk,
      }));
    }
  }

  setMediaTimestamp(timestamp) {
    if (Number.isFinite(timestamp)) {
      this.latestMediaTimestamp = timestamp;
    }
  }

  sendUserMessage(text) {
    const speakable = normalizeText(text);
    if (!speakable) {
      return;
    }

    this.sendJsonEvent(CLIENT_EVENTS.ChatTextQuery, { content: speakable });
  }

  triggerGreeting(instructions) {
    this.sendUserMessage(instructions ?? this.config.instructions ?? '请自然地打个招呼。');
  }

  submitToolResult(callId, result, options = {}) {
    if (options.willContinue === true) {
      const workingText = shouldSpeakStreamingToolResult(result) || this.doubaoConfig.speakWorkingResponse === true
        ? readSpeakableToolResult(result, { maxChars: 120 })
        : undefined;
      if (workingText) {
        this.speakingToolResult = true;
        this.appendChatTtsText(workingText);
        this.emitClientEvent(CLIENT_EVENTS.ChatTTSText, `streamToolResult callId=${callId}`);
      }
      return;
    }

    if (options.suppressResponse === true) {
      if (shouldSpeakStreamingToolResult(result)) {
        const text = readSpeakableToolResult(result, { maxChars: 120 });
        if (text) {
          this.speakingToolResult = true;
          this.appendChatTtsText(text);
        }
      }
      if (shouldEndStreamingToolResult(result)) {
        this.finishChatTtsText();
      }
      return;
    }

    const text = readSpeakableToolResult(result);
    if (!text) {
      return;
    }

    this.syntheticConsultInFlight = false;
    this.suppressProviderAssistantOutput = false;
    this.speakingToolResult = true;
    this.finishChatTtsText();
    this.config.onClearAudio?.();
    this.sendJsonEvent(CLIENT_EVENTS.ChatTextQuery, {
      content: buildAgentResultSpeechPrompt(text),
    });
    this.emitClientEvent(CLIENT_EVENTS.ChatTextQuery, `toolResult callId=${callId}`);
  }

  acknowledgeMark() {}

  handleBargeIn() {
    this.config.onClearAudio?.();
    this.suppressProviderAssistantOutput = true;
    this.speakingToolResult = false;
    this.sendClientInterrupt();
  }

  close() {
    this.intentionallyClosed = true;
    if (this.isSocketOpen()) {
      if (this.sessionStarted) {
        this.sendJsonEvent(CLIENT_EVENTS.FinishSession, {});
      }
      this.sendFrame(encodeJsonEvent({
        eventId: CLIENT_EVENTS.FinishConnection,
        payload: {},
      }));
    }
    this.closeSocketOnly('bridge-closed');
    try {
      this.emotionTagger?.close?.();
    } catch {
      // Optional sidecars must not affect bridge shutdown.
    }
  }

  isConnected() {
    return this.connected && this.sessionStarted && this.isSocketOpen();
  }

  buildHeaders() {
    return {
      'X-Api-App-ID': this.doubaoConfig.appId,
      'X-Api-Access-Key': this.doubaoConfig.accessKey,
      'X-Api-Resource-Id': this.doubaoConfig.resourceId,
      'X-Api-App-Key': this.doubaoConfig.appKey,
      'X-Api-Connect-Id': this.connectId,
    };
  }

  handleFrame(frame) {
    this.emitServerEvent(frame);
    if (frame.messageType === MESSAGE_TYPES.ErrorInformation) {
      throw buildProtocolError(frame);
    }

    switch (frame.eventId) {
      case SERVER_EVENTS.ConnectionStarted:
        this.sendStartSession();
        return;
      case SERVER_EVENTS.ConnectionFailed:
      case SERVER_EVENTS.SessionFailed:
        throw buildProtocolError(frame);
      case SERVER_EVENTS.DialogCommonError:
        if (!this.sessionStarted) {
          throw buildProtocolError(frame);
        }
        this.config.onError?.(buildProtocolError(frame));
        return;
      case SERVER_EVENTS.SessionStarted:
        this.sessionStarted = true;
        this.flushPendingAudio();
        this.config.onReady?.();
        return;
      case SERVER_EVENTS.ASRInfo:
        this.turnIndex += 1;
        this.startEmotionTurn(this.turnIndex);
        this.chatTtsTextAllowed = false;
        this.pendingChatTtsTextParts = [];
        this.chatTtsTextOpen = false;
        this.handleBargeIn();
        return;
      case SERVER_EVENTS.ASRResponse:
        this.handleAsrResponse(frame.payload);
        return;
      case SERVER_EVENTS.ASREnded:
        this.markLatencyOnce('asr_ended');
        this.chatTtsTextAllowed = true;
        this.flushPendingChatTtsText();
        return;
      case SERVER_EVENTS.TTSResponse:
        this.handleTtsAudio(frame.payloadBuffer);
        return;
      case SERVER_EVENTS.ChatResponse:
        this.handleChatResponse(frame.payload);
        return;
      case SERVER_EVENTS.TTSEnded:
      case SERVER_EVENTS.ChatEnded:
        this.speakingToolResult = false;
        return;
      default:
    }
  }

  sendStartSession() {
    this.sendJsonEvent(CLIENT_EVENTS.StartSession, buildStartSessionPayload(this.doubaoConfig));
  }

  handleAsrResponse(payload) {
    const results = Array.isArray(payload?.results) ? payload.results : [];
    for (const result of results) {
      const text = normalizeText(result?.text);
      if (!text) {
        continue;
      }
      const isFinal = result.is_interim === false;
      this.markLatencyOnce('asr_first_text', {
        textChars: text.length,
      });
      this.config.onTranscript?.('user', text, isFinal);
      if (isFinal) {
        this.markLatencyOnce('asr_final', {
          textChars: text.length,
          mediaTimestamp: this.latestMediaTimestamp,
        });
        this.emitSyntheticConsult(text);
      }
    }
  }

  handleTtsAudio(audio) {
    if (!audio?.length) {
      return;
    }
    if (this.suppressProviderAssistantOutput && !this.speakingToolResult && !this.doubaoConfig.allowProviderDirectResponses) {
      return;
    }
    this.markLatencyOnce('first_tts_audio', {
      audioBytes: audio.length,
    });
    this.config.onAudio?.(audio);
    this.config.onMark?.(`doubao-audio-${Date.now()}`);
  }

  handleChatResponse(payload) {
    const content = normalizeText(payload?.content);
    if (!content) {
      return;
    }
    if (this.suppressProviderAssistantOutput && !this.doubaoConfig.allowProviderDirectResponses) {
      return;
    }
    this.config.onTranscript?.('assistant', content, false);
  }

  emitSyntheticConsult(question) {
    if (this.doubaoConfig.allowProviderDirectResponses || !this.hasAgentConsultTool() || !this.config.onToolCall) {
      return;
    }
    const callId = `doubao-consult-${randomUUID()}`;
    const emotionTag = this.emotionTagger?.consumeReadyTag?.(this.turnIndex);
    this.markLatencyOnce(emotionTag ? 'emotion_appended' : 'emotion_not_ready', {
      ...(emotionTag ? { emotionTag } : {}),
      textChars: question.length,
    });
    this.syntheticConsultInFlight = true;
    this.suppressProviderAssistantOutput = true;
    this.config.onClearAudio?.();
    this.config.onToolCall({
      itemId: callId,
      callId,
      name: AGENT_CONSULT_TOOL_NAME,
      args: {
        question,
        context: buildAgentConsultContext(emotionTag),
      },
    });
  }

  hasAgentConsultTool() {
    return (this.config.tools ?? []).some((tool) => {
      const name = tool?.name ?? tool?.function?.name;
      return name === AGENT_CONSULT_TOOL_NAME;
    });
  }

  sendChatTtsText(text) {
    this.appendChatTtsText(text);
    this.finishChatTtsText();
  }

  appendChatTtsText(text) {
    const speakable = normalizeText(text);
    if (!speakable) {
      return;
    }
    if (!this.chatTtsTextAllowed) {
      this.pendingChatTtsTextParts.push({ type: 'text', text: speakable });
      return;
    }
    this.markLatencyOnce('first_chat_tts_text', {
      textChars: speakable.length,
    });
    this.sendJsonEvent(CLIENT_EVENTS.ChatTTSText, {
      start: !this.chatTtsTextOpen,
      content: speakable,
      end: false,
    });
    this.chatTtsTextOpen = true;
  }

  finishChatTtsText() {
    if (!this.chatTtsTextAllowed) {
      this.pendingChatTtsTextParts.push({ type: 'end' });
      return;
    }
    if (!this.chatTtsTextOpen) {
      return;
    }
    this.sendJsonEvent(CLIENT_EVENTS.ChatTTSText, {
      start: false,
      content: '',
      end: true,
    });
    this.chatTtsTextOpen = false;
  }

  flushPendingChatTtsText() {
    const parts = this.pendingChatTtsTextParts.splice(0);
    for (const part of parts) {
      if (part.type === 'text') {
        this.appendChatTtsText(part.text);
      } else if (part.type === 'end') {
        this.finishChatTtsText();
      }
    }
  }

  sendClientInterrupt() {
    if (!this.doubaoConfig.sendClientInterruptEvents || !this.isSocketOpen()) {
      return;
    }
    this.config.onClearAudio?.();
    this.sendJsonEvent(CLIENT_EVENTS.ClientInterrupt, {});
  }

  sendJsonEvent(eventId, payload) {
    this.emitClientEvent(eventId);
    this.sendFrame(encodeJsonEvent({
      eventId,
      sessionId: this.sessionId,
      payload,
    }));
  }

  sendFrame(frame) {
    if (this.isSocketOpen()) {
      this.ws.send(frame);
    }
  }

  offerEmotionAudio(audio) {
    try {
      const pending = this.emotionTagger?.offerAudio?.(audio);
      if (pending && typeof pending.catch === 'function') {
        pending.catch(() => undefined);
      }
    } catch {
      // Optional emotion tagging must never disturb realtime audio.
    }
  }

  startEmotionTurn(turnIndex) {
    try {
      const pending = this.emotionTagger?.startTurn?.(turnIndex);
      if (pending && typeof pending.catch === 'function') {
        pending.catch(() => undefined);
      }
    } catch {
      // Optional emotion tagging must never disturb realtime audio.
    }
  }

  handleEmotionEvent(event = {}) {
    const mark = normalizeText(event.type);
    if (!mark) {
      return;
    }
    this.markLatencyForTurn(event.turnId ?? this.turnIndex, mark, {
      source: 'emotion',
      audioMs: event.audioMs,
      emotionTag: event.emotionTag,
      reason: event.reason,
      status: event.status,
    });
  }

  flushPendingAudio() {
    for (const chunk of this.pendingAudio.splice(0)) {
      this.sendAudio(chunk);
    }
  }

  emitClientEvent(eventId, detail) {
    this.config.onEvent?.({
      direction: 'client',
      type: eventName(eventId),
      ...(detail ? { detail } : {}),
    });
  }

  markLatencyOnce(mark, detail = {}) {
    return this.markLatencyForTurn(this.turnIndex, mark, detail);
  }

  markLatencyForTurn(turnIndex, mark, detail = {}) {
    const key = `${turnIndex}:${mark}`;
    if (this.latencyMarks.has(key)) {
      return;
    }
    this.latencyMarks.add(key);
    const entry = compactObject({
      component: 'doubao_bridge',
      source: 'provider',
      turnIndex,
      mark,
      ...detail,
    });
    try {
      this.config.onLatencyMark?.(entry);
    } catch {
      // Telemetry must never disturb the call path.
    }
    try {
      this.config.onEvent?.({
        direction: 'internal',
        type: 'latency',
        detail: mark,
        ...entry,
      });
    } catch {
      // Telemetry must never disturb the call path.
    }
  }

  emitServerEvent(frame) {
    if (frame.eventId === undefined) {
      return;
    }
    this.config.onEvent?.({
      direction: 'server',
      type: eventName(frame.eventId),
      detail: describePayload(frame.payload),
    });
  }

  isSocketOpen() {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  closeSocketOnly(reason) {
    this.connected = false;
    this.sessionStarted = false;
    if (this.ws && this.ws.readyState !== WebSocket.CLOSED) {
      this.ws.close(1000, reason);
    }
    this.ws = null;
  }
}

export function buildStartSessionPayload(config) {
  const dialogExtra = compactObject({
    strict_audit: config.strictAudit,
    input_mod: config.inputMode,
    model: config.model,
  });
  const asrExtra = compactObject({
    enable_custom_vad: Number.isInteger(config.asrEndSmoothWindowMs) ? true : undefined,
    end_smooth_window_ms: Number.isInteger(config.asrEndSmoothWindowMs) ? config.asrEndSmoothWindowMs : undefined,
  });
  const audioConfig = compactObject({
    channel: 1,
    format: 'pcm_s16le',
    sample_rate: 24000,
    speech_rate: config.speechRate,
    loudness_rate: config.loudnessRate,
  });
  const ttsExtra = compactObject({
    'tts_2.0_model': config.tts2Model,
  });

  return {
    asr: {
      audio_info: {
        format: 'pcm',
        sample_rate: DOUBAO_INPUT_SAMPLE_RATE,
        channel: 1,
      },
      extra: asrExtra,
    },
    dialog: compactObject({
      bot_name: config.botName,
      system_role: config.systemRole,
      speaking_style: config.speakingStyle,
      character_manifest: config.characterManifest,
      dialog_id: config.dialogId,
      extra: dialogExtra,
    }),
    tts: {
      speaker: config.speaker,
      audio_config: audioConfig,
      extra: ttsExtra,
    },
  };
}

function readSpeakableToolResult(result, options = {}) {
  if (typeof result === 'string') {
    return limitText(result, options.maxChars);
  }
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    return undefined;
  }
  for (const key of SPEAKABLE_RESULT_KEYS) {
    const text = normalizeText(result[key]);
    if (text) {
      return limitText(text, options.maxChars);
    }
  }
  return undefined;
}

function shouldSpeakStreamingToolResult(result) {
  return Boolean(
    result
      && typeof result === 'object'
      && !Array.isArray(result)
      && result.streamSpeech === true,
  );
}

function shouldEndStreamingToolResult(result) {
  return Boolean(
    result
      && typeof result === 'object'
      && !Array.isArray(result)
      && result.streamSpeechEnd === true,
  );
}

function buildAgentResultSpeechPrompt(text) {
  return [
    '请直接朗读下面“内容”里的话给用户听。',
    '不要解释，不要复述这些指令，不要提到工具、JSON、内部路由，也不要添加前缀或结尾。',
    '',
    `内容：${text}`,
  ].join('\n');
}

function buildAgentConsultContext(emotionTag) {
  const tag = normalizeText(emotionTag);
  return tag ? `${AGENT_CONSULT_CONTEXT}情绪:${tag}` : AGENT_CONSULT_CONTEXT;
}

function readErrorMessage(frame) {
  const payloadError = frame.payload?.error ?? frame.payload?.message;
  return normalizeText(payloadError) ?? `Doubao realtime error${frame.code ? ` code=${frame.code}` : ''}`;
}

function buildProtocolError(frame) {
  return new Error(readErrorMessage(frame));
}

function describePayload(payload) {
  if (!payload || typeof payload !== 'object') {
    return undefined;
  }
  const message = payload.error ?? payload.message ?? payload.status_code;
  return message === undefined ? undefined : String(message);
}

function normalizeText(value) {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed || undefined;
}

function limitText(text, maxChars = 1800) {
  const normalized = normalizeText(text);
  if (!normalized) {
    return undefined;
  }
  return normalized.length > maxChars
    ? `${normalized.slice(0, Math.max(0, maxChars - 16)).trimEnd()} [truncated]`
    : normalized;
}
