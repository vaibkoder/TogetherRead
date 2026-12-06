export const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
export const MAX_RECORDING_SECONDS = 180;

export function recordingMimeType(Recorder) {
  for (const type of ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/ogg']) {
    try { if (Recorder?.isTypeSupported?.(type)) return type; } catch {}
  }
  return '';
}

// Check the container instead of trusting a file extension or submitted MIME.
export function audioContentType(bytes) {
  const text = (start, length) => String.fromCharCode(...bytes.slice(start, start + length));
  if (bytes.length < 12) return null;
  if (text(4, 4) === 'ftyp') return 'audio/mp4';
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return 'audio/webm';
  if (text(0, 4) === 'OggS') return 'audio/ogg';
  if (text(0, 4) === 'RIFF' && text(8, 4) === 'WAVE') return 'audio/wav';
  if (text(0, 3) === 'ID3' || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0 && (bytes[1] & 0x06) !== 0)) return 'audio/mpeg';
  return null;
}

// A single HTTP byte range is enough for audio seeking, including Safari's
// initial bytes=0-1 probe and suffix requests. Invalid ranges return false.
export function audioRange(header, size) {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2])) return false;
  let start, end;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return false;
    start = Math.max(0, size - suffix); end = size - 1;
  } else {
    start = Number(match[1]); end = match[2] ? Number(match[2]) : size - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || end < start) return false;
    end = Math.min(end, size - 1);
  }
  return { offset: start, length: end - start + 1, end };
}

export const audioClock = seconds => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

export function createVoiceCapture({ mediaDevices, Recorder, onStarted, onTick, onComplete, onError, clock = () => Date.now(), schedule = setInterval, unschedule = clearInterval }) {
  let disposed = false, stream, recorder, timer, startedAt, stoppedAt, chunks = [];
  const release = () => { if (timer) unschedule(timer); timer = null; stream?.getTracks().forEach(track => track.stop()); stream = null; };
  const stop = () => {
    if (!recorder || recorder.state === 'inactive') return;
    stoppedAt = clock();
    recorder.stop();
    release();
  };
  return {
    async start() {
      try {
        stream = await mediaDevices.getUserMedia({ audio: true });
        if (disposed) { release(); return; }
        const mimeType = recordingMimeType(Recorder);
        recorder = new Recorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 64000 });
        recorder.ondataavailable = event => { if (!disposed && event.data?.size) chunks.push(event.data); };
        recorder.onstop = () => {
          release();
          if (disposed) return;
          const blob = new Blob(chunks, { type: recorder.mimeType || chunks[0]?.type || mimeType }); chunks = [];
          if (blob.size) onComplete({ blob, duration: Math.max(1, Math.round(((stoppedAt || clock()) - startedAt) / 1000)) });
          else onError(new Error('No audio was captured. Try again, or upload an audio file.'));
        };
        recorder.onerror = () => { disposed = true; release(); if (recorder.state !== 'inactive') recorder.stop(); onError(new Error('Recording was interrupted. Try again, or upload an audio file.')); };
        startedAt = clock(); recorder.start(250); onStarted();
        timer = schedule(() => { const elapsed = Math.floor((clock() - startedAt) / 1000); onTick(elapsed); if (elapsed >= MAX_RECORDING_SECONDS) stop(); }, 250);
      } catch (error) { release(); if (!disposed) onError(error); }
    },
    stop,
    discard() { disposed = true; if (recorder && recorder.state !== 'inactive') recorder.stop(); release(); chunks = []; },
  };
}
