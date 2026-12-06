import React, { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import { createRoot } from 'react-dom/client';
import { BookOpen, Heart, Upload, ArrowRight, ArrowLeft, ChevronLeft, ChevronRight, X, Search, Quote, BookA, Settings2, LockKeyhole, Eye, EyeOff, Check, LoaderCircle, Mic, MicOff, Bookmark, LogOut, Users, UserRound, PencilLine, List, Download, Feather, Sparkles, Plus, Volume2, Trash2 } from 'lucide-react';
import { parseEpub } from './epub.js';
import { annotatedParagraphs } from './annotations.js';
import { lookupLocalWord } from './dictionary-browser.js';
import { normalizeWord } from './dictionary.js';
import { tapIntent, screenTurn, createNavigationQueue } from './reader-navigation.js';
import { readerPresence } from './presence.js';
import { BOOK_CATEGORIES } from './library.js';
import AnnotationBubble from './AnnotationBubble.jsx';
import SessionCard from './SessionCard.jsx';
import VoiceNotes from './VoiceNotes.jsx';
import MalayalamBubble from './MalayalamBubble.jsx';
import VoicePlayback from './VoicePlayback.jsx';
import BookContents from './BookContents.jsx';
import { jumpHistory, searchSpan } from './book-search.js';
import { VOICE_LANGUAGE } from './voice-language.js';

const defaults = { size: 21, line: 1.8, theme: 'paper', font: 'serif' };
const readLocal = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const saveLocal = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} };
const pct = (index, total) => total ? Math.round(((index + 1) / total) * 100) : 0;
const prettyDate = timestamp => new Date(timestamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

async function request(path, data, method = 'POST') {
  const response = await fetch(path, data === undefined ? {} : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error || 'Please try again.'), { status: response.status });
  return result;
}

