export const PROTOCOL_VERSION = 0x01;
export const HEADER_SIZE_WORDS = 0x01;
export const EVENT_FLAG = 0x04;
export const SEQUENCE_FLAG_MASK = 0x03;

export const MESSAGE_TYPES = Object.freeze({
  FullClientRequest: 0x01,
  AudioOnlyRequest: 0x02,
  FullServerResponse: 0x09,
  AudioOnlyResponse: 0x0b,
  ErrorInformation: 0x0f,
});

export const SERIALIZATION = Object.freeze({
  raw: 0x00,
  json: 0x01,
});

export const COMPRESSION = Object.freeze({
  none: 0x00,
});

export const CLIENT_EVENTS = Object.freeze({
  StartConnection: 1,
  FinishConnection: 2,
  StartSession: 100,
  FinishSession: 102,
  TaskRequest: 200,
  UpdateConfig: 201,
  SayHello: 300,
  EndASR: 400,
  ChatTTSText: 500,
  ChatTextQuery: 501,
  ChatRAGText: 502,
  ConversationCreate: 510,
  ConversationUpdate: 511,
  ConversationRetrieve: 512,
  ConversationTruncate: 513,
  ConversationDelete: 514,
  ClientInterrupt: 515,
});

export const SERVER_EVENTS = Object.freeze({
  ConnectionStarted: 50,
  ConnectionFailed: 51,
  ConnectionFinished: 52,
  SessionStarted: 150,
  SessionFinished: 152,
  SessionFailed: 153,
  UsageResponse: 154,
  ConfigUpdated: 251,
  TTSSentenceStart: 350,
  TTSSentenceEnd: 351,
  TTSResponse: 352,
  TTSEnded: 359,
  ASRInfo: 450,
  ASRResponse: 451,
  ASREnded: 459,
  ChatResponse: 550,
  ChatTextQueryConfirmed: 553,
  ChatEnded: 559,
  ConversationCreated: 567,
  ConversationUpdated: 568,
  ConversationRetrieved: 569,
  ConversationTruncated: 570,
  ConversationDeleted: 571,
  DialogCommonError: 599,
});

const CONNECTION_EVENTS = new Set([
  CLIENT_EVENTS.StartConnection,
  CLIENT_EVENTS.FinishConnection,
  SERVER_EVENTS.ConnectionStarted,
  SERVER_EVENTS.ConnectionFailed,
  SERVER_EVENTS.ConnectionFinished,
]);

const EVENT_NAME_BY_ID = new Map([
  ...Object.entries(CLIENT_EVENTS).map(([name, id]) => [id, name]),
  ...Object.entries(SERVER_EVENTS).map(([name, id]) => [id, name]),
]);

export function eventName(eventId) {
  return EVENT_NAME_BY_ID.get(eventId) ?? `event.${eventId}`;
}

export function encodeJsonEvent({ eventId, sessionId, connectId, payload = {} }) {
  return encodeFrame({
    messageType: MESSAGE_TYPES.FullClientRequest,
    eventId,
    sessionId,
    connectId,
    payload,
    serialization: 'json',
  });
}

export function encodeAudioEvent({ eventId = CLIENT_EVENTS.TaskRequest, sessionId, audio }) {
  return encodeFrame({
    messageType: MESSAGE_TYPES.AudioOnlyRequest,
    eventId,
    sessionId,
    payload: audio,
    serialization: 'raw',
  });
}

export function encodeFrame({
  messageType,
  eventId,
  sessionId,
  connectId,
  payload,
  serialization = 'json',
  compression = 'none',
  flags = EVENT_FLAG,
  code,
}) {
  const serializationCode = SERIALIZATION[serialization];
  const compressionCode = COMPRESSION[compression];
  if (serializationCode === undefined) {
    throw new Error(`Unsupported serialization: ${serialization}`);
  }
  if (compressionCode === undefined) {
    throw new Error(`Unsupported compression: ${compression}`);
  }

  const payloadBuffer = payloadToBuffer(payload, serialization);
  const header = Buffer.from([
    (PROTOCOL_VERSION << 4) | HEADER_SIZE_WORDS,
    (messageType << 4) | flags,
    (serializationCode << 4) | compressionCode,
    0x00,
  ]);

  const optionalParts = [];
  if (messageType === MESSAGE_TYPES.ErrorInformation && Number.isInteger(code)) {
    optionalParts.push(writeUInt32(code));
  }
  if (eventId !== undefined) {
    optionalParts.push(writeUInt32(eventId));
  }
  if (connectId && CONNECTION_EVENTS.has(eventId)) {
    optionalParts.push(writeSizedString(connectId));
  }
  if (sessionId && !CONNECTION_EVENTS.has(eventId)) {
    optionalParts.push(writeSizedString(sessionId));
  }
  optionalParts.push(writeUInt32(payloadBuffer.length));

  return Buffer.concat([header, ...optionalParts, payloadBuffer]);
}

