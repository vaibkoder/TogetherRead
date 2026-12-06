import html from '../work-assets/index.html';
import clientJs from '../work-assets/app.js';
import clientCss from '../work-assets/app.css';
import dictionaryManifest from './dictionary-manifest.json';
import dictionaryLicense from './wordnet-license.txt';
import { DICTIONARY_VERSION, findDefinition, normalizeWord } from './dictionary.js';
import { cleanCategories } from './library.js';
import { SESSION_IDLE_MS, startSession, finishSession, expireSessions, tickSession, visitPassage, sessionActivity } from './sessions.js';
import { audioContentType, audioRange, MAX_AUDIO_BYTES } from './voice.js';
import { VOICE_LANGUAGE } from './voice-language.js';

const encoder = new TextEncoder();
const ROOM_KEY = 'room/v1.json';
// Browsers cap persistent cookies at roughly 400 days. Refresh the cookie during
// use; the signed device credential itself has no automatic sign-out deadline.
const REMEMBER_SECONDS = 400 * 86400;
const RENEW_AFTER_MS = 86400000;
export const blankRoom = () => ({
  version: 0, profiles: [{ id: 'reader1', name: 'Reader 1' }, { id: 'reader2', name: 'Reader 2' }],
  books: [], words: [], phrases: [], positions: {}, personalPositions: {}, activeBook: null, event: null,
});
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
const json = (data, status = 200, headers = {}) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
const validPersona = p => ['reader1', 'reader2'].includes(p);
const now = () => Date.now();
const clean = (v, limit = 200) => typeof v === 'string' ? v.trim().slice(0, limit) : '';
const active = p => !!p?.visible && now() - p.lastSeen < 18000;
const dictionaryCaches = new WeakMap();
const countCaches = new WeakMap();

function passageWordCounts(passages) { return passages.map(p => p.paragraphs.reduce((n, text) => n + (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu)?.length || 0), 0)); }
async function bookWordCounts(bucket, bookId) {
  let cache = countCaches.get(bucket);
  if (!cache) { cache = new Map(); countCaches.set(bucket, cache); }
  if (cache.has(bookId)) return cache.get(bookId);
  const stored = await bucket.get(`books/${bookId}.counts.json`);
  let counts;
  if (stored) counts = await stored.json();
  else {
    const book = await bucket.get(`books/${bookId}.json`);
    if (!book) fail('Book not found.', 404);
    counts = passageWordCounts((await book.json()).passages);
    await bucket.put(`books/${bookId}.counts.json`, JSON.stringify(counts));
  }
  cache.set(bookId, counts); if (cache.size > 6) cache.delete(cache.keys().next().value);
  return counts;
}

async function storedDictionaryShard(bucket, key) {
  let cache = dictionaryCaches.get(bucket);
  if (!cache) { cache = new Map(); dictionaryCaches.set(bucket, cache); }
  if (cache.has(key)) return cache.get(key);
  const object = await bucket.get(`dictionary/${DICTIONARY_VERSION}/${key}.json`);
  if (!object) fail('The downloaded dictionary is being prepared. Please try again shortly.', 503);
  const shard = await object.json();
  cache.set(key, shard);
  if (cache.size > 8) cache.delete(cache.keys().next().value);
  return shard;
}

export async function readRoom(bucket) {
  const obj = await bucket.get(ROOM_KEY);
  return obj ? obj.json() : blankRoom();
}

// R2 conditional writes serialize updates from the two readers without losing either edit.
export async function mutateRoom(bucket, change) {
  for (let attempt = 0; attempt < 10; attempt++) {
    const old = await bucket.get(ROOM_KEY);
    const room = old ? await old.json() : blankRoom();
    const result = await change(room);
    room.version++;
    const stored = await bucket.put(ROOM_KEY, JSON.stringify(room), {
      onlyIf: old ? { etagMatches: old.etag } : { etagDoesNotMatch: '*' },
      httpMetadata: { contentType: 'application/json' },
    });
    if (stored) return { room, result };
  }
  fail('A change is still syncing. Please try again.', 409);
}

