import { test } from 'node:test';
import assert from 'node:assert/strict';
import { indexBook, searchBook, searchSpan, jumpHistory } from '../src/book-search.js';
import { annotatedParagraphs } from '../src/annotations.js';
import { placeSelectionBubble } from '../src/selection-bubble.js';

test('book search finds exact words and phrases with optional case sensitivity, without fuzzy matches', () => {
  const indexed = indexBook([{ paragraphs: ['Art beside a cart. ART is art. Artistic work is different.', 'We read together. We read apart.'] }]);
  assert.equal(searchBook(indexed, 'art').length, 3);
  assert.equal(searchBook(indexed, 'Art', true).length, 1);
  assert.equal(searchBook(indexed, 'we read together').length, 1);
  assert.equal(searchBook(indexed, 'we red together').length, 0);
  assert.equal(searchBook(indexed, '   ').length, 0);
});

test('book search treats punctuation literally and retains accurate Unicode offsets', () => {
  const indexed = indexBook([{ paragraphs: ['A [note] about a.b and an axb. “café” beside café.'] }]);
  assert.equal(searchBook(indexed, '[note]').length, 1);
  assert.equal(searchBook(indexed, 'a.b').length, 1);
  for (const match of searchBook(indexed, 'café')) assert.equal(indexed.text.slice(match.start, match.end), 'café');
  assert.equal(searchBook(indexed, 'cafe').length, 0);
});

test('exact phrase matches cross paragraph and passage breaks and retain both endpoints', () => {
  const indexed = indexBook([{ paragraphs: ['One quiet', 'night we'] }, { paragraphs: ['read together.'] }]);
  const [match] = searchBook(indexed, 'quiet night we read');
  assert.equal(match.index, 0); assert.equal(match.offset, 4); assert.equal(match.endIndex, 1); assert.equal(match.endOffset, 4);
  assert.deepEqual(searchSpan(match, 0, 18), { start: 4, end: 18 });
  assert.deepEqual(searchSpan(match, 1, 14), { start: 0, end: 4 });
  assert.equal(searchSpan(match, 2, 10), null);
});

test('a search highlight coexists with saved notes and dictionary words without changing book text', () => {
  const paragraphs = ['A quiet word.', 'We read together.'];
  const notes = [{ id: 'p', text: 'quiet word.', bookId: 'b', index: 0 }];
  const words = [{ id: 'w', word: 'word', occurrences: [{ bookId: 'b', index: 0 }] }];
  const output = annotatedParagraphs(paragraphs, notes, words, 'b', 0, { start: 8, end: 12 });
  assert.deepEqual(output.map(runs => runs.map(run => run.text).join('')), paragraphs);
  const word = output[0].find(run => run.text === 'word');
  assert.deepEqual(new Set(word.annotations.map(item => item.type)), new Set(['phrase', 'word', 'search']));
});

test('Back and Forward restore exact saved scroll positions across chapter and search jumps', () => {
  const original = { index: 3, scrollTop: 219 }, chapter = { index: 24, scrollTop: 0 }, match = { index: 90, scrollTop: 133, match: { offset: 42 } };
  let history = jumpHistory(undefined, 'jump', original).history;
  history = jumpHistory(history, 'jump', chapter).history;
  let result = jumpHistory(history, 'back', match); assert.deepEqual(result.target, chapter); history = result.history;
  result = jumpHistory(history, 'back', chapter); assert.deepEqual(result.target, original); history = result.history;
  result = jumpHistory(history, 'forward', original); assert.deepEqual(result.target, chapter); history = result.history;
  result = jumpHistory(history, 'forward', chapter); assert.deepEqual(result.target, match);
  assert.equal(result.history.forward.length, 0);
});

test('return history remembers subsequent reading and a new jump clears the forward branch', () => {
  let history = jumpHistory(undefined, 'jump', { index: 2, scrollTop: 30 }).history;
  const afterReading = { index: 25, scrollTop: 170 };
  const back = jumpHistory(history, 'back', afterReading); assert.equal(back.target.index, 2);
  assert.deepEqual(jumpHistory(back.history, 'forward', { index: 2, scrollTop: 30 }).target, afterReading);
  history = jumpHistory(back.history, 'jump', { index: 2, scrollTop: 50 }).history;
  assert.equal(history.forward.length, 0); assert.equal(history.back.at(-1).scrollTop, 50);
  assert.equal(jumpHistory(undefined, 'back', { index: 0 }).target, undefined);
});

test('recording bubbles fit beside a selection on narrow screens and stay inside the viewport', () => {
  const box = { width: 310, height: 220 }, viewport = { width: 320, height: 600 };
  const above = placeSelectionBubble({ left: 290, width: 20, top: 350, bottom: 370 }, box, viewport);
  assert.equal(above.left, 10); assert.equal(above.top, 120); assert.equal(above.below, false);
  const below = placeSelectionBubble({ left: 0, width: 20, top: 15, bottom: 35 }, box, viewport);
  assert.equal(below.top, 45); assert.equal(below.below, true); assert.equal(below.arrow, 16);
});