function App() {
  const [auth, setAuth] = useState(null), [persona, setPersona] = useState(() => readLocal('bp-persona', null));
  const [room, setRoom] = useState(null), [screen, setScreen] = useState('shelf');
  const [chosen, setChosen] = useState(null), [mode, setMode] = useState('together');
  const [book, setBook] = useState(null), [dialog, setDialog] = useState(null);
  const [definition, setDefinition] = useState(null), [selection, setSelection] = useState('');
  const [toast, setToast] = useState(''), [connected, setConnected] = useState(true), [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(''), [search, setSearch] = useState('');
  const [pendingPage, setPendingPage] = useState(null), [focusMode, setFocusMode] = useState(false);
  const [category, setCategory] = useState('All books'), [annotationBubble, setAnnotationBubble] = useState(null);
  const [readingSession, setReadingSession] = useState(null);
  const [malayalamBubble, setMalayalamBubble] = useState(null);
  const [jumpHistories, setJumpHistories] = useState({}), [bookMatch, setBookMatch] = useState(null), [landingRevision, setLandingRevision] = useState(0);
  const pendingJump = useRef(null);
  const [prefs, setPrefs] = useState(() => readLocal(`bp-prefs-${readLocal('bp-persona', '')}`, defaults));
  const uploadRef = useRef(), articleRef = useRef(), scrollRef = useRef(), snapshot = useRef({});
  const seenEvent = useRef(null), started = useRef(false), cache = useRef(new Map());
  const turnQueue = useRef(null), pointer = useRef(null), lastPointerType = useRef('mouse'), landing = useRef('start'), previousPage = useRef(null), lookupAttempt = useRef(0);
  const dismissPointer = useRef(null);
  const pageTurnCount = useRef(0), activeSession = useRef(null);
  const pauseSessions = useRef(false);
  const me = room?.profiles.find(p => p.id === persona), partner = room?.profiles.find(p => p.id !== persona);
  const position = book ? (mode === 'solo' ? room?.personalPositions?.[book.id]?.[persona] : room?.positions?.[book.id]) : null;
  const readingKey = `${book?.id}:${mode}:${persona}`;
  const index = pendingPage?.key === readingKey ? pendingPage.index : position?.index || 0, passage = book?.passages[index];
  const partnerPosition = book ? room?.personalPositions?.[book.id]?.[partner?.id] : null;
  const peopleHere = room?.profiles.map(profile => ({ ...profile, presence: readerPresence(room.presence?.find(p => p.id === profile.id), screen === 'reader' ? book?.id : null, connected) })) || [];
  const partnerHere = peopleHere.find(p => p.id === partner?.id)?.presence;
  const presenceLabel = !connected ? 'Reconnecting' : screen === 'reader' ? (partnerHere?.state === 'reading' ? 'Both in this book' : partnerHere?.state === 'around' ? 'Around, outside this book' : 'A place for two') : peopleHere.some(p => p.presence.state === 'reading') ? 'A story is open' : peopleHere.every(p => p.presence.state !== 'away') ? 'Both around' : 'A place for two';
  snapshot.current = { auth, persona, chosen, screen, mode, sessionId: readingSession?.id };
  activeSession.current = readingSession;

  const notify = useCallback(message => setToast(message), []);
  const acceptRoom = useCallback(data => {
    setConnected(true);
    setRoom(old => !old || data.version >= old.version ? { ...old, ...data } : { ...old, ...(data.presence ? { presence: data.presence } : {}) });
  }, []);
  const refresh = useCallback(async () => { const data = await request('/api/state'); acceptRoom(data); return data; }, [acceptRoom]);
  const beat = useCallback(async (visible = document.visibilityState === 'visible') => {
    const s = snapshot.current;
    if (!s.auth || !s.persona) return;
    const data = await request('/api/presence', { persona: s.persona, visible, bookId: s.chosen, screen: s.screen, mode: s.mode, sessionId: s.sessionId, pageTurns: pageTurnCount.current });
    acceptRoom(data);
  }, [acceptRoom]);

  useEffect(() => { request('/api/auth').then(data => setAuth(data.authenticated)).catch(e => { setAuth(false); notify(e.message); }); }, []);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(''), 5500); return () => clearTimeout(t); }, [toast]);
  useEffect(() => { setPrefs(readLocal(`bp-prefs-${persona}`, defaults)); }, [persona]);
  useEffect(() => { document.documentElement.dataset.theme = screen === 'reader' ? prefs.theme : 'paper'; }, [screen, prefs.theme]);
  useEffect(() => {
    if (!auth) return;
    let stopped = false, pollTimer, heartbeatTimer;
    const poll = async () => {
      try { if (document.visibilityState === 'visible') await refresh(); }
      catch (error) { setConnected(false); if (error.status === 401) setAuth(false); }
      if (!stopped) pollTimer = setTimeout(poll, ['reader', 'waiting'].includes(snapshot.current.screen) ? 1100 : 3000);
    };
    // Hidden tabs already reported visible:false on the visibility change; skipping repeat beats saves R2 writes.
    const pulse = async () => { try { if (document.visibilityState === 'visible') await beat(); } catch { setConnected(false); } if (!stopped) heartbeatTimer = setTimeout(pulse, 5000); };
    const visibility = () => { beat().catch(() => {}); if (document.visibilityState === 'visible') refresh().catch(() => {}); };
    const leave = () => {
      const s = snapshot.current;
      if (s.persona) navigator.sendBeacon('/api/presence', new Blob([JSON.stringify({ persona: s.persona, visible: false, bookId: s.chosen, screen: s.screen, mode: s.mode, sessionId: s.sessionId, pageTurns: pageTurnCount.current })], { type: 'application/json' }));
      if (s.sessionId) navigator.sendBeacon('/api/sessions/end', new Blob([JSON.stringify({ persona: s.persona, sessionId: s.sessionId, pageTurns: pageTurnCount.current })], { type: 'application/json' }));
    };
    poll(); pulse();
    document.addEventListener('visibilitychange', visibility); window.addEventListener('pagehide', leave);
    return () => { stopped = true; clearTimeout(pollTimer); clearTimeout(heartbeatTimer); document.removeEventListener('visibilitychange', visibility); window.removeEventListener('pagehide', leave); };
  }, [auth, persona]);
  useEffect(() => { if (auth && persona) beat().catch(() => {}); }, [screen, chosen, mode, auth, persona, readingSession?.id]);

  useEffect(() => {
    if (screen !== 'reader' || !book || !persona || readingSession || pauseSessions.current) return;
    let cancelled = false;
    request('/api/sessions/start', { persona, bookId: book.id, mode }).then(data => {
      if (cancelled) { request('/api/sessions/end', { persona, sessionId: data.session.id }).catch(() => {}); return; }
      pageTurnCount.current = Math.max(pageTurnCount.current, data.session.pageTurns); setReadingSession(data.session);
    }).catch(error => { if (!cancelled) notify('Reading statistics could not start. Reopen this book to try again.'); });
    return () => { cancelled = true; };
  }, [screen, book?.id, persona, mode, readingSession?.id]);

  useEffect(() => {
    if (!room || !persona) return;
    const current = readingSession && room.sessions?.find(s => s.id === readingSession.id && s.endedAt);
    if (current) { pauseSessions.current = true; setReadingSession(null); activeSession.current = null; resetNavigation(); setScreen('shelf'); setChosen(null); setBook(null); showSessionCard(current); return; }
    const previous = room.sessions?.find(s => s.persona === persona && s.endedAt);
    if (screen === 'shelf' && !dialog && previous && readLocal(`bp-session-seen-${persona}`, '') !== previous.id) showSessionCard(previous);
  }, [room?.sessions, screen, persona, readingSession?.id, dialog]);

  function showSessionCard(session) { saveLocal(`bp-session-seen-${persona}`, session.id); setDialog({ type: 'session-card', session }); }
  async function finishReading(show = true) {
    pauseSessions.current = true;
    await turnQueue.current?.wait();
    const current = activeSession.current;
    if (!current) return;
    activeSession.current = null; setReadingSession(null);
    try {
      const result = await request('/api/sessions/end', { persona, sessionId: current.id, pageTurns: pageTurnCount.current });
      if (show) showSessionCard(result.session);
      refresh().catch(() => {});
    } catch { notify('Your recap will appear when the connection returns.'); }
  }

  useEffect(() => {
    if (screen !== 'waiting' || !chosen || !room) return;
    const ready = room.presence?.length === 2 && room.presence.every(p => p.online && p.bookId === chosen && p.mode !== 'solo');
    if (ready && room.activeBook === chosen) openBook(chosen, 'together');
  }, [room?.activeBook, room?.presence, chosen, screen]);

  useEffect(() => {
    const event = room?.event;
    if (!started.current && room) { started.current = true; seenEvent.current = event ? `${event.id}:${event.status}` : null; return; }
    if (!event) return;
    const key = `${event.id}:${event.status}`;
    if (seenEvent.current === key) return;
    seenEvent.current = key;
    if (screen === 'reader' && !malayalamBubble && Date.now() - event.at < 60000 && mode === 'together' && event.by !== persona) setDefinition(event);
  }, [room?.event, screen, mode, persona, malayalamBubble]);

  useLayoutEffect(() => {
    const previous = previousPage.current;
    const direction = previous?.key === readingKey && index < previous.index ? -1 : 1;
    if (scrollRef.current) {
      const element = scrollRef.current, spot = landing.current;
      let top = spot === 'end' ? element.scrollHeight : typeof spot === 'object' && spot.index === index ? spot.scrollTop || 0 : 0;
      if (typeof spot === 'object' && spot.index === index && spot.match && spot.alignMatch) {
        const hit = element.querySelector('[data-search-hit]');
        if (hit) top = element.scrollTop + hit.getBoundingClientRect().top - element.getBoundingClientRect().top - Math.min(80, element.clientHeight * 0.2);
      }
      element.scrollTo({ top: Math.max(0, top), behavior: 'instant' });
    }
    landing.current = 'start';
    if (previous?.key === readingKey && previous.index !== index) animateTurn(direction);
    if (previous?.key === readingKey && previous.index !== index && !turnQueue.current && activeSession.current) pageTurnCount.current++;
    previousPage.current = { key: readingKey, index };
    setSelection('');
    setAnnotationBubble(null);
    window.getSelection()?.removeAllRanges();
  }, [index, readingKey, landingRevision]);

  useEffect(() => {
    if (screen !== 'reader') return;
    let timer;
    const selected = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const sel = window.getSelection();
        if (!sel?.toString().trim()) { setSelection(''); return; }
        if (sel?.rangeCount && articleRef.current?.contains(sel.anchorNode) && articleRef.current?.contains(sel.focusNode)) setSelection(sel.toString().trim().slice(0, 6000));
      }, 200);
    };
    document.addEventListener('selectionchange', selected);
    return () => { clearTimeout(timer); document.removeEventListener('selectionchange', selected); };
  }, [screen]);

  useEffect(() => {
    if (screen !== 'reader') return;
    const key = event => {
      if (dialog || definition || annotationBubble || malayalamBubble || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || window.getSelection()?.toString().trim() || event.target.closest?.('input,textarea,select,[contenteditable="true"]')) return;
      if (['ArrowRight', 'PageDown', 'ArrowLeft', 'PageUp'].includes(event.key)) {
        event.preventDefault(); turnPage(['ArrowRight', 'PageDown'].includes(event.key) ? 1 : -1);
      }
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [screen, dialog, definition, annotationBubble, malayalamBubble, book, index, mode, persona, busy, position?.revision]);

  useEffect(() => () => turnQueue.current?.cancel(), []);

  function resetNavigation() { setMalayalamBubble(null); setBookMatch(null); pendingJump.current = null; turnQueue.current?.cancel(); turnQueue.current = null; setPendingPage(null); landing.current = 'start'; setFocusMode(false); }
  function animateTurn(direction) {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    scrollRef.current?.animate?.([{ opacity: 0.65, transform: `translateX(${direction * 12}px)` }, { opacity: 1, transform: 'translateX(0)' }], { duration: 150, easing: 'ease-out' });
  }

  function turnPage(direction) {
    if (busy || !book || dialog || definition || malayalamBubble) return;
    const element = scrollRef.current;
    if (element) {
      const next = screenTurn(direction, { top: element.scrollTop, height: element.clientHeight, contentHeight: element.scrollHeight });
      if (next.scrollTop !== undefined) { pageTurnCount.current++; element.scrollTo({ top: next.scrollTop, behavior: 'instant' }); animateTurn(direction); return; }
    }
    navigate(direction);
  }

  function pointerDown(event) {
    lastPointerType.current = event.pointerType;
    if (event.button !== 0 || !event.isPrimary || dialog || definition || annotationBubble || malayalamBubble || dismissPointer.current === event.pointerId) { dismissPointer.current = null; pointer.current = null; return; }
    pointer.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, time: performance.now(), scrollTop: scrollRef.current?.scrollTop || 0, hadSelection: !!window.getSelection()?.toString().trim(), interactive: !!event.target.closest('button,a,input,textarea,select,mark,[role="button"]') };
  }
  function pointerMove(event) {
    if (pointer.current && Math.hypot(event.clientX - pointer.current.x, event.clientY - pointer.current.y) > 10) pointer.current.cancelled = true;
  }
  function pointerUp(event) {
    const start = pointer.current; pointer.current = null;
    if (!scrollRef.current || dialog || definition || malayalamBubble || busy) return;
    const action = tapIntent(start, { pointerId: event.pointerId, x: event.clientX, y: event.clientY, time: performance.now(), scrollTop: scrollRef.current.scrollTop, hasSelection: !!window.getSelection()?.toString().trim() }, scrollRef.current.getBoundingClientRect());
    if (action === 'next') turnPage(1);
    else if (action === 'previous') turnPage(-1);
    else if (action === 'controls') setFocusMode(value => !value);
  }

  function addMalayalam() {
    const selected = window.getSelection();
    if (!selection || !selected?.rangeCount) return;
    const range = selected.getRangeAt(0).cloneRange();
    if (!articleRef.current?.contains(range.commonAncestorContainer)) return;
    const rect = [...range.getClientRects()].find(r => r.width && r.height) || articleRef.current.getBoundingClientRect();
    setMalayalamBubble({ origin: { text: selection, bookId: book.id, index, persona }, range, anchorRect: { left: rect.left, top: rect.top, bottom: rect.bottom, width: rect.width } });
    setAnnotationBubble(null); setDefinition(null); setSelection(''); selected.removeAllRanges();
  }
  function closeMalayalam(event) { if (event?.pointerId !== undefined) dismissPointer.current = event.pointerId; pointer.current = null; setMalayalamBubble(null); }

  function showAnnotation(event, items) {
    if (window.getSelection()?.toString().trim()) return;
    const anchor = event.currentTarget;
    setAnnotationBubble(old => old?.anchor === anchor ? null : { anchor, items });
  }
  function closeAnnotationBubble(event) {
    if (event?.pointerId !== undefined) dismissPointer.current = event.pointerId;
    pointer.current = null; setAnnotationBubble(null);
  }

  function preference(key, value) { setPrefs(old => { const next = { ...old, [key]: value }; saveLocal(`bp-prefs-${persona}`, next); return next; }); }
  function choosePersona(id) { saveLocal('bp-persona', id); setPersona(id); }
  async function page(next) { if (next === 'shelf') await finishReading(); setSearch(''); setDefinition(null); lookupAttempt.current++; setScreen(next); if (next === 'shelf') { resetNavigation(); setChosen(null); setBook(null); setSelection(''); setAnnotationBubble(null); } }

  async function openBook(id, nextMode) {
    if (activeSession.current && (activeSession.current.bookId !== id || activeSession.current.mode !== nextMode)) await finishReading(false);
    pauseSessions.current = false;
    if (!activeSession.current) pageTurnCount.current = 0;
    resetNavigation();
    setBusy(true);
    try {
      const content = cache.current.get(id) || await request(`/api/books/${id}`);
      cache.current.set(id, content); setBook(content); setChosen(id); setMode(nextMode); setScreen('reader'); setDialog(null);
      if (nextMode === 'solo') {
        const pos = room?.personalPositions?.[id]?.[persona] || { index: 0, revision: 0 };
        const data = await request('/api/navigate', { bookId: id, persona, mode: 'solo', index: pos.index, revision: pos.revision });
        acceptRoom(data);
      }
    } catch (e) { notify(e.message); } finally { setBusy(false); }
  }

  async function chooseTogether(id) { if (activeSession.current) await finishReading(false); pauseSessions.current = false; resetNavigation(); setChosen(id); setMode('together'); setScreen('waiting'); setDialog(null); }
  function jumpTo(target, action = 'jump') {
    if (busy || pendingPage || turnQueue.current || !book) return;
    const current = { index, scrollTop: scrollRef.current?.scrollTop || 0, match: bookMatch?.key === readingKey ? bookMatch.match : null };
    if (action === 'jump' && target.index === index && !target.match && current.scrollTop === 0) { setDialog(null); return; }
    const previous = jumpHistories[readingKey] || { back: [], forward: [] };
    const change = jumpHistory(previous, action, current);
    if (action !== 'jump' && !change.target) return;
    const next = change.target || target;
    setJumpHistories(old => ({ ...old, [readingKey]: change.history }));
    setBookMatch({ key: readingKey, match: next.match || null });
    pendingJump.current = { key: readingKey, previous };
    setDefinition(null); setAnnotationBubble(null);
    navigate(0, next.index, next);
  }
  function navigate(direction, target, spot) {
    if (busy || !book) return;
    const destination = Math.max(0, Math.min(book.total - 1, target === undefined ? (turnQueue.current?.index ?? index) + direction : target));
    if (destination === (turnQueue.current?.index ?? index)) { if (spot) { landing.current = { ...spot, index: destination }; setLandingRevision(value => value + 1); pendingJump.current = null; } setDialog(null); return; }
    if (target === undefined) pageTurnCount.current++;
    landing.current = spot ? { ...spot, index: destination } : target === undefined && direction < 0 ? 'end' : 'start';
    setDialog(null);
    if (!turnQueue.current) {
      const queue = createNavigationQueue({
        initial: position || { index: 0, revision: 0 },
        send: async next => {
          const data = await request('/api/navigate', { bookId: book.id, persona, mode, ...next });
          const confirmed = mode === 'solo' ? data.personalPositions[book.id][persona] : data.positions[book.id];
          return { data, position: confirmed };
        },
        onDisplay: next => setPendingPage({ key: readingKey, index: next }),
        onCommit: result => acceptRoom(result.data),
        onError: async error => {
          if (pendingJump.current) {
            const failed = pendingJump.current; setJumpHistories(old => ({ ...old, [failed.key]: failed.previous })); pendingJump.current = null; setBookMatch(null); landing.current = 'start';
          }
          try { await refresh(); } catch { setConnected(false); }
          notify(error.status === 409 ? 'Your partner turned the page too. You’re back together.' : 'Your page turn could not sync. Please try again.');
        },
        onSettled: () => { if (turnQueue.current === queue) { pendingJump.current = null; turnQueue.current = null; setPendingPage(null); } },
      });
      turnQueue.current = queue;
    }
    turnQueue.current.move(destination);
  }

  async function upload(file) {
    if (!file) return;
    setUploading('Opening your book…');
    try {
      const content = await parseEpub(file);
      const form = new FormData(); form.append('epub', file); form.append('content', JSON.stringify(content));
      setUploading('Adding it to your shared shelf…');
      const response = await fetch('/api/books', { method: 'POST', body: form });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      await refresh(); notify(`“${result.book.title}” is on your shelf.`);
    } catch (e) { notify(e.message); } finally { setUploading(''); if (uploadRef.current) uploadRef.current.value = ''; }
  }

  async function lookup(text) {
    const word = normalizeWord(text);
    if (!word || /\s/.test(word)) { notify('Select just one word to look up.'); return; }
    const attempt = ++lookupAttempt.current;
    setSelection(''); window.getSelection()?.removeAllRanges();
    setDefinition({ word, by: persona, status: 'loading' });
    let local;
    try {
      local = await lookupLocalWord(word) || room.words.find(entry => entry.word === word);
      if (!local) throw new Error('This word isn’t in the downloaded dictionary. Try its base form.');
      if (lookupAttempt.current === attempt) setDefinition({ status: 'ready', word, entry: local, by: persona, saveState: 'saving' });
      const data = await request('/api/define', { word, persona, bookId: book?.id, index, context: passage?.paragraphs.join(' ').slice(0, 1000) });
      if (lookupAttempt.current === attempt) setDefinition({ status: 'ready', word, entry: data.entry, by: persona, saveState: 'saved' });
      refresh().catch(() => {});
    } catch (e) {
      if (lookupAttempt.current !== attempt) return;
      if (local) setDefinition({ status: 'ready', word, entry: local, by: persona, saveState: 'error', message: 'Meaning available. Couldn’t save it to your shared dictionary yet.' });
      else setDefinition({ word, status: 'error', message: e.message, by: persona });
    }
  }

  function contextMenu(event) {
    pointer.current = null;
    if (lastPointerType.current === 'touch') return;
    event.preventDefault();
    const selected = window.getSelection()?.toString().trim();
    if (selected) { if (!/\s/.test(selected)) lookup(selected); else setSelection(selected); return; }
    let node, offset;
    const caret = document.caretPositionFromPoint?.(event.clientX, event.clientY);
    if (caret) { node = caret.offsetNode; offset = caret.offset; }
    else { const range = document.caretRangeFromPoint?.(event.clientX, event.clientY); node = range?.startContainer; offset = range?.startOffset; }
    if (node?.nodeType !== Node.TEXT_NODE || !articleRef.current?.contains(node)) return;
    const before = node.textContent.slice(0, offset).match(/[\p{L}'’-]+$/u)?.[0] || '';
    const after = node.textContent.slice(offset).match(/^[\p{L}'’-]+/u)?.[0] || '';
    if (before || after) lookup(before + after);
  }

  async function savePhrase(note, editing) {
    if (editing) await request(`/api/phrases/${editing.id}`, { persona, note }, 'PATCH');
    else await request('/api/phrases', { persona, text: dialog.text, note, bookId: dialog.origin.bookId, chapter: dialog.origin.chapter, index: dialog.origin.index });
    await refresh(); setDialog(null); setSelection(''); window.getSelection()?.removeAllRanges(); notify(editing ? 'Your note is updated.' : 'Saved between the lines. Your partner can read it here, too.');
  }

  async function logout() {
    await finishReading(false);
    await beat(false).catch(() => {});
    await request('/api/logout', {}); setAuth(false); setRoom(null); setBook(null); setChosen(null); setScreen('shelf'); setDialog(null);
  }

  const uploadInput = <input ref={uploadRef} type="file" accept=".epub,application/epub+zip" hidden onChange={e => upload(e.target.files[0])} />;
  if (auth === null) return <div className="loading-page"><Brand /><LoaderCircle className="spin" /></div>;
  if (!auth) return <><LockScreen onLogin={async password => { await request('/api/login', { password }); setAuth(true); }} />{toast && <Toast text={toast} close={() => setToast('')} />}</>;
  if (!room) return <div className="loading-page"><Brand /><LoaderCircle className="spin" /><p>{connected ? 'Opening your little world…' : 'Reconnecting to your reading room…'}</p></div>;
  if (!persona) return <main className="persona-screen"><Brand /><span className="eyebrow">MAKE YOURSELF AT HOME</span><h1>Who’s reading today?</h1><p>Two places, one shared story.</p><div className="persona-options">{room.profiles.map(p => <button key={p.id} onClick={() => choosePersona(p.id)}><Avatar person={p} online size="large" /><strong>{p.name}</strong><span>Take your seat <ArrowRight size={15} /></span></button>)}</div><small>We’ll remember your choice on this device.</small></main>;

  const reading = screen === 'reader';
  const shelfBooks = room.books.filter(b => category === 'All books' || (category === 'Your books' ? !b.categories?.length : b.categories?.includes(category)));
  return <div className={`app ${reading ? 'is-reading' : ''} ${reading && focusMode ? 'focus-mode' : ''}`}>
    {uploadInput}
    <header className="header">
      <button className="brand-button" onClick={() => page('shelf')} aria-label="Return to bookshelf"><Brand compact={reading} /></button>
      {!reading && <nav aria-label="Main navigation">{[['shelf', BookOpen, 'Bookshelf'], ['words', BookA, 'Our dictionary'], ['phrases', Quote, 'Saved phrases']].map(([id, Icon, label]) => <button key={id} className={screen === id ? 'active' : ''} onClick={() => page(id)}><Icon size={17} /><span>{label}</span>{id !== 'shelf' && <i>{id === 'words' ? room.words.length : room.phrases.length}</i>}</button>)}</nav>}
      {reading && <div className="reader-book-title"><span>{book?.title}</span><small>{mode === 'solo' ? 'A little time with your book' : 'Your shared reading room'}</small></div>}
      <div className="presence" aria-label="Readers present">
        <div className="presence-label"><span className={`status-dot ${partnerHere?.state || 'away'}`} />{presenceLabel}</div>
        <div className="avatar-pair">{peopleHere.map(p => <button key={p.id} className="avatar-button" onClick={() => setDialog({ type: 'profiles' })} title={`${p.name}${p.id === persona ? ' (you)' : ''} · ${p.presence.label}`} aria-label={`${p.name}${p.id === persona ? ' (you)' : ''} · ${p.presence.label}`}><Avatar person={p} activity={p.presence.state} /></button>)}</div>
      </div>
    </header>

    {screen === 'shelf' && <main className="library">
      <div className="section-heading"><div><span className="eyebrow"><span className="tiny-star">✳</span> A LITTLE CLOSER, ONE PAGE AT A TIME</span><h1>Our little library<span className="sage">.</span></h1><p>Stories to get lost in. A person to find them with.</p></div><button className="primary" onClick={() => uploadRef.current.click()} disabled={!!uploading}>{uploading ? <LoaderCircle className="spin" size={17} /> : <Plus size={18} />} Add a book</button></div>
      <div className="shelf-meta"><span><BookOpen size={15} /> {room.books.length} {room.books.length === 1 ? 'book' : 'books'} on our shelf</span>{room.sessions?.some(s => s.persona === persona && s.endedAt) ? <button className="last-session-link" onClick={() => showSessionCard(room.sessions.find(s => s.persona === persona && s.endedAt))}><Sparkles size={13} /> My last reading</button> : <span>Yours, mine & ours <Heart size={13} /></span>}</div>
      {room.books.length > 0 && <div className="category-filters" role="group" aria-label="Book categories">{['All books', ...BOOK_CATEGORIES.filter(c => room.books.some(b => b.categories?.includes(c))), ...(room.books.some(b => !b.categories?.length) ? ['Your books'] : [])].map(c => <button key={c} aria-pressed={category === c} className={category === c ? 'selected' : ''} onClick={() => setCategory(c)}>{c}<span>{room.books.filter(b => c === 'All books' || (c === 'Your books' ? !b.categories?.length : b.categories?.includes(c))).length}</span></button>)}</div>}
      {room.books.length === 0 ? <div className="empty-library" onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); upload(e.dataTransfer.files[0]); }}><BookIllustration /><span className="eyebrow">EVERY STORY STARTS SOMEWHERE</span><h2>Make room for your first book.</h2><p>Bring a book you love, or one you’ve been meaning to read.<br />The best part is sharing it.</p><button className="primary" onClick={() => uploadRef.current.click()} disabled={!!uploading}><Upload size={17} /> Upload an EPUB</button><small>Or drop your EPUB here · up to 25 MB</small></div> : <div className="book-grid">{shelfBooks.map(b => <BookCard key={b.id} book={b} color={room.books.indexOf(b) % 5} room={room} persona={persona} onClick={() => setDialog({ type: 'book', book: b })} />)}<button className="add-book-card" onClick={() => uploadRef.current.click()}><span><Plus size={26} /></span><h3>Another chapter awaits</h3><p>Add a book to our shelf</p><small>EPUB · up to 25 MB</small></button></div>}
      <div className="library-note"><Feather size={20} /><div><strong>More than reading together.</strong><span>Leave a thought in the margins. Save a word. Find a little of each other in every chapter.</span></div></div>
    </main>}

    {screen === 'waiting' && <main className="waiting-screen"><button className="text-button" onClick={() => page('shelf')}><ArrowLeft size={16} /> Back to our shelf</button><div className="waiting-card"><div className="two-readers"><Avatar person={me} online size="large" /><Heart size={23} /><Avatar person={partner} online={!!room.presence?.find(p => p.id === partner?.id)?.online} size="large" /></div><span className="eyebrow">A BOOK IS BETTER WITH YOU</span><h1>Your place is saved.</h1><p>Waiting for {partner?.name} to choose<br /><strong>{room.books.find(b => b.id === chosen)?.title}</strong>.</p><div className="waiting-indicator"><span className="pulse-dot" /> We’ll open it when you’re both ready.</div><button className="secondary" disabled={busy} onClick={() => openBook(chosen, 'solo')}><UserRound size={17} /> Read solo for now</button><small>Your solo progress is saved separately.</small></div></main>}

    {reading && book && passage && <>
      <div className="reading-topbar"><button className="mode-pill" onClick={() => setDialog({ type: 'reading-mode' })}>{mode === 'solo' ? <UserRound size={13} /> : <Users size={14} />}{mode === 'solo' ? 'Reading solo' : 'Reading together'}<span>⌄</span></button><div><button className="icon-button" aria-label="Table of contents" onClick={() => setDialog({ type: 'chapters' })}><List size={19} /></button><button className="icon-button" aria-label="Reading appearance" onClick={() => setDialog({ type: 'appearance' })}><Settings2 size={19} /></button></div></div>
      <div className="reading-scroll" ref={scrollRef} onScroll={() => setAnnotationBubble(null)} onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={() => { pointer.current = null; }}>
        <div className="reader-chapter"><span className="eyebrow">{book.author}</span><h2>{passage.chapter}</h2><div className="chapter-ornament">✳</div></div>
        <article ref={articleRef} className={`book-text font-${prefs.font}`} style={{ fontSize: `${prefs.size}px`, lineHeight: prefs.line }} onContextMenu={contextMenu} aria-label="Book passage">
          {annotatedParagraphs(passage.paragraphs, room.phrases, room.words, book.id, index, searchSpan(bookMatch?.key === readingKey ? bookMatch.match : null, index, passage.paragraphs.join(' ').length)).map((runs, p) => <p key={`${index}-${p}`}>{runs.map((run, r) => {
            if (!run.annotations.length) return <React.Fragment key={r}>{run.text}</React.Fragment>;
            const notes = run.annotations.filter(a => a.type === 'phrase'), word = run.annotations.find(a => a.type === 'word');
            const hit = run.annotations.some(a => a.type === 'search');
            if (!notes.length && !word) return <mark key={r} className="search-match" data-search-hit>{run.text}</mark>;
            return <mark key={r} role="button" tabIndex={0} className={`${notes.length ? `annotation ${notes[0].item.by}` : 'learned-word'}${hit ? ' search-match' : ''}`} data-search-hit={hit || undefined} title={notes.length ? `A note from ${room.profiles.find(v => v.id === notes[0].item.by)?.name}` : 'In our shared dictionary'} onClick={event => { if (window.getSelection()?.toString().trim()) return; notes.length ? showAnnotation(event, notes.map(n => n.item)) : setDefinition({ status: 'ready', entry: word.item, word: word.item.word, by: word.item.by }); }} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); notes.length ? showAnnotation(e, notes.map(n => n.item)) : setDefinition({ status: 'ready', entry: word.item, word: word.item.word, by: word.item.by }); } }}>{run.text}</mark>;
          })}</p>)}
        </article>
        <div className="passage-end"><span />❧<span /></div>
        {partnerPosition && <div className="partner-bookmark"><Bookmark size={14} /><span>{partner?.name} {partnerPosition.index === index ? 'is at this passage, too.' : partnerPosition.index > index ? `is ${partnerPosition.index - index} ${partnerPosition.index - index === 1 ? 'passage' : 'passages'} ahead. Little discoveries are waiting.` : `left a bookmark at passage ${partnerPosition.index + 1}.`}</span></div>}
        <p className="reading-hint">Tap the edges to turn · tap the center for controls · hold text to select</p>
      </div>
      <footer className="reading-footer"><button className="page-arrow" disabled={busy} onClick={() => turnPage(-1)} aria-label="Previous page"><ArrowLeft size={21} /><span>Previous</span></button><div className="reading-progress"><span>Passage <strong>{index + 1}</strong> of {book.total}<i>·</i>{pct(index, book.total)}%</span><div className="progress-track"><span style={{ width: `${pct(index, book.total)}%` }} /></div><small aria-live="polite">{pendingPage ? 'Saving…' : ''}</small></div><button className="page-arrow next" disabled={busy} aria-label="Next page" onClick={() => turnPage(1)}><span>Next</span><ArrowRight size={21} /></button></footer>
      {selection && !malayalamBubble && <div className="selection-toolbar" role="toolbar" aria-label="Selected text actions"><span>{selection.length > 28 ? selection.slice(0, 28) + '…' : selection}</span>{!/^\S+\s+\S+/.test(selection) && <button onPointerDown={e => e.preventDefault()} onClick={() => lookup(selection)}><BookA size={16} /> Define</button>}<button onPointerDown={e => e.preventDefault()} onClick={() => { setDialog({ type: 'phrase', text: selection, origin: { bookId: book.id, index, chapter: passage.chapter } }); setSelection(''); }}><PencilLine size={16} /> Save & leave a note</button><button onPointerDown={e => e.preventDefault()} onClick={addMalayalam}><Mic size={16} /> Add {VOICE_LANGUAGE.name} word</button><button aria-label="Dismiss selection" onClick={() => { setSelection(''); window.getSelection()?.removeAllRanges(); }}><X size={16} /></button></div>}
    </>}

    {screen === 'words' && <main className="library collection"><div className="section-heading"><div><span className="eyebrow">LITTLE DISCOVERIES, COLLECTED TOGETHER</span><h1>Our dictionary<span className="sage">.</span></h1><p>Every word either of you looks up finds a home here.</p></div><span className="collection-count">{room.words.length} words & counting</span></div><SearchBox value={search} onChange={setSearch} placeholder="Find a word we’ve learned…" />{room.words.length === 0 ? <EmptyState icon={BookA} title="A whole world of words awaits." text="Look up a word while reading. Its meaning and where you found it will be saved for both of you." /> : <div className="word-grid">{room.words.filter(w => `${w.word} ${w.meanings.map(m => m.definition).join(' ')}`.toLowerCase().includes(search.toLowerCase())).map(w => <div className="card-wrap" key={w.id}><button className="word-card" onClick={() => setDefinition({ status: 'ready', entry: w, word: w.word, by: w.by })}><div><h2>{w.word}</h2></div><span className="phonetic">{w.phonetic} <i>{w.meanings[0]?.part}</i></span><p>{w.meanings[0]?.definition || `A ${VOICE_LANGUAGE.name} word, in your own voice.`}</p>{room.voiceNotes?.some(v => v.targetType === 'word' && v.targetId === w.id) && <span className="voice-count"><Volume2 size={12} />Voice notes</span>}<footer><span>Found by {room.profiles.find(p => p.id === w.by)?.name}</span><ArrowRight size={15} /></footer></button><DeleteButton label={`Delete “${w.word}”`} onClick={() => setDialog({ type: 'delete-item', kind: 'word', item: w })} /></div>)}</div>}{room.words.length > 0 && !room.words.some(w => `${w.word} ${w.meanings.map(m => m.definition).join(' ')}`.toLowerCase().includes(search.toLowerCase())) && <EmptyState icon={Search} title="No words found." text="Try another word or clear your search." />}</main>}

    {screen === 'phrases' && <main className="library collection"><div className="section-heading"><div><span className="eyebrow">FOR THE LINES THAT STAY WITH US</span><h1>Between the lines<span className="sage">.</span></h1><p>Favorite passages, passing thoughts, and little notes for each other.</p></div><span className="collection-count">{room.phrases.length} saved {room.phrases.length === 1 ? 'phrase' : 'phrases'}</span></div><SearchBox value={search} onChange={setSearch} placeholder="Find a phrase, a thought, or a book…" />{room.phrases.length === 0 ? <EmptyState icon={Quote} title="Keep the words that move you." text="Select a passage in your book to save it. Add a thought, a feeling, or a little note for your person." /> : <div className="phrase-list">{room.phrases.filter(p => `${p.text} ${p.note} ${p.bookTitle}`.toLowerCase().includes(search.toLowerCase())).map(p => <div className="card-wrap" key={p.id}><PhraseCard phrase={p} voiceCount={room.voiceNotes?.filter(v => v.targetType === 'phrase' && v.targetId === p.id).length || 0} profiles={room.profiles} onClick={() => setDialog({ type: 'annotation', items: [p] })} /><DeleteButton label="Delete this saved phrase" onClick={() => setDialog({ type: 'delete-item', kind: 'phrase', item: p })} /></div>)}</div>}{room.phrases.length > 0 && !room.phrases.some(p => `${p.text} ${p.note} ${p.bookTitle}`.toLowerCase().includes(search.toLowerCase())) && <EmptyState icon={Search} title="No passages found." text="Try another phrase or clear your search." />}</main>}

    {!reading && <footer className="site-footer"><span>TogetherRead</span><span>Two readers. One little world. <Heart size={12} /></span><button onClick={() => setDialog({ type: 'profiles' })}>Our corner <Settings2 size={13} /></button></footer>}
    {uploading && <div className="upload-status" role="status"><LoaderCircle className="spin" size={18} /><div><strong>{uploading}</strong><span>This book will be available to both of you.</span></div></div>}
    {toast && <Toast text={toast} close={() => setToast('')} />}
    {definition && <DefinitionCard event={definition} profiles={room.profiles} close={() => { lookupAttempt.current++; setDefinition(null); }} retry={() => lookup(definition.word)}>{screen === 'words' && definition.entry?.id && <VoiceNotes key={definition.entry.id} targetType="word" targetId={definition.entry.id} notes={room.voiceNotes} profiles={room.profiles} persona={persona} refresh={refresh} />}{screen === 'reader' && definition.entry?.id && <VoicePlayback clips={(room.voiceNotes || []).filter(clip => clip.targetType === 'word' && clip.targetId === definition.entry.id)} profiles={room.profiles} />}</DefinitionCard>}
    {malayalamBubble && <MalayalamBubble {...malayalamBubble} onClose={closeMalayalam} onSaved={clip => { setMalayalamBubble(null); refresh().catch(() => {}); notify(clip.targetType === 'word' ? `${VOICE_LANGUAGE.name} recording saved to our dictionary.` : `${VOICE_LANGUAGE.name} recording saved with your phrase.`); }} />}
    {annotationBubble && <AnnotationBubble {...annotationBubble} voiceNotes={room.voiceNotes || []} profiles={room.profiles} persona={persona} onOutside={closeAnnotationBubble} onExpand={() => { setDialog({ type: 'annotation', items: annotationBubble.items }); setAnnotationBubble(null); }} onEdit={item => { setDialog({ type: 'edit-phrase', item }); setAnnotationBubble(null); }} />}

    {dialog && <Modal close={() => setDialog(null)} wide={dialog.type === 'chapters'}>
      {dialog.type === 'session-card' && <SessionCard session={dialog.session} profiles={room.profiles} close={() => setDialog(null)} />}
      {dialog.type === 'book' && <><span className="eyebrow">PICK UP A STORY</span><h2>{dialog.book.title}</h2><p className="muted">{dialog.book.author}</p>{dialog.book.categories?.length > 0 && <div className="book-tags">{dialog.book.categories.map(c => <span key={c}>{c}</span>)}</div>}{(dialog.book.notes || dialog.book.suggestedStarts?.length > 0) && <div className="book-recommendation">{dialog.book.suggestedStarts?.length > 0 && <strong>Try: {dialog.book.suggestedStarts.join(" · ")}</strong>}{dialog.book.notes}</div>}<div className="book-choice-progress"><Users size={18} /><div><strong>Your shared bookmark</strong><span>{room.positions[dialog.book.id]?.revision ? `Passage ${room.positions[dialog.book.id].index + 1} of ${dialog.book.total}` : 'A fresh beginning'}</span></div></div>{room.personalPositions?.[dialog.book.id]?.[partner?.id] && <p className="catchup-note"><Bookmark size={15} />{partner?.name} has reached passage {room.personalPositions[dialog.book.id][partner.id].index + 1}.</p>}<button className="primary full" onClick={() => chooseTogether(dialog.book.id)}><Users size={18} /> Read together</button><button className="secondary full" disabled={busy} onClick={() => openBook(dialog.book.id, 'solo')}><UserRound size={17} /> Read solo{room.personalPositions?.[dialog.book.id]?.[persona] ? ` · passage ${room.personalPositions[dialog.book.id][persona].index + 1}` : ''}</button><small className="modal-footnote">Solo reading keeps your own bookmark and all your shared notes.</small><a className="download-link" href={`/api/books/${dialog.book.id}?download`}><Download size={13} /> Download original EPUB</a>{dialog.book.sourceUrl && <a className="download-link" href={dialog.book.sourceUrl} target="_blank" rel="noreferrer">Edition from Standard Ebooks ↗</a>}</>}
      {dialog.type === 'reading-mode' && <><span className="eyebrow">YOUR READING ROOM</span><h2>A story, two ways.</h2><p className="muted">Read in step, or leave discoveries for each other.</p><button className="primary full" onClick={() => chooseTogether(book.id)}><Users size={18} /> Meet at our shared bookmark</button><button className="secondary full" onClick={() => openBook(book.id, 'solo')}><UserRound size={17} /> Continue with my solo bookmark</button><small className="modal-footnote">Reading together resumes your shared position. Each solo bookmark stays separate until you read together again.</small></>}
      {dialog.type === 'appearance' && <><span className="eyebrow">MAKE YOURSELF COMFORTABLE</span><h2>Your reading nook.</h2><p className="muted">These settings are just for you.</p><label className="setting-label">Text size <span>{prefs.size}px</span></label><div className="font-size-control"><button onClick={() => preference('size', Math.max(16, prefs.size - 1))} aria-label="Smaller text">A−</button><input aria-label="Text size" type="range" min="16" max="32" value={prefs.size} onChange={e => preference('size', Number(e.target.value))} /><button onClick={() => preference('size', Math.min(32, prefs.size + 1))} aria-label="Larger text">A+</button></div><label className="setting-label">Page color</label><div className="theme-options">{[['paper', 'Paper'], ['sepia', 'Warm'], ['night', 'Night']].map(([id, label]) => <button key={id} className={`${id} ${prefs.theme === id ? 'selected' : ''}`} onClick={() => preference('theme', id)}><span>Aa</span>{label}</button>)}</div><label className="setting-label">Typeface</label><div className="segmented">{[['serif', 'Bookish'], ['sans', 'Simple']].map(([id, label]) => <button key={id} className={prefs.font === id ? 'selected' : ''} onClick={() => preference('font', id)}>{label}</button>)}</div><label className="setting-label">Line spacing</label><div className="segmented">{[[1.6, 'Cozy'], [1.8, 'Comfortable'], [2, 'Airy']].map(([id, label]) => <button key={id} className={prefs.line === id ? 'selected' : ''} onClick={() => preference('line', id)}>{label}</button>)}</div></>}
      {dialog.type === 'profiles' && <Profiles profiles={room.profiles} persona={persona} onSave={async name => { acceptRoom(await request('/api/profile', { persona, name })); notify('Your name is saved.'); }} onSwitch={async () => { await beat(false); setPersona(null); saveLocal('bp-persona', null); setDialog(null); page('shelf'); }} onLogout={logout} />}
      {dialog.type === 'phrase' && <NoteEditor text={dialog.text} onSave={savePhrase} />}
      {dialog.type === 'edit-phrase' && <NoteEditor text={dialog.item.text} initial={dialog.item.note} onSave={note => savePhrase(note, dialog.item)} editing />}
      {dialog.type === 'annotation' && <><span className="eyebrow">A THOUGHT LEFT HERE</span>{dialog.items.map(p => <div key={p.id} className="annotation-detail"><blockquote>“{p.text}”</blockquote><div className="note-author"><Avatar person={room.profiles.find(v => v.id === p.by)} online /><span>{room.profiles.find(v => v.id === p.by)?.name}<small>{prettyDate(p.savedAt)} · {p.bookTitle}</small></span></div><p className="annotation-note">{p.note || 'A line worth keeping.'}</p><span className="annotation-source">{p.chapter} · passage {p.index + 1}</span><VoiceNotes targetType="phrase" targetId={p.id} notes={room.voiceNotes} profiles={room.profiles} persona={persona} refresh={refresh} />{p.by === persona && <div className="annotation-actions"><button className="text-button" onClick={() => setDialog({ type: 'edit-phrase', item: p })}><PencilLine size={14} /> Edit my note</button><button className="text-button" onClick={() => setDialog({ type: 'delete-phrase', item: p })}>Remove</button></div>}</div>)}</>}
      {dialog.type === 'delete-item' && <><h2>{dialog.kind === 'word' ? `Delete “${dialog.item.word}”?` : 'Delete this saved phrase?'}</h2><p className="muted">{dialog.kind === 'word' ? 'It will disappear from your shared dictionary and its underlines in the books' : 'It will disappear from Saved phrases and its highlight in the book'}, for both of you{room.voiceNotes?.some(v => v.targetType === dialog.kind && v.targetId === dialog.item.id) ? ', along with its voice notes' : ''}. This can’t be undone.</p><button className="primary full" onClick={async () => { try { await request(`/api/${dialog.kind === 'word' ? 'words' : 'phrases'}/${dialog.item.id}`, { persona }, 'DELETE'); if (dialog.kind === 'word' && definition?.entry?.id === dialog.item.id) setDefinition(null); await refresh(); setDialog(null); } catch (e) { notify(e.message); } }}>Delete</button><button className="secondary full" onClick={() => setDialog(null)}>Keep it</button></>}
      {dialog.type === 'delete-phrase' &&<><h2>Remove this saved passage?</h2><p className="muted">Its highlight, note, and attached voice recordings will also disappear.</p><button className="primary full" onClick={async () => { try { await request(`/api/phrases/${dialog.item.id}`, { persona }, 'DELETE'); await refresh(); setDialog(null); } catch (e) { notify(e.message); } }}>Remove passage</button><button className="secondary full" onClick={() => setDialog({ type: 'annotation', items: [dialog.item] })}>Keep it</button></>}
      {dialog.type === 'chapters' && <BookContents book={book} index={index} mode={mode} history={jumpHistories[readingKey]} busy={busy || !!pendingPage} onJump={jumpTo} onHistory={action => jumpTo(null, action)} />}
    </Modal>}
  </div>;
}