async function presence(bucket) {
  return Promise.all(['reader1', 'reader2'].map(async id => {
    const obj = await bucket.get(`presence/${id}.json`);
    const p = obj ? await obj.json() : { id, visible: false, lastSeen: 0 };
    const online = active(p);
    return { ...p, online, activity: !online ? 'away' : p.screen === 'reader' && p.bookId ? 'reading' : 'around' };
  }));
}

async function hmac(value, password) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return Array.from(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(value)))).map(v => v.toString(16).padStart(2, '0')).join('');
}

function equal(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function rememberedCookie(env) {
  const payload = `v2.${now()}.${crypto.randomUUID()}`;
  const signature = await hmac(payload, env.APP_PASSWORD);
  const expires = new Date(now() + REMEMBER_SECONDS * 1000).toUTCString();
  return `bp_session=${payload}.${signature}; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=${REMEMBER_SECONDS}; Expires=${expires}`;
}

async function getSession(request, env) {
  if (!env.APP_PASSWORD) return null;
  const token = request.headers.get('Cookie')?.match(/(?:^|;\s*)bp_session=([^;]+)/)?.[1];
  if (!token) return null;
  const parts = token.split('.');
  if (parts[0] === 'v2') {
    const [, issuedAt, nonce, signature] = parts;
    if (parts.length !== 4 || !/^\d+$/.test(issuedAt) || !Number.isSafeInteger(Number(issuedAt)) || Number(issuedAt) > now() + 300000 || !/^[a-f0-9-]{36}$/.test(nonce || '') || !/^[a-f0-9]{64}$/.test(signature || '')) return null;
    if (!equal(signature, await hmac(`v2.${issuedAt}.${nonce}`, env.APP_PASSWORD))) return null;
    return { renew: now() - Number(issuedAt) >= RENEW_AFTER_MS };
  }
  // Upgrade existing, unexpired logins without asking for the password again.
  const [expiry, nonce, signature] = parts;
  if (parts.length !== 3 || !/^\d+$/.test(expiry) || !nonce || !signature || Number(expiry) < now()) return null;
  if (!equal(signature, await hmac(`${expiry}.${nonce}`, env.APP_PASSWORD))) return null;
  return { renew: true };
}

async function body(request, limit = 100000) {
  const text = await request.text();
  if (text.length > limit) fail('That request is too large.', 413);
  try { return JSON.parse(text); } catch { fail('Please try that again.'); }
}

async function login(request, env) {
  if (!env.APP_PASSWORD) fail('The reading room password has not been configured.', 503);
  const ip = request.headers.get('CF-Connecting-IP') || 'local';
  const key = `attempts/${await hmac(ip, env.APP_PASSWORD)}.json`;
  const previous = await env.BUCKET.get(key);
  let attempts = previous ? await previous.json() : { count: 0, until: now() + 15 * 60000 };
  if (attempts.until < now()) attempts = { count: 0, until: now() + 15 * 60000 };
  if (attempts.count >= 10) fail('A few too many tries. Come back in 15 minutes.', 429);
  const data = await body(request, 1000);
  if (!equal(await hmac(String(data.password), env.APP_PASSWORD), await hmac(env.APP_PASSWORD, env.APP_PASSWORD))) {
    attempts.count++;
    await env.BUCKET.put(key, JSON.stringify(attempts));
    fail('That password doesn’t look right. Try once more.', 401);
  }
  await env.BUCKET.delete(key);
  return json({ ok: true }, 200, { 'Set-Cookie': await rememberedCookie(env) });
}

async function state(env) {
  let [room, people] = await Promise.all([readRoom(env.BUCKET), presence(env.BUCKET)]);
  if (room.sessions?.some(s => !s.endedAt && now() - s.lastActiveAt >= SESSION_IDLE_MS)) room = (await mutateRoom(env.BUCKET, r => expireSessions(r, now()))).room;
  return json({ ...room, presence: people });
}

async function heartbeat(request, env) {
  const data = await body(request, 2000);
  if (!validPersona(data.persona)) fail('Choose your reader first.');
  await env.BUCKET.put(`presence/${data.persona}.json`, JSON.stringify({
    id: data.persona, visible: data.visible === true, lastSeen: now(),
    bookId: clean(data.bookId, 50) || null, screen: clean(data.screen, 30), mode: data.mode === 'solo' ? 'solo' : 'together',
  }));
  const people = await presence(env.BUCKET);
  if (data.sessionId) await mutateRoom(env.BUCKET, room => tickSession(room, data, people, now()));
  if (people.every(p => active(p) && p.mode !== 'solo') && people[0].bookId && people[0].bookId === people[1].bookId) {
    const room = await readRoom(env.BUCKET);
    const id = people[0].bookId;
    if (room.activeBook !== id && room.books.some(b => b.id === id)) {
      await mutateRoom(env.BUCKET, r => { r.activeBook = id; });
    }
  }
  return state(env);
}

async function upload(request, env) {
  if (Number(request.headers.get('content-length') || 0) > 55 * 1024 * 1024) fail('Please choose an EPUB smaller than 25 MB.', 413);
  const form = await request.formData();
  const file = form.get('epub');
  if (!file || typeof file === 'string' || !file.name.toLowerCase().endsWith('.epub') || file.size > 25 * 1024 * 1024) fail('Choose an EPUB file under 25 MB.');
  const raw = form.get('content');
  if (typeof raw !== 'string' || raw.length > 20 * 1024 * 1024) fail('This book is too large to import.', 413);
  let content;
  try { content = JSON.parse(raw); } catch { fail('We couldn’t read this EPUB.'); }
  if (!Array.isArray(content.passages) || !content.passages.length || content.passages.length > 30000) fail('This EPUB has no readable passages.');
  const passages = content.passages.map(p => ({ chapter: clean(p.chapter, 250), paragraphs: Array.isArray(p.paragraphs) ? p.paragraphs.map(t => clean(t, 10000)).filter(Boolean).slice(0, 100) : [] }));
  if (passages.some(p => !p.paragraphs.length)) fail('Some of this book could not be read.');
  const bytes = await file.arrayBuffer();
  const magic = new Uint8Array(bytes);
  if (magic[0] !== 0x50 || magic[1] !== 0x4b) fail('That doesn’t appear to be a valid EPUB.');
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))).map(x => x.toString(16).padStart(2, '0')).join('');
  const id = digest.slice(0, 24);
  const book = { id, title: clean(content.title, 250) || file.name.replace(/\.epub$/i, ''), author: clean(content.author, 250) || 'Unknown author', total: passages.length, addedAt: now(), size: file.size,
    categories: cleanCategories(content.categories), suggestedStarts: Array.isArray(content.suggestedStarts) ? content.suggestedStarts.map(v => clean(v, 200)).filter(Boolean).slice(0, 8) : [],
    notes: clean(content.notes, 1000), sourceUrl: /^https:\/\//.test(content.sourceUrl || '') ? clean(content.sourceUrl, 500) : '',
    readingEase: Number.isFinite(content.readingEase) ? Math.max(0, Math.min(100, content.readingEase)) : null,
  };
  await env.BUCKET.put(`books/${id}.epub`, bytes, { httpMetadata: { contentType: 'application/epub+zip' } });
  await env.BUCKET.put(`books/${id}.json`, JSON.stringify({ ...book, passages }), { httpMetadata: { contentType: 'application/json' } });
  await env.BUCKET.put(`books/${id}.counts.json`, JSON.stringify(passageWordCounts(passages)));
  await mutateRoom(env.BUCKET, room => {
    const existing = room.books.find(b => b.id === id);
    if (!existing) room.books.unshift(book);
    else if (book.categories.length) Object.assign(existing, { categories: book.categories, suggestedStarts: book.suggestedStarts, notes: book.notes, sourceUrl: book.sourceUrl, readingEase: book.readingEase });
    if (!room.positions[id]) room.positions[id] = { index: 0, revision: 0 };
  });
  return json({ book });
}

