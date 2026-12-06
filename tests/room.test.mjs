import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dictionaryShard, DICTIONARY_VERSION } from '../src/dictionary.js';
import worker from '../dist/server/index.js';

class Bucket {
  data = new Map(); sequence = 0;
  async get(key, options = {}) {
    const item = this.data.get(key);
    if (!item) return null;
    const bytes = typeof item.data === 'string' ? new TextEncoder().encode(item.data) : new Uint8Array(item.data);
    return { etag: item.etag, body: options.range ? bytes.slice(options.range.offset, options.range.offset + options.range.length) : item.data, json: async () => JSON.parse(typeof item.data === 'string' ? item.data : new TextDecoder().decode(item.data)) };
  }
  async put(key, data, options = {}) {
    const previous = this.data.get(key);
    if (options.onlyIf?.etagMatches && previous?.etag !== options.onlyIf.etagMatches) return null;
    if (options.onlyIf?.etagDoesNotMatch === '*' && previous) return null;
    const item = { data, etag: `version-${++this.sequence}` };
    this.data.set(key, item);
    return { etag: item.etag };
  }
  async delete(key) { this.data.delete(key); }
}

async function setup() {
  const env = { BUCKET: new Bucket(), APP_PASSWORD: 'test-only-password' };
  const call = (path, data, cookie, method) => worker.fetch(new Request(`https://room.test${path}`, {
    method: method || (data === undefined ? 'GET' : 'POST'),
    headers: { ...(cookie ? { Cookie: cookie } : {}), 'Origin': 'https://room.test', ...(data && !(data instanceof FormData) ? { 'Content-Type': 'application/json' } : {}) },
    ...(data === undefined ? {} : { body: data instanceof FormData ? data : JSON.stringify(data) }),
  }), env);
  const login = await call('/api/login', { password: env.APP_PASSWORD });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('Set-Cookie').split(';')[0];
  const api = (path, data, method) => call(path, data, cookie, method);
  return { env, call, cookie, api, login };
}

async function addBook(api) {
  const form = new FormData();
  form.append('epub', new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04, 9, 8, 7])], 'a-story.epub'));
  form.append('content', JSON.stringify({ title: 'A story for two', author: 'A. Writer', passages: Array.from({ length: 8 }, (_, i) => ({ chapter: `Chapter ${Math.floor(i / 2) + 1}`, paragraphs: [`There is serendipity in every shared story. This is passage ${i + 1}.`] })) }));
  const result = await api('/api/books', form);
  assert.equal(result.status, 200);
  return (await result.json()).book;
}

async function together(api, bookId) {
  await api('/api/presence', { persona: 'reader1', visible: true, mode: 'together', bookId, screen: 'waiting' });
  await api('/api/presence', { persona: 'reader2', visible: true, mode: 'together', bookId, screen: 'waiting' });
}

test('password protects every data route, checks origin, and never ships in browser assets', async () => {
  const { call, cookie, env } = await setup();
  for (const path of ['/api/state', '/api/books/123456789012345678901234', '/api/books/123456789012345678901234?download']) assert.equal((await call(path)).status, 401);
  assert.equal((await call('/api/login', { password: 'wrong' })).status, 401);
  assert.equal((await call('/api/auth', undefined, cookie)).status, 200);
  const badOrigin = await worker.fetch(new Request('https://room.test/api/profile', { method: 'POST', headers: { Cookie: cookie, Origin: 'https://elsewhere.test' }, body: JSON.stringify({ persona: 'reader1', name: 'Someone' }) }), env);
  assert.equal(badOrigin.status, 403);
  const js = await (await call('/app.js')).text();
  assert.ok(!js.includes(env.APP_PASSWORD));
});