function Brand({ compact }) { return <div className={`brand ${compact ? 'compact' : ''}`}><span className="brand-icon"><BookOpen size={24} strokeWidth={1.5} /><Heart size={8} className="brand-heart" /></span><span>TogetherRead<span className="brand-dot">.</span></span></div>; }
function Avatar({ person, online, activity, size }) { return <span className={`avatar ${person?.id || 'reader1'} ${activity || (online ? 'reading' : 'away')} ${size || ''}`}><span>{person?.name?.slice(0, 1).toUpperCase() || '?'}</span><i /></span>; }
function Toast({ text, close }) { return <div className="toast" role="status"><span>{text}</span><button onClick={close} aria-label="Close message"><X size={16} /></button></div>; }
function SearchBox({ value, onChange, placeholder }) { return <label className="search"><Search size={18} /><input value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} />{value && <button onClick={() => onChange('')} aria-label="Clear search"><X size={16} /></button>}</label>; }
function EmptyState({ icon: Icon, title, text }) { return <div className="empty-state"><span><Icon size={31} strokeWidth={1.3} /></span><h2>{title}</h2><p>{text}</p></div>; }

function LockScreen({ onLogin }) {
  const [password, setPassword] = useState(''), [show, setShow] = useState(false), [error, setError] = useState(''), [loading, setLoading] = useState(false);
  return <main className="lock-screen"><div className="lock-header"><Brand /><span>A PRIVATE READING ROOM FOR TWO</span></div><div className="lock-layout"><section className="lock-story"><span className="eyebrow">SOMEWHERE, BETWEEN THE PAGES</span><h1>A little closer.<br />One page at a time<span className="sage">.</span></h1><p>Different places. The same story.<br />A quiet corner of the world, just for the two of you.</p><BookIllustration large /><div className="lock-caption"><span /><Heart size={13} /><span /></div><small>For the words we share, and the ones we leave each other.</small></section><section className="lock-form-panel"><div className="lock-symbol"><LockKeyhole size={22} strokeWidth={1.5} /></div><span className="eyebrow">WELCOME TO OUR LITTLE WORLD</span><h2>Come on in.</h2><p>Your book—and your person—are waiting.</p><form onSubmit={async e => { e.preventDefault(); setLoading(true); setError(''); try { await onLogin(password); } catch (e) { setError(e.message); } finally { setLoading(false); } }}><label htmlFor="password">Our shared password</label><div className={`password-input ${error ? 'invalid' : ''}`}><input id="password" type={show ? 'text' : 'password'} value={password} onChange={e => setPassword(e.target.value)} autoComplete="current-password" placeholder="A little secret, just for us" required autoFocus /><button type="button" onClick={() => setShow(!show)} aria-label={show ? 'Hide password' : 'Show password'}>{show ? <EyeOff size={18} /> : <Eye size={18} />}</button></div>{error && <p className="form-error" role="alert">{error}</p>}<button className="primary full" type="submit" disabled={loading || !password}>{loading ? <LoaderCircle size={18} className="spin" /> : <>Open our reading room <ArrowRight size={18} /></>}</button></form><div className="lock-privacy"><LockKeyhole size={12} /><span>A shared shelf. A space for just us.</span></div></section></div><footer className="lock-footer">Good stories bring us together.</footer></main>;
}