export function decodeFrame(data) {
  const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
  if (buffer.length < 8) {
    throw new Error('Doubao realtime frame is too short');
  }

  const version = buffer[0] >> 4;
  const headerSizeWords = buffer[0] & 0x0f;
  if (version !== PROTOCOL_VERSION || headerSizeWords < HEADER_SIZE_WORDS) {
    throw new Error(`Unsupported Doubao realtime protocol header: version=${version} headerSize=${headerSizeWords}`);
  }

  const messageType = buffer[1] >> 4;
  const flags = buffer[1] & 0x0f;
  const serializationCode = buffer[2] >> 4;
  const compressionCode = buffer[2] & 0x0f;
  const serialization = serializationName(serializationCode);
  const compression = compressionName(compressionCode);
  if (compression !== 'none') {
    throw new Error(`Unsupported Doubao realtime compression: ${compression}`);
  }

  let offset = headerSizeWords * 4;
  let code;
  if (messageType === MESSAGE_TYPES.ErrorInformation && offset + 4 <= buffer.length) {
    code = buffer.readUInt32BE(offset);
    offset += 4;
  }

  let sequence;
  const sequenceFlag = flags & SEQUENCE_FLAG_MASK;
  if (sequenceFlag !== 0 && offset + 4 <= buffer.length) {
    sequence = buffer.readInt32BE(offset);
    offset += 4;
  }

  let eventId;
  if ((flags & EVENT_FLAG) === EVENT_FLAG && offset + 4 <= buffer.length) {
    eventId = buffer.readUInt32BE(offset);
    offset += 4;
  }

  let connectId;
  let sessionId;
  if (eventId !== undefined && CONNECTION_EVENTS.has(eventId)) {
    const parsed = tryReadSizedIdBeforePayload(buffer, offset);
    if (parsed) {
      connectId = parsed.id;
      offset = parsed.nextOffset;
    }
  } else if (eventId !== undefined) {
    const parsed = tryReadSizedIdBeforePayload(buffer, offset);
    if (parsed) {
      sessionId = parsed.id;
      offset = parsed.nextOffset;
    }
  }

  if (offset + 4 > buffer.length) {
    throw new Error('Doubao realtime frame is missing payload size');
  }
  const payloadSize = buffer.readUInt32BE(offset);
  offset += 4;
  if (offset + payloadSize > buffer.length) {
    throw new Error('Doubao realtime frame payload size exceeds frame length');
  }
  const payloadBuffer = buffer.subarray(offset, offset + payloadSize);
  const payload = serialization === 'json' && payloadBuffer.length > 0
    ? JSON.parse(payloadBuffer.toString('utf8'))
    : undefined;

  return {
    messageType,
    flags,
    eventId,
    sequence,
    sessionId,
    connectId,
    code,
    payload,
    payloadBuffer,
    serialization,
    compression,
  };
}

function payloadToBuffer(payload, serialization) {
  if (Buffer.isBuffer(payload)) {
    return payload;
  }
  if (payload instanceof Uint8Array) {
    return Buffer.from(payload);
  }
  if (serialization === 'raw') {
    return payload ? Buffer.from(payload) : Buffer.alloc(0);
  }
  return Buffer.from(JSON.stringify(payload ?? {}), 'utf8');
}

function writeUInt32(value) {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32BE(value >>> 0, 0);
  return buffer;
}

function writeSizedString(value) {
  const encoded = Buffer.from(value, 'utf8');
  return Buffer.concat([writeUInt32(encoded.length), encoded]);
}

function tryReadSizedIdBeforePayload(buffer, offset) {
  if (offset + 8 > buffer.length) {
    return undefined;
  }
  const idSize = buffer.readUInt32BE(offset);
  const idStart = offset + 4;
  const idEnd = idStart + idSize;
  if (idSize <= 0 || idEnd + 4 > buffer.length) {
    return undefined;
  }
  const payloadSize = buffer.readUInt32BE(idEnd);
  if (idEnd + 4 + payloadSize !== buffer.length) {
    return undefined;
  }
  return {
    id: buffer.subarray(idStart, idEnd).toString('utf8'),
    nextOffset: idEnd,
  };
}

function serializationName(code) {
  for (const [name, value] of Object.entries(SERIALIZATION)) {
    if (value === code) {
      return name;
    }
  }
  throw new Error(`Unsupported Doubao realtime serialization: ${code}`);
}

function compressionName(code) {
  for (const [name, value] of Object.entries(COMPRESSION)) {
    if (value === code) {
      return name;
    }
  }
  return `unknown:${code}`;
}
