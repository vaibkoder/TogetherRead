import { test } from 'node:test';
import assert from 'node:assert/strict';
import { audioContentType, audioRange, recordingMimeType, createVoiceCapture } from '../src/voice.js';

test('audio format detection recognizes supported containers instead of trusting extensions', () => {
  const bytes = text => new TextEncoder().encode(text.padEnd(32, '\0'));
  assert.equal(audioContentType(bytes('....ftypM4A ')), 'audio/mp4');
  assert.equal(audioContentType(bytes('OggS')), 'audio/ogg');
  assert.equal(audioContentType(bytes('RIFF....WAVE')), 'audio/wav');
  assert.equal(audioContentType(bytes('ID3')), 'audio/mpeg');
  assert.equal(audioContentType(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, ...new Array(12).fill(0)])), 'audio/webm');
  assert.equal(audioContentType(bytes('<html>')), null);
  assert.equal(audioContentType(new Uint8Array(2)), null);
});

test('recording chooses a supported codec and handles browsers that choose their own default', () => {
  assert.equal(recordingMimeType({ isTypeSupported: type => type === 'audio/mp4' }), 'audio/mp4');
  assert.equal(recordingMimeType({ isTypeSupported: type => type.includes('webm') }), 'audio/webm;codecs=opus');
  assert.equal(recordingMimeType({ isTypeSupported: () => false }), '');
  assert.equal(recordingMimeType({ isTypeSupported: () => { throw new Error('unsupported'); } }), '');
});

test('audio byte ranges clamp safely and reject malformed and multi-range requests', () => {
  assert.deepEqual(audioRange('bytes=-500', 100), { offset: 0, length: 100, end: 99 });
  assert.deepEqual(audioRange('bytes=0-999', 100), { offset: 0, length: 100, end: 99 });
  for (const header of ['bytes=-0', 'bytes=-', 'bytes=99-2', 'bytes=100-', 'bytes=1-2,3-4', 'bytes=NaN-', 'bytes=999999999999999999999-']) assert.equal(audioRange(header, 100), false);
});

function fakeRecorder() {
  let last;
  class Recorder {
    static isTypeSupported = type => type === 'audio/webm';
    state = 'inactive'; mimeType = 'audio/webm';
    constructor() { last = this; }
    start() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; queueMicrotask(() => { this.ondataavailable?.({ data: new Blob(['a recorded sample']) }); this.onstop?.(); }); }
  }
  return { Recorder, last: () => last };
}

test('stopping a recording delivers the audio and releases the microphone and timer', async () => {
  const { Recorder } = fakeRecorder(); let released = 0, cleared = 0, milliseconds = 1000, completed;
  const recorder = createVoiceCapture({ mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: () => released++ }] }) }, Recorder,
    onStarted: () => {}, onTick: () => {}, onComplete: result => completed = result, onError: error => { throw error; }, clock: () => milliseconds, schedule: () => 1, unschedule: () => cleared++ });
  await recorder.start(); milliseconds = 6000; recorder.stop(); await Promise.resolve();
  assert.equal(completed.duration, 5); assert.equal(await completed.blob.text(), 'a recorded sample'); assert.equal(released, 1); assert.equal(cleared, 1);
});

test('closing while microphone permission is pending releases a later stream without recording', async () => {
  const { Recorder, last } = fakeRecorder(); let resolve, released = 0;
  const recorder = createVoiceCapture({ mediaDevices: { getUserMedia: () => new Promise(r => resolve = r) }, Recorder,
    onStarted: () => assert.fail('Must not start after closing'), onComplete: () => assert.fail('Must not save after closing'), onError: error => { throw error; } });
  const starting = recorder.start(); recorder.discard(); resolve({ getTracks: () => [{ stop: () => released++ }] }); await starting;
  assert.equal(released, 1); assert.equal(last(), undefined);
});

test('recordings stop after three minutes and closing discards audio without a callback', async () => {
  const { Recorder } = fakeRecorder(); let tick, time = 100, completed = 0, released = 0;
  const options = { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: () => released++ }] }) }, Recorder,
    onStarted: () => {}, onTick: () => {}, onComplete: () => completed++, onError: error => { throw error; }, clock: () => time, schedule: callback => { tick = callback; return 1; }, unschedule: () => {} };
  const first = createVoiceCapture(options); await first.start(); time += 180000; tick(); await Promise.resolve(); assert.equal(completed, 1); assert.equal(released, 1);
  const second = createVoiceCapture(options); await second.start(); second.discard(); await Promise.resolve(); assert.equal(completed, 1); assert.equal(released, 2);
});

test('a denied microphone is surfaced for the audio upload fallback', async () => {
  let error;
  const capture = createVoiceCapture({ mediaDevices: { getUserMedia: async () => { throw Object.assign(new Error('Denied'), { name: 'NotAllowedError' }); } }, onError: value => error = value });
  await capture.start(); assert.equal(error.name, 'NotAllowedError');
});
