import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, LoaderCircle, Mic, RotateCcw, Square, Upload, X } from 'lucide-react';
import { audioClock, audioContentType, createVoiceCapture, MAX_AUDIO_BYTES } from './voice.js';
import { placeSelectionBubble } from './selection-bubble.js';
import { VOICE_LANGUAGE } from './voice-language.js';

export default function MalayalamBubble({ origin, range, anchorRect, onClose, onSaved }) {
  const ref = useRef(), recorder = useRef(), input = useRef(), draftRef = useRef(), mounted = useRef(true), attempt = useRef(0), savingRef = useRef(false);
  const [status, setStatus] = useState('idle'), [seconds, setSeconds] = useState(0), [draft, setDraft] = useState(null), [error, setError] = useState(''), [placement, setPlacement] = useState({ left: 10, top: 10, arrow: 20, below: false });
  const supported = typeof MediaRecorder !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
  function clearDraft() { if (draftRef.current) URL.revokeObjectURL(draftRef.current.url); draftRef.current = null; setDraft(null); }
  async function preview(blob, duration, version) {
    const type = audioContentType(new Uint8Array(await blob.slice(0, 32).arrayBuffer()));
    if (!mounted.current || version !== attempt.current) return;
    if (!type || !blob.size || blob.size > MAX_AUDIO_BYTES) { setStatus('idle'); setError('Choose an M4A, MP3, WAV, WebM, or Ogg recording under 10 MB.'); return; }
    const value = { blob: new Blob([blob], { type }), duration, url: URL.createObjectURL(blob), id: crypto.randomUUID() };
    clearDraft(); draftRef.current = value; setDraft(value); setStatus('ready');
  }
  function record() {
    recorder.current?.discard(); clearDraft(); setError(''); setSeconds(0); setStatus('requesting');
    const version = ++attempt.current;
    recorder.current = createVoiceCapture({ mediaDevices: navigator.mediaDevices, Recorder: MediaRecorder,
      onStarted: () => { if (mounted.current && version === attempt.current) setStatus('recording'); },
      onTick: value => { if (mounted.current && version === attempt.current) setSeconds(value); },
      onComplete: ({ blob, duration }) => preview(blob, duration, version).catch(() => { if (mounted.current && version === attempt.current) { setStatus('idle'); setError('Couldn’t open this recording. Try again or upload audio.'); } }),
      onError: event => { if (mounted.current && version === attempt.current) { setStatus('idle'); setError(event.name === 'NotAllowedError' ? 'Allow microphone access in your browser, or upload a Voice Memos recording.' : 'Recording isn’t available right now. Try again or upload audio.'); } },
    });
    recorder.current.start();
  }
  useEffect(() => {
    mounted.current = true;
    if (supported) record();
    const hide = () => { if (document.visibilityState !== 'visible') recorder.current?.stop(); };
    document.addEventListener('visibilitychange', hide);
    return () => { mounted.current = false; attempt.current++; recorder.current?.discard(); if (draftRef.current) URL.revokeObjectURL(draftRef.current.url); document.removeEventListener('visibilitychange', hide); };
  }, []);
  useLayoutEffect(() => {
    const position = () => {
      if (!ref.current) return;
      let anchor = anchorRect;
      if (range?.startContainer?.isConnected) { const rect = [...range.getClientRects()].find(r => r.width && r.height); if (rect) anchor = rect; }
      setPlacement(placeSelectionBubble(anchor, ref.current.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight }));
    };
    position();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(position); observer?.observe(ref.current);
    window.addEventListener('resize', position); window.addEventListener('scroll', position, true);
    return () => { observer?.disconnect(); window.removeEventListener('resize', position); window.removeEventListener('scroll', position, true); };
  }, [range, anchorRect, status, error]);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
    const outside = event => { if (!savingRef.current && !ref.current?.contains(event.target)) onClose(event); };
    const escape = event => { if (event.key === 'Escape' && !savingRef.current) { event.preventDefault(); event.stopPropagation(); onClose(); } };
    document.addEventListener('pointerdown', outside, true); document.addEventListener('keydown', escape, true);
    return () => { document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', escape, true); };
  }, []);
  async function save() {
    if (!draft || savingRef.current) return;
    savingRef.current = true; setStatus('saving'); setError('');
    try {
      const form = new FormData(); form.append('audio', draft.blob, 'malayalam-voice-note');
      for (const [key, value] of Object.entries({ ...origin, id: draft.id, duration: draft.duration ?? '' })) form.append(key, String(value));
      const response = await fetch('/api/voice/selection', { method: 'POST', body: form });
      const result = await response.json(); if (!response.ok) throw new Error(result.error || 'Couldn’t save this recording.');
      if (mounted.current) onSaved(result.clip);
    } catch (e) { if (mounted.current) { setStatus('ready'); setError(`${e.message} Your recording is here to retry.`); } }
    finally { savingRef.current = false; }
  }
  return <aside ref={ref} tabIndex={-1} role="dialog" aria-label={`Add ${VOICE_LANGUAGE.name} word`} className={`annotation-bubble malayalam-bubble ${placement.below ? 'below' : ''}`} style={{ left: placement.left, top: placement.top, '--arrow-left': `${placement.arrow}px` }}>
    <div className="malayalam-heading"><span><Mic size={14} /> Add {VOICE_LANGUAGE.name} word</span><button className="icon-button" disabled={status === 'saving'} onClick={onClose} aria-label={`Close ${VOICE_LANGUAGE.name} recording`}><X size={16} /></button></div>
    <blockquote title={origin.text}>“{origin.text}”</blockquote>
    {status === 'requesting' && <p className="malayalam-status" role="status"><LoaderCircle size={14} className="spin" /> Waiting for your microphone…</p>}
    {status === 'recording' && <div className="malayalam-recording"><span role="status"><i className="recording-dot" /> {audioClock(seconds)} / 3:00</span><button className="secondary" onClick={() => { setStatus('preparing'); recorder.current?.stop(); }}><Square size={12} fill="currentColor" /> Stop</button></div>}
    {status === 'preparing' && <p className="malayalam-status" role="status"><LoaderCircle size={14} className="spin" /> Preparing playback…</p>}
    {draft && <div className="malayalam-preview"><audio key={draft.id} controls preload="metadata" src={draft.url} aria-label={`Play back your ${VOICE_LANGUAGE.name} recording`} /><div><button className="secondary" disabled={status === 'saving'} onClick={supported ? record : () => input.current.click()}><RotateCcw size={14} /> Redo</button><button className="primary" disabled={status === 'saving'} onClick={save}>{status === 'saving' ? <LoaderCircle size={14} className="spin" /> : <Check size={14} />} Save</button></div></div>}
    {status === 'idle' && <div className="malayalam-start">{supported && <button className="primary" onClick={record}><Mic size={14} /> Record</button>}<button className="text-button" onClick={() => input.current.click()}><Upload size={13} /> Upload audio</button></div>}
    <input ref={input} type="file" hidden accept="audio/*,.m4a,.mp3,.wav,.webm,.ogg" onChange={event => { const file = event.target.files[0]; event.target.value = ''; if (file) { clearDraft(); setError(''); setStatus('preparing'); preview(file, null, ++attempt.current).catch(() => { if (mounted.current) { setStatus('idle'); setError('Couldn’t open this audio file. Please try another.'); } }); } }} />
    {error && <p className="form-error" role="alert">{error}</p>}
    <small>Your voice, shared with both of you.</small>
  </aside>;
}