test('remembered logins persist after restart, survive long absences, and renew without a password', async () => {
  const { login, call, cookie } = await setup();
  const header = login.headers.get('Set-Cookie');
  assert.match(header, /Max-Age=34560000/);
  assert.match(header, /Expires=/);
  for (const attribute of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/']) assert.ok(header.includes(attribute));
  const reopened = await call('/api/auth', undefined, cookie);
  assert.equal((await reopened.json()).authenticated, true);
  assert.match(reopened.headers.get('Set-Cookie'), /Max-Age=34560000/);

  const nativeNow = Date.now, initialTime = nativeNow();
  try {
    Date.now = () => initialTime + 3 * 365 * 86400000;
    const later = await call('/api/state', undefined, cookie);
    assert.equal(later.status, 200);
    assert.match(later.headers.get('Set-Cookie'), /Max-Age=34560000/);
    assert.notEqual(later.headers.get('Set-Cookie').split(';')[0], cookie);
    assert.ok(Date.parse(later.headers.get('Set-Cookie').match(/Expires=([^;]+)/)[1]) > Date.now());
  } finally { Date.now = nativeNow; }
});

test('an active reader renews daily without issuing a new cookie on every page poll', async () => {
  const { call, cookie } = await setup();
  assert.equal((await call('/api/state', undefined, cookie)).headers.get('Set-Cookie'), null);
  const nativeNow = Date.now, initialTime = nativeNow();
  try {
    Date.now = () => initialTime + 2 * 86400000;
    assert.match((await call('/api/state', undefined, cookie)).headers.get('Set-Cookie'), /bp_session=v2\./);
  } finally { Date.now = nativeNow; }
});

test('old valid sessions upgrade automatically, while expired sessions cannot upgrade', async () => {
  const { call, env } = await setup();
  const oldCookie = expiry => {
    const payload = `${expiry}.legacy-device`;
    return `bp_session=${payload}.${createHmac('sha256', env.APP_PASSWORD).update(payload).digest('hex')}`;
  };
  const upgraded = await call('/api/auth', undefined, oldCookie(Date.now() + 86400000));
  assert.equal((await upgraded.json()).authenticated, true);
  assert.match(upgraded.headers.get('Set-Cookie'), /bp_session=v2\./);
  assert.match(upgraded.headers.get('Set-Cookie'), /Max-Age=34560000/);
  const expired = await call('/api/auth', undefined, oldCookie(Date.now() - 1000));
  assert.equal((await expired.json()).authenticated, false);
  assert.equal(expired.headers.get('Set-Cookie'), null);
});

test('locking clears the remembered cookie; tampered tokens and changed passwords stay rejected', async () => {
  const { call, cookie, env } = await setup();
  const locked = await call('/api/logout', {}, cookie);
  assert.equal(locked.status, 200);
  assert.match(locked.headers.get('Set-Cookie'), /^bp_session=;/);
  assert.match(locked.headers.get('Set-Cookie'), /Max-Age=0/);
  assert.equal((await (await call('/api/auth')).json()).authenticated, false);
  assert.equal((await call('/api/state', undefined, cookie + 'tampered')).status, 401);
  env.APP_PASSWORD = 'a-new-shared-password';
  assert.equal((await call('/api/state', undefined, cookie)).status, 401);
});

test('a shared book opens only after both visible readers choose it in together mode', async () => {
  const { api } = await setup(); const book = await addBook(api);
  await api('/api/presence', { persona: 'reader1', visible: true, mode: 'together', bookId: book.id });
  assert.equal((await (await api('/api/state')).json()).activeBook, null);
  await api('/api/presence', { persona: 'reader2', visible: true, mode: 'solo', bookId: book.id });
  assert.equal((await (await api('/api/state')).json()).activeBook, null);
  await api('/api/presence', { persona: 'reader2', visible: false, mode: 'together', bookId: book.id });
  assert.equal((await (await api('/api/state')).json()).activeBook, null);
  await together(api, book.id);
  assert.equal((await (await api('/api/state')).json()).activeBook, book.id);
});

test('simultaneous page turns do not skip a passage; the stale reader catches up', async () => {
  const { api } = await setup(); const book = await addBook(api); await together(api, book.id);
  const results = await Promise.all(['reader1', 'reader2'].map(persona => api('/api/navigate', { persona, bookId: book.id, mode: 'together', direction: 1, revision: 0 })));
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  const state = await (await api('/api/state')).json();
  assert.equal(state.positions[book.id].index, 1);
  assert.equal(state.personalPositions[book.id].reader1.index, 1);
  assert.equal(state.personalPositions[book.id].reader2.index, 1);
});

test('solo progress is independent, durable, and visible to the other reader', async () => {
  const { api, call } = await setup(); const book = await addBook(api);
  assert.equal((await api('/api/navigate', { persona: 'reader1', bookId: book.id, mode: 'solo', index: 4, revision: 0 })).status, 200);
  assert.equal((await api('/api/navigate', { persona: 'reader2', bookId: book.id, mode: 'solo', index: 2, revision: 0 })).status, 200);
  const secondLogin = await call('/api/login', { password: 'test-only-password' });
  const otherCookie = secondLogin.headers.get('Set-Cookie').split(';')[0];
  const state = await (await call('/api/state', undefined, otherCookie)).json();
  assert.equal(state.personalPositions[book.id].reader1.index, 4);
  assert.equal(state.personalPositions[book.id].reader2.index, 2);
  assert.equal(state.positions[book.id].index, 0);
  assert.equal(state.activeBook, null);
});

test('two concurrent notes persist, preserve their passage anchors, and enforce author edits', async () => {
  const { api } = await setup(); const book = await addBook(api);
  const notes = await Promise.all(['reader1', 'reader2'].map(persona => api('/api/phrases', { persona, bookId: book.id, index: 3, chapter: 'Chapter 2', text: 'There is serendipity', note: `Thinking of you — ${persona}` })));
  assert.deepEqual(notes.map(r => r.status), [200, 200]);
  const state = await (await api('/api/state')).json();
  assert.equal(state.phrases.length, 2); assert.equal(state.phrases[0].index, 3);
  const item = state.phrases.find(p => p.by === 'reader1');
  assert.equal((await api(`/api/phrases/${item.id}`, { persona: 'reader2', note: 'edit' }, 'PATCH')).status, 403);
  assert.equal((await api(`/api/phrases/${item.id}`, { persona: 'reader1', note: 'A new thought' }, 'PATCH')).status, 200);
  assert.equal((await (await api('/api/state')).json()).phrases.find(p => p.id === item.id).note, 'A new thought');
});

test('word lookup broadcasts a definition, deduplicates the dictionary, and keeps discovery locations', async () => {
  const { api, env } = await setup(); const book = await addBook(api);
  const key = dictionaryShard('serendipity');
  await env.BUCKET.put(`dictionary/${DICTIONARY_VERSION}/${key}.json`, await readFile(new URL(`../assets/dictionary/${DICTIONARY_VERSION}/${key}.json`, import.meta.url), 'utf8'));
  const nativeFetch = globalThis.fetch; let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error('External dictionary access must never occur.'); };
  try {
    for (const [persona, index] of [['reader1', 0], ['reader2', 2]]) {
      const response = await api('/api/define', { persona, word: 'Serendipity', bookId: book.id, index }); assert.equal(response.status, 200);
    }
    const state = await (await api('/api/state')).json();
    assert.equal(calls, 0); assert.equal(state.words.length, 1); assert.equal(state.words[0].count, 2);
    assert.equal(state.words[0].source, 'WordNet 3.0');
    assert.match(state.words[0].meanings[0].definition, /discover/);
    assert.deepEqual(state.words[0].occurrences.map(o => o.index), [0, 2]);
    assert.equal(state.event.status, 'ready'); assert.equal(state.event.by, 'reader2');
    assert.equal(state.event.entry.word, 'serendipity');
  } finally { globalThis.fetch = nativeFetch; }
});