function BookIllustration({ large }) { return <svg className={`book-illustration ${large ? 'large' : ''}`} width="290" height="160" viewBox="0 0 290 160" fill="none" aria-hidden="true"><ellipse cx="145" cy="144" rx="105" ry="9" fill="#e8e6db" /><path d="M45 120L238 113L245 132L54 141Z" fill="#c59076" /><path d="M54 124L237 119L239 127L56 135Z" fill="#f9f2dc" /><path d="M45 120L53 141" stroke="#a77964" strokeWidth="2" /><path d="M65 99L224 103L220 119L61 115Z" fill="#869179" /><path d="M69 104L219 108L217 115L66 111Z" fill="#f8f2df" /><path d="M65 99L61 115" stroke="#637156" strokeWidth="2" /><path d="M61 52Q105 39 145 68Q181 42 230 51L222 102Q179 95 145 116Q111 96 67 103Z" fill="#d2b989" stroke="#a59066" strokeWidth="1.5" /><path d="M66 49Q107 40 145 65Q184 41 224 49L217 96Q177 92 145 110Q110 92 72 98Z" fill="#fffdf0" /><path d="M145 65V110" stroke="#d4c9ae" /><path d="M78 59Q111 54 136 73M79 68Q109 64 135 82M81 78Q110 75 136 91M157 74Q184 56 211 59M156 83Q185 66 209 68M155 92Q183 78 207 79" stroke="#d9d3bf" strokeWidth="2" strokeLinecap="round" /><path d="M183 54L181 82L190 78L196 83L198 50" fill="#a8ae91" /><path d="M139 22C126 9 116 25 139 38C163 25 152 9 139 22Z" fill="#c48a78" /><path d="M53 39V49M48 44H58M241 25V37M235 31H247M32 81V87M29 84H35" stroke="#a4ac93" strokeWidth="1.5" strokeLinecap="round" /><circle cx="214" cy="26" r="2" fill="#c5ad7d" /><circle cx="87" cy="22" r="2" fill="#c5ad7d" /><path d="M243 91Q256 72 251 62M248 77Q239 74 242 68M251 70Q261 69 261 62" stroke="#889575" strokeWidth="2" strokeLinecap="round" /></svg>; }