async function navigate(request, env) {
  const data = await body(request);
  if (!validPersona(data.persona)) fail('Choose your reader first.');
  const counts = await bookWordCounts(env.BUCKET, clean(data.bookId, 50));
  const { room } = await mutateRoom(env.BUCKET, room => {
    const book = room.books.find(b => b.id === data.bookId);
    if (!book || (data.mode !== 'solo' && room.activeBook !== data.bookId)) fail('Choose this book together first.', 409);
    room.personalPositions ||= {};
    room.personalPositions[book.id] ||= {};
    const pos = data.mode === 'solo' ? (room.personalPositions[book.id][data.persona] || { index: 0, revision: 0 }) : (room.positions[book.id] || { index: 0, revision: 0 });
    if (data.revision !== pos.revision) fail('Your partner just turned the page. You’re catching up.', 409);
    const index = Number.isInteger(data.index) ? data.index : pos.index + (data.direction === -1 ? -1 : 1);
    const next = { index: Math.max(0, Math.min(book.total - 1, index)), revision: pos.revision + 1, by: data.persona, at: now() };
    if (data.mode === 'solo') room.personalPositions[book.id][data.persona] = next;
    else {
      room.positions[book.id] = next;
      for (const p of ['reader1', 'reader2']) room.personalPositions[book.id][p] = { ...next, revision: (room.personalPositions[book.id][p]?.revision || 0) + 1 };
    }
    visitPassage(room, { bookId: book.id, persona: data.persona, mode: data.mode === 'solo' ? 'solo' : 'together', index: next.index, words: counts[next.index] || 0 }, now());
  });
  return json(room);
}

