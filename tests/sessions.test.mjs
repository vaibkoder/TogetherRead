import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startSession, tickSession, visitPassage, sessionActivity, finishSession, expireSessions, sessionPraise, sessionShareText } from '../src/sessions.js';
import { annotationPreview, cleanCategories } from '../src/library.js';

const begin = (mode = 'solo') => {
  const room = {};
  const session = startSession(room, { persona: 'reader1', book: { id: 'book', title: 'A shared story' }, mode, index: 0, words: 180, id: 'session' }, 1000);
  return { room, session };
};
const ping = (room, at, changes = {}, people = []) => tickSession(room, { persona: 'reader1', sessionId: 'session', screen: 'reader', bookId: 'book', visible: true, ...changes }, people, at);

test('session clocks pause when hidden and distinguish the bookshelf from reading', () => {
  const { room, session } = begin();
  ping(room, 1000); ping(room, 6000); ping(room, 11000, { screen: 'words' });
  ping(room, 16000, { visible: false }); ping(room, 61000, { visible: true, screen: 'words' });
  finishSession(session, 66000, 4);
  assert.equal(session.readingMs, 10000); assert.equal(session.appMs, 20000);
  assert.equal(session.pageTurns, 4); assert.equal(session.estimatedWords, 180);
});

test('together time requires the partner to be visibly in this same book', () => {
  const { room, session } = begin('together');
  const partner = { id: 'reader2', online: true, screen: 'reader', bookId: 'book', mode: 'together' };
  ping(room, 1000, {}, [partner]); ping(room, 6000, {}, [{ ...partner, screen: 'shelf' }]);
  ping(room, 11000, {}, [{ ...partner, bookId: 'another' }]); ping(room, 16000, {}, [partner]);
  finishSession(session, 21000);
  assert.equal(session.readingMs, 20000); assert.equal(session.togetherMs, 10000);
});

test('rapid flipping earns no word estimates and rereading a passage does not count it twice', () => {
  const { room, session } = begin(); ping(room, 1000);
  visitPassage(room, { bookId: 'book', persona: 'reader1', mode: 'solo', index: 1, words: 200 }, 2000);
  ping(room, 7000); assert.equal(session.estimatedWords, 200);
  visitPassage(room, { bookId: 'book', persona: 'reader1', mode: 'solo', index: 0, words: 180 }, 8000);
  ping(room, 13000); assert.equal(session.estimatedWords, 380);
  visitPassage(room, { bookId: 'book', persona: 'reader1', mode: 'solo', index: 1, words: 200 }, 14000);
  ping(room, 19000); assert.equal(session.estimatedWords, 380); assert.equal(session.passagesRead, 2);
});

test('stale sessions close without counting hours of absence, and finishing is idempotent', () => {
  const { room, session } = begin(); ping(room, 1000); ping(room, 6000);
  expireSessions(room, 2 * 60 * 60000);
  assert.ok(session.endedAt); assert.ok(session.readingMs <= 20000);
  const before = JSON.stringify(session); finishSession(session, 3 * 60 * 60000, 99);
  assert.equal(JSON.stringify(session), before);
});

test('session activity belongs to the correct reader and book', () => {
  const { room, session } = begin();
  sessionActivity(room, 'reader2', 'book', 'wordsDefined');
  sessionActivity(room, 'reader1', 'another', 'wordsDefined');
  sessionActivity(room, 'reader1', 'book', 'wordsDefined');
  sessionActivity(room, 'reader1', 'book', 'phrasesSaved');
  assert.equal(session.wordsDefined, 1); assert.equal(session.phrasesSaved, 1);
});

test('celebrations step up at 5, 10, 15, 30, and 60 minutes and stop escalating after an hour', () => {
  for (const mode of ['solo', 'together']) {
    for (const [minutes, tier] of [[0, 0], [4.99, 0], [5, 1], [10, 2], [15, 3], [30, 4], [60, 5], [180, 5]]) {
      assert.equal(sessionPraise({ mode, readingMs: minutes * 60000, togetherMs: minutes * 60000 }).tier, tier);
    }
  }
  const solo = sessionPraise({ mode: 'solo', readingMs: 600000 });
  const together = sessionPraise({ mode: 'together', togetherMs: 600000 });
  assert.notEqual(solo.title, together.title);
});

test('shareable recaps contain useful statistics and label estimated words', () => {
  const { session } = begin(); session.readingMs = 600000; session.estimatedWords = 450;
  const text = sessionShareText(session, 'Alex', 'Sam');
  assert.match(text, /Alex/); assert.match(text, /10 min reading/); assert.match(text, /~450 words covered/);
  assert.match(text, /A shared story/);
});

test('short annotation notes stay in a bubble; long notes offer the full view', () => {
  assert.equal(annotationPreview([{ id: 'a', note: 'like u' }]).expanded, false);
  assert.equal(annotationPreview([{ id: 'a', note: 'x'.repeat(200) }]).expanded, true);
  assert.equal(annotationPreview([{ id: 'a', note: 'One\ntwo\nthree\nfour' }]).expanded, true);
  assert.equal(annotationPreview([{ id: 'a', note: 'hi' }, { id: 'b', note: 'hello' }]).expanded, false);
});

test('book categories are deduplicated without changing readable labels', () => {
  assert.deepEqual(cleanCategories(['Short stories', ' Darkly funny ', 'Short stories', 6, '']), ['Short stories', 'Darkly funny']);
});