function BookCard({ book, color, room, persona, onClick }) {
  const shared = room.positions[book.id], mine = room.personalPositions?.[book.id]?.[persona], other = room.profiles.find(p => p.id !== persona), theirs = room.personalPositions?.[book.id]?.[other?.id];
  return <button className="book-card" onClick={onClick}><div className={`book-cover cover-${color}`}><span className="cover-line" /><span className="cover-top">OUR SHARED STORIES</span><BookOpen className="cover-mark" size={25} strokeWidth={1} /><h2>{book.title}</h2><div className="cover-flourish">❧</div><span className="cover-author">{book.author}</span><span className="cover-spine" /></div><div className="book-info"><h3>{book.title}</h3><p>{book.author}</p><div className="book-progress"><span>{shared?.revision ? `${pct(shared.index, book.total)}% together` : 'A new beginning'}</span><ArrowRight size={16} /></div><div className="progress-track"><span style={{ width: `${shared?.revision ? pct(shared.index, book.total) : 0}%` }} /></div>{theirs && <small className="book-partner"><Bookmark size={11} />{other.name} · passage {theirs.index + 1}</small>}</div></button>;
}

function DeleteButton({ label, onClick }) { return <button type="button" className="card-delete" aria-label={label} title={label} onClick={onClick}><Trash2 size={15} strokeWidth={1.6} /></button>; }

