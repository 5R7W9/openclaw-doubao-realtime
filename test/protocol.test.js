import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CLIENT_EVENTS,
  MESSAGE_TYPES,
  SERVER_EVENTS,
  decodeFrame,
  encodeAudioEvent,
  encodeFrame,
  encodeJsonEvent,
} from '../src/protocol.js';

test('encodes StartConnection exactly like the Doubao documentation example', () => {
  const frame = encodeJsonEvent({
    eventId: CLIENT_EVENTS.StartConnection,
    payload: {},
  });

  assert.deepEqual([...frame], [17, 20, 16, 0, 0, 0, 0, 1, 0, 0, 0, 2, 123, 125]);
});

test('encodes session JSON events with event id, session id, and payload size', () => {
  const sessionId = '75a6126e-427f-49a1-a2c1-621143cb9db3';
  const payload = { dialog: { bot_name: 'doubao', extra: { model: '1.2.1.1' } } };
  const frame = encodeJsonEvent({
    eventId: CLIENT_EVENTS.StartSession,
    sessionId,
    payload,
  });

  assert.equal(frame[0], 0x11);
  assert.equal(frame[1], 0x14);
  assert.equal(frame[2], 0x10);
  assert.equal(frame.readUInt32BE(4), CLIENT_EVENTS.StartSession);
  assert.equal(frame.readUInt32BE(8), sessionId.length);
  assert.equal(frame.subarray(12, 12 + sessionId.length).toString('utf8'), sessionId);

  const payloadSizeOffset = 12 + sessionId.length;
  const payloadSize = frame.readUInt32BE(payloadSizeOffset);
  const decodedPayload = JSON.parse(frame.subarray(payloadSizeOffset + 4).toString('utf8'));
  assert.equal(payloadSize, Buffer.byteLength(JSON.stringify(payload)));
  assert.deepEqual(decodedPayload, payload);
});

test('encodes TaskRequest audio as raw audio event payload', () => {
  const sessionId = '3c791a7d-227a-4446-993b-24f9e302cc98';
  const audio = Buffer.from([1, 2, 3, 4]);
  const frame = encodeAudioEvent({
    eventId: CLIENT_EVENTS.TaskRequest,
    sessionId,
    audio,
  });

  assert.equal(frame[0], 0x11);
  assert.equal(frame[1], 0x24);
  assert.equal(frame[2], 0x00);
  assert.equal(frame.readUInt32BE(4), CLIENT_EVENTS.TaskRequest);
  assert.equal(frame.subarray(-4).equals(audio), true);
});

test('decodes server JSON frames', () => {
  const frame = encodeFrame({
    messageType: MESSAGE_TYPES.FullServerResponse,
    eventId: SERVER_EVENTS.ASRResponse,
    sessionId: 'session-1',
    payload: { results: [{ text: '你好', is_interim: false }] },
    serialization: 'json',
  });

  assert.deepEqual(decodeFrame(frame), {
    messageType: MESSAGE_TYPES.FullServerResponse,
    flags: 0x04,
    eventId: SERVER_EVENTS.ASRResponse,
    sequence: undefined,
    sessionId: 'session-1',
    connectId: undefined,
    code: undefined,
    payload: { results: [{ text: '你好', is_interim: false }] },
    payloadBuffer: Buffer.from(JSON.stringify({ results: [{ text: '你好', is_interim: false }] })),
    serialization: 'json',
    compression: 'none',
  });
});

test('decodes frames that include sequence before event id', () => {
  const sessionId = 'session-1';
  const payload = Buffer.from(JSON.stringify({ ok: true }), 'utf8');
  const session = Buffer.from(sessionId, 'utf8');
  const frame = Buffer.concat([
    Buffer.from([0x11, 0x95, 0x10, 0x00]),
    uint32(7),
    uint32(SERVER_EVENTS.ConfigUpdated),
    uint32(session.length),
    session,
    uint32(payload.length),
    payload,
  ]);

  const decoded = decodeFrame(frame);
  assert.equal(decoded.flags, 0x05);
  assert.equal(decoded.sequence, 7);
  assert.equal(decoded.eventId, SERVER_EVENTS.ConfigUpdated);
  assert.equal(decoded.sessionId, sessionId);
  assert.deepEqual(decoded.payload, { ok: true });
});

test('decodes error frames with code even when flags are zero', () => {
  const payload = Buffer.from(JSON.stringify({ error: 'sami error' }), 'utf8');
  const frame = Buffer.concat([
    Buffer.from([0x11, 0xf0, 0x10, 0x00]),
    uint32(55000001),
    uint32(payload.length),
    payload,
  ]);

  const decoded = decodeFrame(frame);
  assert.equal(decoded.messageType, MESSAGE_TYPES.ErrorInformation);
  assert.equal(decoded.flags, 0);
  assert.equal(decoded.code, 55000001);
  assert.deepEqual(decoded.payload, { error: 'sami error' });
});

test('decodes server audio frames without JSON parsing', () => {
  const audio = Buffer.from([79, 103, 103, 83]);
  const frame = encodeFrame({
    messageType: MESSAGE_TYPES.AudioOnlyResponse,
    eventId: SERVER_EVENTS.TTSResponse,
    sessionId: 'session-1',
    payload: audio,
    serialization: 'raw',
  });

  const decoded = decodeFrame(frame);
  assert.equal(decoded.eventId, SERVER_EVENTS.TTSResponse);
  assert.equal(decoded.payload, undefined);
  assert.equal(decoded.payloadBuffer.equals(audio), true);
});

function uint32(value) {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32BE(value >>> 0, 0);
  return buffer;
}