test('dictionary sections require login and only the checksum-pinned dataset can be installed', async () => {
  const { call, api, env, cookie } = await setup();
  const key = dictionaryShard('serendipity'), path = `/api/dictionary/${DICTIONARY_VERSION}/${key}`;
  assert.equal((await call(path)).status, 401);
  const data = await readFile(new URL(`../assets/dictionary/${DICTIONARY_VERSION}/${key}.json`, import.meta.url));
  const install = bytes => worker.fetch(new Request(`https://room.test${path}`, { method: 'PUT', headers: { Cookie: cookie, Origin: 'https://room.test' }, body: bytes }), env);
  assert.equal((await install(data)).status, 200);
  const downloaded = await api(path);
  assert.equal(downloaded.status, 200);
  assert.match(downloaded.headers.get('Cache-Control'), /immutable/);
  assert.ok((await downloaded.json()).entries.serendipity);
  const corrupt = Buffer.from(data); corrupt[100] ^= 1;
  assert.equal((await install(corrupt)).status, 400);
  assert.equal((await install(new Uint8Array([1, 2]))).status, 400);
});

test('presence distinguishes being in the app from having an actual book open', async () => {
  const { api } = await setup(); const book = await addBook(api);
  const update = async screen => (await (await api('/api/presence', { persona: 'reader1', visible: true, bookId: book.id, screen })).json()).presence[0];
  for (const screen of ['shelf', 'waiting', 'words', 'phrases']) {
    const person = await update(screen); assert.equal(person.online, true); assert.equal(person.activity, 'around');
  }
  assert.equal((await update('reader')).activity, 'reading');
  const hidden = await (await api('/api/presence', { persona: 'reader1', visible: false, bookId: book.id, screen: 'reader' })).json();
  assert.equal(hidden.presence[0].activity, 'away');
});