function PhraseCard({ phrase, profiles, onClick, voiceCount }) { return <button className={`phrase-card ${phrase.by}`} onClick={onClick}><Quote size={24} strokeWidth={1.3} /><blockquote>{phrase.text}</blockquote>{phrase.note && <p className="phrase-note">{phrase.note}</p>}{voiceCount > 0 && <span className="voice-count"><Volume2 size={12} />{voiceCount} voice {voiceCount === 1 ? 'note' : 'notes'}</span>}<footer><div><strong>{phrase.bookTitle}</strong><span>{phrase.chapter}</span></div><span>{profiles.find(p => p.id === phrase.by)?.name} · {prettyDate(phrase.savedAt)}</span></footer></button>; }

function Modal({ children, close, wide }) {
  const ref = useRef();
  useEffect(() => {
    const previous = document.activeElement;
    ref.current?.focus();
    const key = e => {
      if (e.key === 'Escape') close();
      if (e.key === 'Tab') {
        const focusables = [...ref.current.querySelectorAll('button,a,input,textarea,select,[tabindex="0"]')].filter(e => !e.disabled);
        const first = focusables[0], last = focusables.at(-1);
        if (e.shiftKey && (document.activeElement === first || document.activeElement === ref.current)) { e.preventDefault(); last?.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
      }
    };
    document.addEventListener('keydown', key); return () => { document.removeEventListener('keydown', key); previous?.focus?.(); };
  }, []);
  return <div className="modal-backdrop" onPointerDown={e => { if (e.target === e.currentTarget) close(); }}><section ref={ref} tabIndex={-1} className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label="Reading room panel"><button className="modal-close icon-button" onClick={close} aria-label="Close panel"><X size={20} /></button>{children}</section></div>;
}

function DefinitionCard({ event, profiles, close, retry, children }) {
  const entry = event.entry;
  return <aside className="definition-card" aria-label="Word definition" aria-live="polite">
    <div className="definition-top"><span><BookA size={14} />{event.by ? `${profiles.find(p => p.id === event.by)?.name || 'Someone'} looked up` : 'Our dictionary'}</span><button className="icon-button" onClick={close} aria-label="Close definition"><X size={17} /></button></div>
    <h2>{event.word || entry?.word}</h2>
    {event.status === 'loading' ? <p className="definition-loading"><LoaderCircle className="spin" size={15} />Finding its meaning…</p> : event.status === 'error' ? <p className="form-error">{event.message}</p> : <>
      {entry?.lemma && entry.lemma !== entry.word && <span className="phonetic">From <em>{entry.lemma}</em></span>}
      {entry?.phonetic && <span className="phonetic">{entry.phonetic}</span>}
      <div className="definition-meanings">{entry?.meanings.length === 0 && <p>A {VOICE_LANGUAGE.name} word, saved in your own voice.</p>}{entry?.meanings.map((m, i) => <div key={i}><span className="part-of-speech">{m.part}</span><p>{m.definition}</p>{m.example && <blockquote>“{m.example}”</blockquote>}</div>)}</div>
      {event.saveState === 'error' ? <div className="definition-save-error"><p>{event.message}</p><button className="text-button" onClick={retry}>Try saving again</button></div> : <div className="definition-saved">{event.saveState === 'saving' ? <><LoaderCircle className="spin" size={14} /> Saving to our dictionary…</> : <><Check size={14} /> In our shared dictionary</>}</div>}
      <a href={entry?.sourceUrl} target="_blank" rel="noreferrer" className="definition-source">{entry?.source || 'Saved definition'} ↗</a>
      {entry?.dictionaryVersion && <a href="/dictionary-license" target="_blank" rel="noreferrer" className="definition-source">Downloaded dictionary · license</a>}
    </>}
    {children}
  </aside>;
}

function NoteEditor({ text, initial = '', onSave, editing }) {
  const [note, setNote] = useState(initial), [listening, setListening] = useState(false), [hint, setHint] = useState(''), [saving, setSaving] = useState(false), [error, setError] = useState('');
  const input = useRef(), recognition = useRef();
  useEffect(() => () => recognition.current?.abort(), []);
  function dictate() {
    if (listening) { recognition.current?.stop(); return; }
    const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Speech) { input.current.focus(); setHint('Use the microphone on your phone’s keyboard, or turn on macOS Dictation in System Settings → Keyboard and use its shortcut here. You can also type.'); return; }
    const service = new Speech(); recognition.current = service;
    service.continuous = true; service.interimResults = false; service.lang = navigator.language || 'en-US';
    service.onstart = () => { setListening(true); setHint('Listening… Speak your note, then tap Stop.'); };
    service.onresult = e => { let words = ''; for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) words += e.results[i][0].transcript + ' '; setNote(old => (old + (old ? ' ' : '') + words.trim()).slice(0, 4000)); };
    service.onerror = e => { setListening(false); setHint(e.error === 'not-allowed' ? 'Microphone access wasn’t granted. You can use your keyboard’s dictation or type your note instead.' : 'Browser dictation isn’t available right now. Try your keyboard’s microphone or macOS Dictation, or type your note.'); };
    service.onend = () => { setListening(false); setHint(old => old.startsWith('Listening') ? 'Your words are now text. Make any edits before saving.' : old); };
    try { service.start(); } catch { setHint('Use your device’s keyboard dictation here, or type your note.'); }
  }
  return <><span className="eyebrow">LEAVE A LITTLE OF YOURSELF HERE</span><h2>{editing ? 'A second thought.' : 'Worth keeping.'}</h2><blockquote className="selected-quote">“{text}”</blockquote><label className="note-label" htmlFor="phrase-note">A thought, or a note for your person <span>optional</span></label><textarea id="phrase-note" ref={input} rows={4} maxLength={4000} placeholder="This made me think of you…" value={note} onChange={e => setNote(e.target.value)} /><div className="dictation-row"><button className={`text-button ${listening ? 'listening' : ''}`} onClick={dictate}>{listening ? <MicOff size={16} /> : <Mic size={16} />}{listening ? 'Stop dictation' : 'Speak your note'}</button><span>Text only, no audio saved</span></div>{hint && <p className="dictation-hint" role="status">{hint}</p>}{error && <p className="form-error" role="alert">{error}</p>}<button className="primary full" disabled={saving || listening} onClick={async () => { setSaving(true); setError(''); try { await onSave(note); } catch (e) { setError(e.message); } finally { setSaving(false); } }}>{saving ? <LoaderCircle className="spin" size={17} /> : <Bookmark size={17} />}{editing ? 'Save my note' : 'Save passage & note'}</button><small className="modal-footnote">A faint highlight will keep this thought in the book for both of you.</small></>;
}

function Profiles({ profiles, persona, onSave, onSwitch, onLogout }) {
  const me = profiles.find(p => p.id === persona);
  const [name, setName] = useState(me.name), [saving, setSaving] = useState(false), [error, setError] = useState('');
  return <><span className="eyebrow">TWO PLACES AT THE TABLE</span><h2>Our corner.</h2><div className="profile-summary"><Avatar person={me} online size="large" /><div><strong>You’re reading as {me.name}</strong><span>This device remembers your seat.</span></div></div><form onSubmit={async e => { e.preventDefault(); setSaving(true); try { await onSave(name); } catch (e) { setError(e.message); } finally { setSaving(false); } }}><label className="setting-label" htmlFor="reader-name">Your name</label><div className="name-input"><input id="reader-name" value={name} maxLength={30} onChange={e => setName(e.target.value)} required /><button className="primary" disabled={saving}>Save</button></div></form>{error && <p className="form-error">{error}</p>}<div className="profile-actions"><button className="text-button" onClick={onSwitch}><Users size={16} /> Switch reader on this device</button><button className="text-button" onClick={onLogout}><LogOut size={16} /> Lock our reading room</button></div></>;
}

createRoot(document.getElementById('root')).render(<App />);