async function define(request, env) {
  const data = await body(request);
  const word = normalizeWord(clean(data.word, 65));
  if (!validPersona(data.persona) || !/^[\p{L}][\p{L}'’-]{0,63}$/u.test(word)) fail('Select a single word to look up.');
  const eventId = crypto.randomUUID();
  await mutateRoom(env.BUCKET, room => { room.event = { id: eventId, type: 'definition', word, by: data.persona, status: 'loading', at: now() }; });
  let entry;
  try {
    const room = await readRoom(env.BUCKET);
    const existing = room.words.find(w => w.word === word);
    const definition = await findDefinition(word, key => storedDictionaryShard(env.BUCKET, key));
    if (!definition && !existing) fail('This word isn’t in the downloaded dictionary. Try its base form.', 404);
    entry = existing ? { ...existing, ...(definition || {}) } : { ...definition, id: crypto.randomUUID(), savedAt: now(), by: data.persona, bookId: clean(data.bookId, 50), context: clean(data.context, 1000), count: 0 };
    const result = await mutateRoom(env.BUCKET, room => {
      const current = room.words.find(w => w.word === word);
      if (current) { if (definition) Object.assign(current, definition); current.count++; current.lastLookedUpAt = now(); entry = current; }
      else { entry.count = 1; room.words.unshift(entry); }
      entry.occurrences ||= [];
      const occurrence = { bookId: clean(data.bookId, 50), index: Number.isInteger(data.index) ? data.index : 0, by: data.persona, at: now() };
      if (!entry.occurrences.some(o => o.bookId === occurrence.bookId && o.index === occurrence.index && o.by === occurrence.by)) entry.occurrences.push(occurrence);
      sessionActivity(room, data.persona, occurrence.bookId, 'wordsDefined');
      if (room.event?.id === eventId) room.event = { id: eventId, type: 'definition', word, by: data.persona, status: 'ready', entry, at: now() };
    });
    return json({ entry, event: result.room.event });
  } catch (error) {
    await mutateRoom(env.BUCKET, room => { if (room.event?.id === eventId) room.event = { ...room.event, status: 'error', message: error.status ? error.message : 'The dictionary is taking a moment. Please try again.', at: now() }; });
    throw error.status ? error : Object.assign(new Error('The dictionary is taking a moment. Please try again.'), { status: 502 });
  }
}

async function phrase(request, env) {
  const data = await body(request);
  if (!validPersona(data.persona)) fail('Choose your reader first.');
  const text = clean(data.text, 6000);
  if (!text) fail('Select a passage first.');
  const { result } = await mutateRoom(env.BUCKET, room => {
    const book = room.books.find(b => b.id === data.bookId);
    if (!book) fail('This book is no longer on the shelf.', 404);
    const item = { id: crypto.randomUUID(), text, note: clean(data.note, 4000), by: data.persona, bookId: book.id, bookTitle: book.title, chapter: clean(data.chapter, 250), index: Number.isInteger(data.index) ? data.index : 0, savedAt: now() };
    room.phrases.unshift(item);
    sessionActivity(room, data.persona, book.id, 'phrasesSaved');
    return item;
  });
  return json({ phrase: result });
}

function voiceTarget(room, type, id) {
  return (type === 'word' ? room.words : type === 'phrase' ? room.phrases : []).find(item => item.id === id);
}

async function saveVoice(request, env, fromSelection = false) {
  if (Number(request.headers.get('Content-Length') || 0) > MAX_AUDIO_BYTES + 65536) fail('Choose an audio file under 10 MB.', 413);
  const form = await request.formData(), file = form.get('audio');
  const persona = form.get('persona'), targetType = form.get('targetType'), targetId = clean(form.get('targetId'), 100), id = clean(form.get('id'), 50);
  if (!validPersona(persona)) fail('Choose your reader first.');
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id)) fail('Please reopen this recording and try again.');
  if (!fromSelection && !['word', 'phrase'].includes(targetType)) fail('Choose a saved word or phrase first.');
  if (!file || typeof file === 'string' || !file.size || file.size > MAX_AUDIO_BYTES) fail('Choose an audio file under 10 MB.', 413);
  const bytes = await file.arrayBuffer(), contentType = audioContentType(new Uint8Array(bytes));
  if (!contentType) fail('Choose an M4A, MP3, WAV, WebM, or Ogg audio recording.');
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))).map(v => v.toString(16).padStart(2, '0')).join('');
  let selection, definition;
  if (fromSelection) {
    const text = clean(form.get('text'), 6000), bookId = clean(form.get('bookId'), 50), index = Number(form.get('index'));
    if (!text || !/^[a-f0-9]{24}$/.test(bookId) || !Number.isInteger(index) || index < 0) fail('Select a word or phrase in your book first.');
    const stored = await env.BUCKET.get(`books/${bookId}.json`);
    if (!stored) fail('This book is no longer on the shelf.', 404);
    const content = await stored.json(), passage = content.passages[index];
    const normalize = value => value.replace(/\s+/g, ' ').trim();
    if (!passage || !normalize(passage.paragraphs.join(' ')).includes(normalize(text))) fail('This selection could not be found in its original passage. Please select it again.');
    const word = normalizeWord(text);
    selection = { text, bookId, index, chapter: passage.chapter, word: word && !/\s/.test(word) && word.length <= 80 ? word : null };
    // A voice-only word is still useful if this word is absent from WordNet.
    if (selection.word) definition = await findDefinition(selection.word, key => storedDictionaryShard(env.BUCKET, key)).catch(() => null);
  }
  const check = room => {
    if (selection ? !room.books.some(book => book.id === selection.bookId) : !voiceTarget(room, targetType, targetId)) fail('This saved word or phrase is no longer in your library.', 404);
    const existing = room.voiceNotes?.find(clip => clip.id === id);
    const sameTarget = existing && (selection ? existing.selection?.bookId === selection.bookId && existing.selection?.index === selection.index && existing.selection?.text === selection.text : existing.targetType === targetType && existing.targetId === targetId);
    if (existing && (existing.by !== persona || !sameTarget || existing.digest !== digest)) fail('This recording was already saved. Reopen the item to add another.', 409);
    return existing;
  };
  const existing = check(await readRoom(env.BUCKET));
  if (existing) return json({ clip: existing });
  const storageKey = `voice/${crypto.randomUUID()}`;
  const duration = Number(form.get('duration'));
  const clip = { id, targetType, targetId, by: persona, label: clean(form.get('label'), 100), duration: Number.isFinite(duration) && duration > 0 && duration <= 86400 ? duration : null, createdAt: now(), bytes: file.size, contentType, digest, storageKey };
  await env.BUCKET.put(storageKey, bytes, { httpMetadata: { contentType } });
  try {
    const { result } = await mutateRoom(env.BUCKET, room => {
      const existing = check(room); if (existing) return existing;
      let savedClip = clip;
      if (selection) {
        let target;
        if (selection.word) {
          target = room.words.find(item => item.word === selection.word);
          if (!target) {
            target = { ...(definition || { word: selection.word, meanings: [], source: `${VOICE_LANGUAGE.name} voice note` }), id: crypto.randomUUID(), savedAt: now(), by: persona, bookId: selection.bookId, context: selection.text, count: 0, occurrences: [] };
            room.words.unshift(target);
          }
          target.occurrences ||= [];
          if (!target.occurrences.some(o => o.bookId === selection.bookId && o.index === selection.index && o.by === persona)) target.occurrences.push({ bookId: selection.bookId, index: selection.index, by: persona, at: now() });
        } else {
          target = room.phrases.find(item => item.bookId === selection.bookId && item.index === selection.index && item.text.replace(/\s+/g, ' ').trim() === selection.text.replace(/\s+/g, ' ').trim());
          if (!target) {
            target = { id: crypto.randomUUID(), text: selection.text, note: '', by: persona, bookId: selection.bookId, bookTitle: room.books.find(book => book.id === selection.bookId).title, chapter: selection.chapter, index: selection.index, savedAt: now() };
            room.phrases.unshift(target); sessionActivity(room, persona, selection.bookId, 'phrasesSaved');
          }
        }
        savedClip = { ...clip, targetType: selection.word ? 'word' : 'phrase', targetId: target.id, label: VOICE_LANGUAGE.name, language: VOICE_LANGUAGE.code, selection: { bookId: selection.bookId, index: selection.index, text: selection.text } };
      }
      room.voiceNotes ||= []; room.voiceNotes.push(savedClip); return savedClip;
    });
    if (result.storageKey !== storageKey) await env.BUCKET.delete(storageKey);
    return json({ clip: result });
  } catch (error) { await env.BUCKET.delete(storageKey); throw error; }
}