test('presence becomes away immediately on hiding and expires after a dropped connection', async () => {
  const { api, env } = await setup();
  await api('/api/presence', { persona: 'reader1', visible: true });
  assert.equal((await (await api('/api/state')).json()).presence[0].online, true);
  await api('/api/presence', { persona: 'reader1', visible: false });
  assert.equal((await (await api('/api/state')).json()).presence[0].online, false);
  await env.BUCKET.put('presence/reader2.json', JSON.stringify({ id: 'reader2', visible: true, lastSeen: Date.now() - 20000 }));
  assert.equal((await (await api('/api/state')).json()).presence[1].online, false);
});

test('password attempts are rate limited and malformed files are rejected', async () => {
  const { api, call } = await setup();
  const form = new FormData(); form.append('epub', new File(['hello'], 'bad.txt')); form.append('content', '{}');
  assert.equal((await api('/api/books', form)).status, 400);
  for (let i = 0; i < 10; i++) assert.equal((await call('/api/login', { password: 'wrong' })).status, 401);
  assert.equal((await call('/api/login', { password: 'test-only-password' })).status, 429);
});

test('reading sessions persist, count saved passages, and survive a repeat finish request', async () => {
  const { api } = await setup(); const book = await addBook(api);
  const opened = await (await api('/api/sessions/start', { persona: 'reader1', bookId: book.id, mode: 'solo' })).json();
  assert.ok(opened.session.id);
  await api('/api/phrases', { persona: 'reader1', bookId: book.id, index: 0, text: 'serendipity', note: 'For you' });
  const ended = await (await api('/api/sessions/end', { persona: 'reader1', sessionId: opened.session.id, pageTurns: 3 })).json();
  assert.equal(ended.session.phrasesSaved, 1); assert.equal(ended.session.pageTurns, 3); assert.ok(ended.session.endedAt);
  const repeated = await (await api('/api/sessions/end', { persona: 'reader1', sessionId: opened.session.id, pageTurns: 10 })).json();
  assert.equal(repeated.session.pageTurns, 3);
  const state = await (await api('/api/state')).json(); assert.equal(state.sessions[0].id, opened.session.id);
});

function wavRecording() {
  const bytes = new Uint8Array(204), view = new DataView(bytes.buffer);
  const write = (offset, text) => [...text].forEach((char, i) => bytes[offset + i] = char.charCodeAt(0));
  write(0, 'RIFF'); view.setUint32(4, 196, true); write(8, 'WAVE'); write(12, 'fmt '); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, 8000, true); view.setUint32(28, 16000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  write(36, 'data'); view.setUint32(40, 160, true);
  return bytes;
}

function voiceForm(targetId, overrides = {}) {
  const form = new FormData(), { audio = wavRecording(), ...data } = overrides;
  form.append('audio', new File([audio], 'pronunciation.wav', { type: 'audio/wav' }));
  for (const [key, value] of Object.entries({ id: crypto.randomUUID(), persona: 'reader2', targetType: 'phrase', targetId, label: 'മലയാളം pronunciation', duration: 1, ...data })) form.append(key, String(value));
  return form;
}

