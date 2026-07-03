export const DOUBAO_INPUT_SAMPLE_RATE = 16000;
export const OPENCLAW_RELAY_SAMPLE_RATE = 24000;
export const PCM16_BYTES_PER_SAMPLE = 2;
export const DOUBAO_FRAME_MS = 20;
export const DOUBAO_FRAME_BYTES = DOUBAO_INPUT_SAMPLE_RATE * PCM16_BYTES_PER_SAMPLE * DOUBAO_FRAME_MS / 1000;

export function resamplePcm16Le(input, inputSampleRate, outputSampleRate) {
  const source = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (inputSampleRate === outputSampleRate) {
    return Buffer.from(source);
  }
  const inputSamples = Math.floor(source.length / PCM16_BYTES_PER_SAMPLE);
  if (inputSamples === 0) {
    return Buffer.alloc(0);
  }
  const outputSamples = Math.round(inputSamples * outputSampleRate / inputSampleRate);
  const output = Buffer.alloc(outputSamples * PCM16_BYTES_PER_SAMPLE);
  const ratio = inputSampleRate / outputSampleRate;

  for (let outputIndex = 0; outputIndex < outputSamples; outputIndex += 1) {
    const sourcePosition = outputIndex * ratio;
    const leftIndex = Math.floor(sourcePosition);
    const rightIndex = Math.min(inputSamples - 1, leftIndex + 1);
    const fraction = sourcePosition - leftIndex;
    const left = source.readInt16LE(leftIndex * PCM16_BYTES_PER_SAMPLE);
    const right = source.readInt16LE(rightIndex * PCM16_BYTES_PER_SAMPLE);
    output.writeInt16LE(clampInt16(Math.round(left + (right - left) * fraction)), outputIndex * PCM16_BYTES_PER_SAMPLE);
  }

  return output;
}

export function chunkPcm(buffer, chunkBytes = DOUBAO_FRAME_BYTES) {
  const chunks = [];
  for (let offset = 0; offset + chunkBytes <= buffer.length; offset += chunkBytes) {
    chunks.push(buffer.subarray(offset, offset + chunkBytes));
  }
  return chunks;
}

export class DoubaoPcmChunker {
  constructor(chunkBytes = DOUBAO_FRAME_BYTES) {
    this.chunkBytes = chunkBytes;
    this.pending = Buffer.alloc(0);
  }

  get pendingBytes() {
    return this.pending.length;
  }

  push(data) {
    const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const combined = this.pending.length > 0 ? Buffer.concat([this.pending, buffer]) : buffer;
    const chunks = chunkPcm(combined, this.chunkBytes);
    const consumed = chunks.length * this.chunkBytes;
    this.pending = consumed < combined.length ? combined.subarray(consumed) : Buffer.alloc(0);
    return chunks;
  }

  flush() {
    const remaining = this.pending;
    this.pending = Buffer.alloc(0);
    return remaining;
  }

  reset() {
    this.pending = Buffer.alloc(0);
  }
}

function clampInt16(value) {
  return Math.max(-32768, Math.min(32767, value));
}
