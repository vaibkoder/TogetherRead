import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { findDefinition, DICTIONARY_VERSION } from '../src/dictionary.js';

const loaded = new Map();
const load = async key => {
  if (!loaded.has(key)) loaded.set(key, JSON.parse(await readFile(new URL(`../assets/dictionary/${DICTIONARY_VERSION}/${key}.json`, import.meta.url), 'utf8')));
  return loaded.get(key);
};

test('downloaded dictionary assets retain licensing and match every pinned checksum', async () => {
  const manifest = JSON.parse(await readFile(new URL('../src/dictionary-manifest.json', import.meta.url), 'utf8'));
  assert.ok(manifest.entries > 150000);
  for (const [key, entry] of Object.entries(manifest.shards)) {
    const data = await readFile(new URL(`../assets/dictionary/${DICTIONARY_VERSION}/${key}.json`, import.meta.url));
    assert.equal(data.byteLength, entry.bytes);
    assert.equal(createHash('sha256').update(data).digest('hex'), entry.sha256);
    assert.match(data.toString('utf8').slice(0, 2000), /WordNet 3.0 Copyright 2006/);
  }
});

test('real dictionary entries include literary words and irregular or inflected forms', async () => {
  for (const word of ['serendipity', 'ephemeral', 'melancholy', 'ineffable', 'children', 'went', 'quietly', 'wandered', 'books']) {
    const definition = await findDefinition(word, load);
    assert.ok(definition?.meanings.length, word);
    assert.equal(definition.source, 'WordNet 3.0');
    assert.ok(definition.meanings.every(m => m.definition.length > 0));
  }
  assert.equal((await findDefinition('children', load)).lemma, 'child');
  assert.equal(await findDefinition('zzzxxyyqqqnotaword', load), null);
});

test('browser dictionary sections remain available from local cache without another network request', async () => {
  const nativeFetch = globalThis.fetch, nativeCaches = globalThis.caches;
  const stored = new Map(); let calls = 0;
  globalThis.caches = { open: async () => ({ match: async path => stored.get(path)?.clone(), put: async (path, response) => { stored.set(path, response.clone()); } }) };
  globalThis.fetch = async path => { calls++; assert.match(path, /^\/api\/dictionary\/wordnet-3.0-v1\//); return Response.json(await load(path.split('/').at(-1))); };
  try {
    const first = await import('../src/dictionary-browser.js?first');
    assert.ok((await first.lookupLocalWord('serendipity')).meanings.length);
    assert.equal(calls, 1);
    globalThis.fetch = async () => { throw new Error('Offline'); };
    const reopened = await import('../src/dictionary-browser.js?reopened');
    assert.ok((await reopened.lookupLocalWord('serendipity')).meanings.length);
  } finally { globalThis.fetch = nativeFetch; globalThis.caches = nativeCaches; }
});