test('voice recordings are shared, persist, and retry without duplicate attachments', async () => {
  const { api, env } = await setup(), book = await addBook(api);
  const { phrase } = await (await api('/api/phrases', { persona: 'reader1', bookId: book.id, index: 0, text: 'A lovely phrase' })).json();
  const id = crypto.randomUUID();
  const response = await api('/api/voice', voiceForm(phrase.id, { id })); assert.equal(response.status, 200);
  const { clip } = await response.json(); assert.equal(clip.by, 'reader2'); assert.equal(clip.contentType, 'audio/wav'); assert.equal(clip.label, 'മലയാളം pronunciation');
  assert.equal((await api('/api/voice', voiceForm(phrase.id, { id }))).status, 200);
  let room = await (await api('/api/state')).json(); assert.equal(room.voiceNotes.length, 1); assert.equal(room.phrases[0].note, '');
  assert.equal([...env.BUCKET.data.keys()].filter(key => key.startsWith('voice/')).length, 1);
  const played = await api(`/api/voice/${id}`); assert.equal(played.status, 200); assert.equal(played.headers.get('Content-Type'), 'audio/wav');
  assert.deepEqual(new Uint8Array(await played.arrayBuffer()), wavRecording());
  assert.equal((await api(`/api/voice/${id}`, { persona: 'reader1' }, 'DELETE')).status, 403);
  assert.equal((await api(`/api/voice/${id}`, { persona: 'reader2' }, 'DELETE')).status, 200);
  assert.equal((await api(`/api/voice/${id}`)).status, 404);
  room = await (await api('/api/state')).json(); assert.equal(room.voiceNotes.length, 0); assert.equal(room.phrases.length, 1);
  assert.equal([...env.BUCKET.data.keys()].filter(key => key.startsWith('voice/')).length, 0);
});

test('audio playback requires login and supports Safari probes, seeking, suffix ranges and HEAD', async () => {
  const { api, call, env, cookie } = await setup(), book = await addBook(api);
  const { phrase } = await (await api('/api/phrases', { persona: 'reader2', bookId: book.id, text: 'Read this aloud' })).json();
  const { clip } = await (await api('/api/voice', voiceForm(phrase.id))).json(), path = `/api/voice/${clip.id}`;
  assert.equal((await call(path)).status, 401);
  assert.equal((await call('/api/voice', voiceForm(phrase.id))).status, 401);
  const get = (range, method = 'GET') => worker.fetch(new Request(`https://room.test${path}`, { method, headers: { Cookie: cookie, ...(range ? { Range: range } : {}) } }), env);
  for (const [range, start, end] of [['bytes=0-1', 0, 1], ['bytes=50-99', 50, 99], ['bytes=200-', 200, 203], ['bytes=-8', 196, 203]]) {
    const response = await get(range); assert.equal(response.status, 206);
    assert.equal(response.headers.get('Content-Range'), `bytes ${start}-${end}/204`);
    assert.equal(Number(response.headers.get('Content-Length')), end - start + 1);
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), wavRecording().slice(start, end + 1));
  }
  const head = await get(null, 'HEAD'); assert.equal(head.status, 200); assert.equal(head.headers.get('Content-Length'), '204'); assert.equal(await head.text(), '');
  const invalid = await get('bytes=999-'); assert.equal(invalid.status, 416); assert.equal(invalid.headers.get('Content-Range'), 'bytes */204');
  assert.equal((await get('bytes=0-1,8-9')).status, 416);
  const page = await api('/'); assert.match(page.headers.get('Content-Security-Policy'), /media-src 'self' blob:/);
});

test('voice attachments validate audio and target and disappear when their phrase is removed', async () => {
  const { api, env } = await setup(), book = await addBook(api);
  const { phrase } = await (await api('/api/phrases', { persona: 'reader1', bookId: book.id, text: 'A note from home' })).json();
  assert.equal((await api('/api/voice', voiceForm(phrase.id, { audio: '<html>not an audio file</html>' }))).status, 400);
  assert.equal((await api('/api/voice', voiceForm(phrase.id, { targetType: 'book' }))).status, 400);
  assert.equal((await api('/api/voice', voiceForm('missing-word', { targetType: 'word' }))).status, 404);
  assert.equal((await api('/api/voice', voiceForm(phrase.id, { persona: 'someone' }))).status, 400);
  assert.equal((await api('/api/voice', voiceForm(phrase.id, { audio: new Uint8Array(10 * 1024 * 1024 + 1) }))).status, 413);
  const { clip } = await (await api('/api/voice', voiceForm(phrase.id))).json();
  const otherAudio = wavRecording(); otherAudio[100] = 1;
  assert.equal((await api('/api/voice', voiceForm(phrase.id, { id: clip.id, audio: otherAudio }))).status, 409);
  assert.equal((await api(`/api/phrases/${phrase.id}`, { persona: 'reader1' }, 'DELETE')).status, 200);
  assert.equal((await api(`/api/voice/${clip.id}`)).status, 404);
  assert.equal((await (await api('/api/state')).json()).voiceNotes.length, 0);
  assert.equal([...env.BUCKET.data.keys()].filter(key => key.startsWith('voice/')).length, 0);
});

