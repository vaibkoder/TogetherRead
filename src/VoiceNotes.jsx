import React, { useEffect, useRef, useState } from 'react';
import { Mic, Square, Upload, Volume2, Trash2, Check, X, LoaderCircle } from 'lucide-react';
import { createVoiceCapture, audioClock, audioContentType, MAX_AUDIO_BYTES } from './voice.js';
import { VOICE_LANGUAGE } from './voice-language.js';

export default function VoiceNotes({ targetType, targetId, notes = [], profiles, persona, refresh }) {
  const [status, setStatus] = useState('idle'), [seconds, setSeconds] = useState(0), [draft, setDraft] = useState(null), [label, setLabel] = useState(''), [error, setError] = useState(''), [removing, setRemoving] = useState(null), [confirmRemove, setConfirmRemove] = useState(null);
  const capture = useRef(), fileInput = useRef(), mounted = useRef(true), draftRef = useRef(null);
  const clips = notes.filter(note => note.targetType === targetType && note.targetId === targetId);
  const supported = typeof MediaRecorder !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
  useEffect(() => {
    mounted.current = true;
    const hide = () => { if (document.visibilityState !== 'visible') capture.current?.stop(); };
    document.addEventListener('visibilitychange', hide);
    return () => { mounted.current = false; capture.current?.discard(); if (draftRef.current?.url) URL.revokeObjectURL(draftRef.current.url); document.removeEventListener('visibilitychange', hide); };
  }, []);

  async function prepareDraft(blob, duration = null) {
    const type = audioContentType(new Uint8Array(await blob.slice(0, 32).arrayBuffer()));
    if (!mounted.current) return;
    if (!blob.size || blob.size > MAX_AUDIO_BYTES || !type) { setStatus('idle'); setError('Choose an M4A, MP3, WAV, WebM, or Ogg audio file under 10 MB.'); return; }
    if (draftRef.current?.url) URL.revokeObjectURL(draftRef.current.url);
    const item = { blob: new Blob([blob], { type }), url: URL.createObjectURL(blob), duration, id: crypto.randomUUID() };
    draftRef.current = item; setDraft(item); setStatus('ready');
  }

  function discard() { capture.current?.discard(); capture.current = null; if (draftRef.current?.url) URL.revokeObjectURL(draftRef.current.url); draftRef.current = null; setDraft(null); setStatus('idle'); setLabel(''); setError(''); }
  function record() {
    setError(''); setSeconds(0); setStatus('requesting');
    const controller = createVoiceCapture({ mediaDevices: navigator.mediaDevices, Recorder: MediaRecorder,
      onStarted: () => { if (mounted.current) setStatus('recording'); },
      onTick: value => { if (mounted.current) setSeconds(value); },
      onComplete: result => { if (mounted.current) prepareDraft(result.blob, result.duration).catch(() => { setStatus('idle'); setError('Couldn’t open this recording. Try an audio file instead.'); }); },
      onError: e => { if (mounted.current) { setStatus('idle'); setError(e.name === 'NotAllowedError' ? 'Microphone access wasn’t granted. Allow it in your browser settings, or upload a recording from Voice Memos.' : e.name === 'NotFoundError' ? 'No microphone was found. You can upload a recording instead.' : 'Recording isn’t available right now. Try again, or upload a recording from Voice Memos.'); } },
    });
    capture.current = controller; controller.start();
  }
  async function save() {
    if (!draft || status === 'saving') return;
    setStatus('saving'); setError('');
    try {
      const form = new FormData(); form.append('audio', draft.blob, 'voice-note');
      for (const [key, value] of Object.entries({ id: draft.id, targetType, targetId, persona, label, duration: draft.duration ?? '' })) form.append(key, String(value));
      const response = await fetch('/api/voice', { method: 'POST', body: form });
      const result = await response.json(); if (!response.ok) throw new Error(result.error || 'Couldn’t save your recording.');
      await refresh();
      if (mounted.current) discard();
    } catch (e) { if (mounted.current) { setStatus('ready'); setError(`${e.message} Your recording is still here to retry.`); } }
  }
  async function remove(id) {
    setRemoving(id); setError('');
    try {
      const response = await fetch(`/api/voice/${id}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ persona }) });
      const result = await response.json(); if (!response.ok) throw new Error(result.error || 'Couldn’t remove this recording.');
      await refresh(); if (mounted.current) setConfirmRemove(null);
    } catch (e) { if (mounted.current) setError(e.message); }
    finally { if (mounted.current) setRemoving(null); }
  }
  return <section className="voice-notes" aria-label="Shared voice notes">
    <div className="voice-heading"><Volume2 size={16} /><strong>Our voices</strong>{clips.length > 0 && <span>{clips.length}</span>}</div>
    <p className="voice-intro">A pronunciation, a {VOICE_LANGUAGE.name} word, a little reminder.</p>
    <div className="voice-list">{clips.map(clip => <div className="voice-clip" key={clip.id}>
      <div className="voice-clip-heading"><strong>{clip.label || 'Voice note'}</strong><span>{profiles.find(p => p.id === clip.by)?.name} · {new Date(clip.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span></div>
      <audio controls preload="none" src={`/api/voice/${clip.id}`} aria-label={`${clip.label || 'Voice note'} by ${profiles.find(p => p.id === clip.by)?.name}`} />
      {clip.by === persona && (confirmRemove === clip.id ? <div className="voice-remove-confirm"><span>Remove this recording?</span><button disabled={!!removing} onClick={() => remove(clip.id)}>Remove</button><button disabled={!!removing} onClick={() => setConfirmRemove(null)}>Keep</button></div> : <button className="voice-remove" onClick={() => setConfirmRemove(clip.id)}><Trash2 size={11} /> Remove my recording</button>)}
    </div>)}</div>
    {status === 'idle' && <div className="voice-start"><div>{supported && <button className="secondary" onClick={record}><Mic size={15} /> Record a voice note</button>}<button className="text-button" onClick={() => fileInput.current.click()}><Upload size={13} /> Upload audio</button></div><small>{supported ? 'Audio only · up to 3 minutes · no transcription' : 'Upload from Voice Memos or another recorder · no transcription'}</small></div>}
    <input ref={fileInput} hidden type="file" accept="audio/*,.m4a,.webm,.ogg,.wav,.mp3" onChange={e => { const file = e.target.files[0]; e.target.value = ''; if (file) { setError(''); setStatus('preparing'); prepareDraft(file).catch(() => { setStatus('idle'); setError('Couldn’t open this file. Please try another recording.'); }); } }} />
    {['requesting', 'recording'].includes(status) && <div className="voice-recording" role="status"><span className={status === 'recording' ? 'recording-dot' : ''} />{status === 'requesting' ? 'Waiting for microphone access…' : `Recording ${audioClock(seconds)} / 3:00`}{status === 'recording' ? <button className="secondary" onClick={() => { setStatus('preparing'); capture.current?.stop(); }}><Square size={12} fill="currentColor" /> Stop</button> : <button className="text-button" onClick={discard}>Cancel</button>}</div>}
    {status === 'preparing' && <p className="voice-status"><LoaderCircle size={14} className="spin" /> Preparing your recording…</p>}
    {draft && <div className="voice-draft"><span className="voice-draft-title">Listen before saving{draft.duration ? ` · ${audioClock(draft.duration)}` : ''}</span><audio controls preload="metadata" src={draft.url} aria-label="Preview your voice note" /><label>A label <span>optional</span><input maxLength={100} value={label} disabled={status === 'saving'} onChange={e => setLabel(e.target.value)} placeholder={`e.g. ${VOICE_LANGUAGE.name} pronunciation`} /></label><div><button className="primary" disabled={status === 'saving'} onClick={save}>{status === 'saving' ? <LoaderCircle size={14} className="spin" /> : <Check size={14} />} Save voice note</button><button className="text-button" disabled={status === 'saving'} onClick={discard}><X size={14} /> Discard</button></div><small>Saved recordings are shared with both of you.</small></div>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </section>;
}