async function readVoice(request, env, id) {
  const room = await readRoom(env.BUCKET), clip = room.voiceNotes?.find(item => item.id === id);
  if (!clip || !voiceTarget(room, clip.targetType, clip.targetId)) fail('This voice note is no longer available.', 404);
  const range = audioRange(request.headers.get('Range'), clip.bytes);
  const headers = { 'Content-Type': clip.contentType, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Accept-Ranges': 'bytes' };
  if (range === false) return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${clip.bytes}` } });
  headers['Content-Length'] = String(range ? range.length : clip.bytes);
  if (range) headers['Content-Range'] = `bytes ${range.offset}-${range.end}/${clip.bytes}`;
  if (request.method === 'HEAD') return new Response(null, { headers, status: range ? 206 : 200 });
  const object = await env.BUCKET.get(clip.storageKey, range ? { range: { offset: range.offset, length: range.length } } : undefined);
  if (!object) fail('This voice note is no longer available.', 404);
  return new Response(object.body, { headers, status: range ? 206 : 200 });
}

async function api(request, env, session) {
  const url = new URL(request.url), path = url.pathname;
  if (!env.BUCKET) fail('Book storage is not connected yet.', 503);
  if (request.method !== 'GET') {
    const origin = request.headers.get('Origin');
    if (origin && origin !== url.origin) fail('Please reopen the reading room.', 403);
    if (request.headers.get('Sec-Fetch-Site') === 'cross-site') fail('Please reopen the reading room.', 403);
  }
  if (path === '/api/login' && request.method === 'POST') return login(request, env);
  if (path === '/api/auth' && request.method === 'GET') return json({ authenticated: !!session });
  if (!session) fail('Enter your shared password to come in.', 401);
  if (path === '/api/voice' && request.method === 'POST') return saveVoice(request, env);
  if (path === '/api/voice/selection' && request.method === 'POST') return saveVoice(request, env, true);
  if (/^\/api\/voice\/[a-f0-9-]{36}$/.test(path)) {
    const id = path.split('/')[3];
    if (['GET', 'HEAD'].includes(request.method)) return readVoice(request, env, id);
    if (request.method === 'DELETE') {
      const data = await body(request, 1000);
      if (!validPersona(data.persona)) fail('Choose your reader first.');
      const { result } = await mutateRoom(env.BUCKET, room => {
        const clip = room.voiceNotes?.find(item => item.id === id);
        if (!clip) return null;
        if (clip.by !== data.persona) fail('Only the person who recorded this note can remove it.', 403);
        room.voiceNotes = room.voiceNotes.filter(item => item.id !== id);
        return clip.storageKey;
      });
      if (result) await env.BUCKET.delete(result);
      return json({ ok: true });
    }
  }
  if (path === '/api/sessions/start' && request.method === 'POST') {
    const data = await body(request, 2000);
    if (!validPersona(data.persona)) fail('Choose your reader first.');
    const counts = await bookWordCounts(env.BUCKET, clean(data.bookId, 50));
    const { result } = await mutateRoom(env.BUCKET, room => {
      const book = room.books.find(b => b.id === data.bookId);
      if (!book) fail('Book not found.', 404);
      const mode = data.mode === 'solo' ? 'solo' : 'together';
      if (mode === 'together' && room.activeBook !== book.id) fail('Choose this book together first.', 409);
      const position = mode === 'solo' ? room.personalPositions?.[book.id]?.[data.persona] : room.positions?.[book.id];
      return startSession(room, { persona: data.persona, book, mode, index: position?.index || 0, words: counts[position?.index || 0] || 0, id: crypto.randomUUID() }, now());
    });
    return json({ session: result });
  }
  if (path === '/api/sessions/end' && request.method === 'POST') {
    const data = await body(request, 2000);
    if (!validPersona(data.persona)) fail('Choose your reader first.');
    const { result } = await mutateRoom(env.BUCKET, room => {
      const record = room.sessions?.find(s => s.id === data.sessionId && s.persona === data.persona);
      if (!record) fail('Session not found.', 404);
      return finishSession(record, now(), data.pageTurns);
    });
    return json({ session: result });
  }
  if (path.startsWith(`/api/dictionary/${DICTIONARY_VERSION}/`)) {
    const key = path.split('/')[4];
    const metadata = dictionaryManifest.shards[key];
    if (!/^[0-3][a-f0-9]$/.test(key || '') || !metadata) fail('Dictionary section not found.', 404);
    const storageKey = `dictionary/${DICTIONARY_VERSION}/${key}.json`;
    if (request.method === 'PUT') {
      // Installation accepts only the exact published, checksum-pinned dataset.
      // It cannot replace definitions with arbitrary data, even for a signed-in reader.
      if (Number(request.headers.get('Content-Length') || 0) > metadata.bytes) fail('Unexpected dictionary section.', 400);
      const data = await request.arrayBuffer();
      if (data.byteLength !== metadata.bytes) fail('Unexpected dictionary section.', 400);
      const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data))).map(v => v.toString(16).padStart(2, '0')).join('');
      if (digest !== metadata.sha256) fail('Dictionary checksum does not match.', 400);
      await env.BUCKET.put(storageKey, data, { httpMetadata: { contentType: 'application/json' } });
      return json({ installed: key });
    }
    if (request.method === 'GET') {
      const object = await env.BUCKET.get(storageKey);
      if (!object) fail('The downloaded dictionary is being prepared. Please try again shortly.', 503);
      return new Response(object.body, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, max-age=31536000, immutable', 'X-Dictionary-SHA256': metadata.sha256, 'X-Content-Type-Options': 'nosniff' } });
    }
  }
  if (path === '/api/logout' && request.method === 'POST') return json({ ok: true }, 200, { 'Set-Cookie': 'bp_session=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0' });
  if (path === '/api/state' && request.method === 'GET') return state(env);
  if (path === '/api/presence' && request.method === 'POST') return heartbeat(request, env);
  if (path === '/api/books' && request.method === 'POST') return upload(request, env);
  if (path.startsWith('/api/books/') && request.method === 'GET') {
    const id = path.split('/')[3];
    if (!/^[a-f0-9]{24}$/.test(id)) fail('Book not found.', 404);
    const original = url.searchParams.has('download');
    const obj = await env.BUCKET.get(`books/${id}.${original ? 'epub' : 'json'}`);
    if (!obj) fail('Book not found.', 404);
    return new Response(obj.body, { headers: { 'Content-Type': original ? 'application/epub+zip' : 'application/json', 'Cache-Control': 'private, no-store', ...(original ? { 'Content-Disposition': 'attachment; filename="book.epub"' } : {}) } });
  }
  if (path === '/api/navigate' && request.method === 'POST') return navigate(request, env);
  if (path === '/api/define' && request.method === 'POST') return define(request, env);
  if (path === '/api/phrases' && request.method === 'POST') return phrase(request, env);
  if (path === '/api/profile' && request.method === 'POST') {
    const data = await body(request);
    if (!validPersona(data.persona)) fail('Choose a reader.');
    const name = clean(data.name, 30);
    if (!name) fail('Add a name first.');
    await mutateRoom(env.BUCKET, room => { room.profiles.find(p => p.id === data.persona).name = name; });
    return state(env);
  }
  const removable = path.match(/^\/api\/(words|phrases)\/([^/]+)$/);
  if (removable && (request.method === 'DELETE' || (removable[1] === 'phrases' && request.method === 'PATCH'))) {
    const data = await body(request), [, list, id] = removable, type = list === 'words' ? 'word' : 'phrase';
    if (!validPersona(data.persona)) fail('Choose your reader first.');
    const { result } = await mutateRoom(env.BUCKET, room => {
      const item = room[list].find(entry => entry.id === id);
      if (!item) fail(`This ${type} was already removed.`, 404);
      // Either reader may delete shared words and phrases; only the author may edit a phrase note.
      if (request.method === 'DELETE') {
        room[list] = room[list].filter(entry => entry.id !== id);
        if (type === 'word' && room.event?.type === 'definition' && room.event.word === item.word) room.event = null;
        const removed = (room.voiceNotes || []).filter(clip => clip.targetType === type && clip.targetId === id);
        room.voiceNotes = (room.voiceNotes || []).filter(clip => clip.targetType !== type || clip.targetId !== id);
        return removed.map(clip => clip.storageKey);
      }
      if (item.by !== data.persona) fail('Only the person who saved this phrase can edit it.', 403);
      item.note = clean(data.note, 4000);
    });
    if (result?.length) await Promise.all(result.map(key => env.BUCKET.delete(key)));
    return json({ ok: true });
  }
  fail('Not found.', 404);
}

export default {
  async fetch(request, env) {
    try {
      const path = new URL(request.url).pathname;
      if (path.startsWith('/api/')) {
        const session = await getSession(request, env);
        const response = await api(request, env, session);
        if (session && response.ok && !response.headers.has('Set-Cookie') && (session.renew || path === '/api/auth')) {
          response.headers.set('Set-Cookie', await rememberedCookie(env));
        }
        return response;
      }
      const headers = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'Cache-Control': 'no-cache' };
      if (path === '/dictionary-license') return new Response(dictionaryLicense, { headers: { ...headers, 'Content-Type': 'text/plain; charset=utf-8' } });
      if (path === '/app.js') return new Response(clientJs, { headers: { ...headers, 'Content-Type': 'text/javascript; charset=utf-8' } });
      if (path === '/app.css') return new Response(clientCss, { headers: { ...headers, 'Content-Type': 'text/css; charset=utf-8' } });
      if (path === '/' || path === '/index.html') return new Response(html, { headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'" } });
      return new Response('Not found', { status: 404 });
    } catch (error) {
      return json({ error: error.status ? error.message : 'Something interrupted the connection. Please try again.' }, error.status || 500);
    }
  },
};