test('a dictionary word can hold recordings from both readers without changing its definition', async () => {
  const { api, env } = await setup(); const book = await addBook(api);
  const key = dictionaryShard('serendipity');
  await env.BUCKET.put(`dictionary/${DICTIONARY_VERSION}/${key}.json`, await readFile(new URL(`../assets/dictionary/${DICTIONARY_VERSION}/${key}.json`, import.meta.url)));
  const { entry } = await (await api('/api/define', { persona: 'reader1', word: 'serendipity', bookId: book.id, index: 0 })).json();
  for (const persona of ['reader1', 'reader2']) assert.equal((await api('/api/voice', voiceForm(entry.id, { persona, targetType: 'word' }))).status, 200);
  const room = await (await api('/api/state')).json(); assert.equal(room.voiceNotes.length, 2); assert.deepEqual(room.words[0].meanings, entry.meanings);
  assert.deepEqual(new Set(room.voiceNotes.map(note => note.by)), new Set(['reader1', 'reader2']));
  const replayed = await api(`/api/voice/${room.voiceNotes[1].id}`); assert.equal(replayed.status, 200);
});

test('a selected word and Malayalam recording save atomically without requiring a prior definition', async () => {
  const { api, call, env } = await setup(), book = await addBook(api), id = crypto.randomUUID();
  const form = () => voiceForm('', { id, text: 'serendipity', bookId: book.id, index: 0 });
  assert.equal((await call('/api/voice/selection', form())).status, 401);
  const saved = await api('/api/voice/selection', form()); assert.equal(saved.status, 200);
  const { clip } = await saved.json(); assert.equal(clip.targetType, 'word'); assert.equal(clip.language, 'ml');
  assert.equal((await api('/api/voice/selection', form())).status, 200);
  const room = await (await api('/api/state')).json(); assert.equal(room.words.length, 1); assert.equal(room.voiceNotes.length, 1); assert.equal(room.phrases.length, 0);
  assert.equal(room.words[0].word, 'serendipity'); assert.deepEqual(room.words[0].meanings, []); assert.equal(room.words[0].id, clip.targetId);
  assert.equal(room.words[0].occurrences[0].index, 0); assert.equal(room.words[0].occurrences[0].by, 'reader2');
  assert.equal((await api(`/api/voice/${clip.id}`)).status, 200);
  assert.equal([...env.BUCKET.data.keys()].filter(key => key.startsWith('voice/')).length, 1);
});

test('a selected phrase records its original passage after a page turn and preserves an existing partner note', async () => {
  const { api } = await setup(), book = await addBook(api);
  const { phrase } = await (await api('/api/phrases', { persona: 'reader1', bookId: book.id, index: 0, text: 'every shared story', note: 'This reminded me of you.' })).json();
  await api('/api/navigate', { persona: 'reader2', mode: 'solo', bookId: book.id, index: 6, revision: 0 });
  const response = await api('/api/voice/selection', voiceForm('', { text: 'every shared story', bookId: book.id, index: 0 })); assert.equal(response.status, 200);
  const { clip } = await response.json(); assert.equal(clip.targetType, 'phrase'); assert.equal(clip.targetId, phrase.id);
  const room = await (await api('/api/state')).json(); assert.equal(room.phrases.length, 1); assert.equal(room.phrases[0].note, 'This reminded me of you.'); assert.equal(room.phrases[0].by, 'reader1');
  assert.equal(room.personalPositions[book.id].reader2.index, 6); assert.equal(clip.selection.index, 0);
});

