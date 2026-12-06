import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tapIntent, screenTurn, createNavigationQueue } from '../src/reader-navigation.js';
import { readerPresence } from '../src/presence.js';

const bounds = { left: 0, width: 400 };
const start = { pointerId: 1, x: 350, y: 200, time: 0, scrollTop: 0 };
const end = { pointerId: 1, x: 350, y: 200, time: 100, scrollTop: 0 };

test('short taps select left, center, and right book actions', () => {
  assert.equal(tapIntent(start, end, bounds), 'next');
  assert.equal(tapIntent({ ...start, x: 40 }, { ...end, x: 40 }, bounds), 'previous');
  assert.equal(tapIntent({ ...start, x: 200 }, { ...end, x: 200 }, bounds), 'controls');
});

test('selection, annotations, long press, scrolling, dragging, and multi-touch never turn pages', () => {
  for (const changes of [{ hadSelection: true }, { interactive: true }, { cancelled: true }]) assert.equal(tapIntent({ ...start, ...changes }, end, bounds), null);
  for (const changes of [{ hasSelection: true }, { time: 600 }, { x: 290 }, { scrollTop: 80 }, { pointerId: 2 }]) assert.equal(tapIntent(start, { ...end, ...changes }, bounds), null);
});

test('large-text page turns show every screen of a passage with overlap before advancing', () => {
  assert.deepEqual(screenTurn(1, { top: 0, height: 500, contentHeight: 1400 }), { scrollTop: 440 });
  assert.deepEqual(screenTurn(1, { top: 440, height: 500, contentHeight: 1400 }), { scrollTop: 880 });
  assert.deepEqual(screenTurn(1, { top: 880, height: 500, contentHeight: 1400 }), { scrollTop: 900 });
  assert.deepEqual(screenTurn(1, { top: 900, height: 500, contentHeight: 1400 }), { passage: 1 });
  assert.deepEqual(screenTurn(-1, { top: 900, height: 500, contentHeight: 1400 }), { scrollTop: 460 });
  assert.deepEqual(screenTurn(-1, { top: 0, height: 500, contentHeight: 1400 }), { passage: -1 });
});

test('rapid page taps display immediately and save in order with confirmed revisions', async () => {
  const displayed = [], requests = [], resolve = []; let settled = 0;
  const queue = createNavigationQueue({
    initial: { index: 0, revision: 0 },
    send: next => { requests.push(next); return new Promise(done => resolve.push(done)); },
    onDisplay: next => displayed.push(next), onCommit: () => {}, onError: error => { throw error; }, onSettled: () => settled++,
  });
  const finished = queue.move(1); queue.move(2); queue.move(3);
  assert.deepEqual(displayed, [1, 2, 3]);
  assert.deepEqual(requests, [{ index: 1, revision: 0 }]);
  resolve[0]({ position: { index: 1, revision: 1 } });
  await new Promise(done => setImmediate(done));
  assert.deepEqual(requests[1], { index: 3, revision: 1 });
  resolve[1]({ position: { index: 3, revision: 2 } }); await finished;
  assert.equal(settled, 1);
});

test('a conflicting turn reconciles once and does not replay queued turns over the partner', async () => {
  let reject, sends = 0, errors = 0, settled = 0;
  const queue = createNavigationQueue({ initial: { index: 0, revision: 0 }, send: () => { sends++; return new Promise((_, no) => reject = no); }, onDisplay: () => {}, onCommit: () => {}, onError: error => { assert.equal(error.status, 409); errors++; }, onSettled: () => settled++ });
  const finished = queue.move(1); queue.move(2);
  reject(Object.assign(new Error('Conflict'), { status: 409 })); await finished;
  assert.deepEqual({ sends, errors, settled }, { sends: 1, errors: 1, settled: 1 });
});

test('cancelling a book navigation does not change the next book’s visible page', async () => {
  let resolve, settled = 0;
  const queue = createNavigationQueue({ initial: { index: 0, revision: 0 }, send: () => new Promise(done => resolve = done), onDisplay: () => {}, onCommit: () => {}, onError: () => {}, onSettled: () => settled++ });
  const finished = queue.move(1); queue.cancel(); resolve({ position: { index: 1, revision: 1 } }); await finished;
  assert.equal(settled, 0);
});

test('avatars light fully only in the current book and show an intermediate state elsewhere', () => {
  assert.equal(readerPresence({ online: false, screen: 'reader', bookId: 'ours' }, 'ours').state, 'away');
  assert.equal(readerPresence({ online: true, screen: 'shelf' }, 'ours').state, 'around');
  assert.equal(readerPresence({ online: true, screen: 'words', bookId: 'ours' }, 'ours').state, 'around');
  assert.equal(readerPresence({ online: true, screen: 'waiting', bookId: 'ours' }, 'ours').state, 'around');
  assert.equal(readerPresence({ online: true, screen: 'reader', bookId: 'another' }, 'ours').state, 'around');
  assert.equal(readerPresence({ online: true, screen: 'reader', bookId: 'ours' }, 'ours').state, 'reading');
  assert.equal(readerPresence({ online: true, screen: 'reader', bookId: 'ours' }, 'ours', false).state, 'away');
});
