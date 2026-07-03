import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DoubaoPcmChunker,
  chunkPcm,
  resamplePcm16Le,
} from '../src/audio.js';

function rampPcm(samples) {
  const buffer = Buffer.alloc(samples * 2);
  for (let index = 0; index < samples; index += 1) {
    buffer.writeInt16LE(index % 32767, index * 2);
  }
  return buffer;
}

test('resamples 20ms PCM16 mono from 24 kHz to Doubao 16 kHz length', () => {
  const twentyMsAt24k = rampPcm(480);
  const resampled = resamplePcm16Le(twentyMsAt24k, 24000, 16000);

  assert.equal(resampled.length, 640);
  assert.equal(resampled.readInt16LE(0), 0);
  assert.ok(resampled.readInt16LE(resampled.length - 2) > 0);
});

test('chunks Doubao 16 kHz PCM into 20ms 640-byte packets', () => {
  const chunks = chunkPcm(Buffer.alloc(1280), 640);

  assert.equal(chunks.length, 2);
  assert.equal(chunks[0].length, 640);
  assert.equal(chunks[1].length, 640);
});

test('chunker holds partial PCM until a full 20ms packet is available', () => {
  const chunker = new DoubaoPcmChunker(640);

  assert.deepEqual(chunker.push(Buffer.alloc(300)), []);

  const chunks = chunker.push(Buffer.alloc(500));
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0].length, 640);
  assert.equal(chunker.pendingBytes, 160);

  assert.equal(chunker.flush().length, 160);
  assert.equal(chunker.pendingBytes, 0);
});