test('new Malayalam phrases count once, and simultaneous word recordings reuse a single dictionary entry', async () => {
  const { api } = await setup(), book = await addBook(api);
  const session = await (await api('/api/sessions/start', { persona: 'reader2', bookId: book.id, mode: 'solo' })).json();
  const id = crypto.randomUUID();
  for (let i = 0; i < 2; i++) assert.equal((await api('/api/voice/selection', voiceForm('', { id, text: 'every shared story', bookId: book.id, index: 0 }))).status, 200);
  const replies = await Promise.all(['reader2', 'reader1'].map(persona => api('/api/voice/selection', voiceForm('', { persona, text: 'serendipity', bookId: book.id, index: 0 }))));
  assert.ok(replies.every(response => response.status === 200));
  const room = await (await api('/api/state')).json(); assert.equal(room.phrases.length, 1); assert.equal(room.words.length, 1); assert.equal(room.voiceNotes.length, 3);
  assert.equal(room.sessions.find(s => s.id === session.session.id).phrasesSaved, 1);
});

test('invalid selections and interrupted saves leave no empty library items or orphan audio', async () => {
  const { api, env } = await setup(), book = await addBook(api);
  for (const overrides of [{ text: 'not found' }, { index: -1 }, { index: 99 }]) assert.equal((await api('/api/voice/selection', voiceForm('', { text: 'serendipity', bookId: book.id, index: 0, ...overrides }))).status, 400);
  const put = env.BUCKET.put.bind(env.BUCKET);
  env.BUCKET.put = (key, ...args) => key === 'room/v1.json' ? null : put(key, ...args);
  assert.equal((await api('/api/voice/selection', voiceForm('', { text: 'serendipity', bookId: book.id, index: 0 }))).status, 409);
  env.BUCKET.put = put;
  const room = await (await api('/api/state')).json(); assert.equal(room.words.length, 0); assert.equal(room.phrases.length, 0); assert.equal(room.voiceNotes?.length || 0, 0);
  assert.equal([...env.BUCKET.data.keys()].filter(key => key.startsWith('voice/')).length, 0);
});

test('either reader can delete a shared word or phrase, removing its voice notes, while note edits stay author-only', async () => {
  const { api, call, env } = await setup(); const book = await addBook(api);
  const key = dictionaryShard('serendipity');
  await env.BUCKET.put(`dictionary/${DICTIONARY_VERSION}/${key}.json`, await readFile(new URL(`../assets/dictionary/${DICTIONARY_VERSION}/${key}.json`, import.meta.url)));
  const { entry } = await (await api('/api/define', { persona: 'reader1', word: 'serendipity', bookId: book.id, index: 0 })).json();
  const { phrase } = await (await api('/api/phrases', { persona: 'reader1', bookId: book.id, index: 0, text: 'A line to keep' })).json();
  assert.equal((await api('/api/voice', voiceForm(entry.id, { targetType: 'word' }))).status, 200);
  assert.equal((await api('/api/voice', voiceForm(phrase.id))).status, 200);
  assert.equal((await api(`/api/phrases/${phrase.id}`, { persona: 'reader2', note: 'edit' }, 'PATCH')).status, 403);
  assert.equal((await call(`/api/words/${entry.id}`, { persona: 'reader2' }, undefined, 'DELETE')).status, 401);
  assert.equal((await api(`/api/words/${entry.id}`, { persona: 'someone' }, 'DELETE')).status, 400);
  assert.equal((await api(`/api/words/${entry.id}`, { persona: 'reader2' }, 'DELETE')).status, 200);
  assert.equal((await api(`/api/phrases/${phrase.id}`, { persona: 'reader2' }, 'DELETE')).status, 200);
  assert.equal((await api(`/api/words/${entry.id}`, { persona: 'reader2' }, 'DELETE')).status, 404);
  const room = await (await api('/api/state')).json();
  assert.equal(room.words.length, 0); assert.equal(room.phrases.length, 0); assert.equal(room.voiceNotes.length, 0); assert.equal(room.event, null);
  assert.equal([...env.BUCKET.data.keys()].filter(k => k.startsWith('voice/')).length, 0);
});
