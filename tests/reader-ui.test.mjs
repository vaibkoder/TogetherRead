import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { build } from 'esbuild';
import { parseHTML } from 'linkedom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

const require = createRequire(import.meta.url);

test('the inline Malayalam bubble records, stops, redoes, previews and retries the same saved audio', async () => {
  const assets = fileURLToPath(new URL('../work-assets/', import.meta.url)); await mkdir(assets, { recursive: true });
  const directory = await mkdtemp(join(assets, 'reader-ui-'));
  const previous = new Map(['window', 'document', 'navigator', 'MediaRecorder', 'fetch', 'IS_REACT_ACT_ENVIRONMENT'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  let root;
  try {
    const outfile = join(directory, 'component.mjs');
    await build({ entryPoints: [fileURLToPath(new URL('../src/MalayalamBubble.jsx', import.meta.url))], outfile, bundle: true, platform: 'node', format: 'esm', mainFields: ['module', 'main'], plugins: [{ name: 'shared-react', setup(build) { build.onResolve({ filter: /^react$/ }, () => ({ path: require.resolve('react'), external: true })); } }] });
    const { default: MalayalamBubble } = await import(pathToFileURL(outfile));
    const { window, document } = parseHTML('<html><body><div id="root"></div></body></html>');
    window.innerWidth = 390; window.innerHeight = 800;
    window.HTMLElement.prototype.getBoundingClientRect = () => ({ left: 10, top: 100, right: 320, bottom: 320, width: 310, height: 220 });
    let recordings = 0, releases = 0, writes = [], saved;
    class Recorder {
      static isTypeSupported = type => type === 'audio/webm';
      state = 'inactive'; mimeType = 'audio/wav';
      start() { this.state = 'recording'; }
      stop() { this.state = 'inactive'; queueMicrotask(() => { this.ondataavailable({ data: new Blob(['RIFF....WAVE....recording'], { type: 'audio/wav' }) }); this.onstop(); }); }
    }
    const globals = { window, document, navigator: { mediaDevices: { getUserMedia: async () => { recordings++; return { getTracks: () => [{ stop: () => releases++ }] }; } } }, MediaRecorder: Recorder, IS_REACT_ACT_ENVIRONMENT: true,
      fetch: async (path, options) => { assert.equal(path, '/api/voice/selection'); writes.push(Object.fromEntries(options.body.entries())); return writes.length === 1 ? Response.json({ error: 'Connection interrupted.' }, { status: 503 }) : Response.json({ clip: { id: writes[0].id, targetType: 'word' } }); },
    };
    for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(MalayalamBubble, { origin: { text: 'serendipity', bookId: 'original-book', index: 3, persona: 'reader2' }, anchorRect: { top: 400, bottom: 420, left: 60, width: 100 }, onClose() {}, onSaved: clip => saved = clip })); });
    const button = label => [...document.querySelectorAll('button')].find(item => item.textContent.trim() === label);
    const click = async label => { assert.ok(button(label), `Expected ${label} button`); await act(async () => { button(label).dispatchEvent(new window.Event('click', { bubbles: true })); await new Promise(setImmediate); }); };
    assert.equal(recordings, 1); assert.ok(button('Stop')); assert.equal(writes.length, 0);
    await click('Stop'); assert.ok(document.querySelector('audio[controls]')); assert.ok(button('Redo')); assert.equal(releases, 1);
    await click('Redo'); assert.equal(recordings, 2); assert.equal(document.querySelector('audio'), null);
    await click('Stop'); await click('Save'); assert.match(document.querySelector('[role=alert]').textContent, /here to retry/); assert.ok(document.querySelector('audio'));
    await click('Save'); assert.equal(writes.length, 2); assert.equal(writes[0].id, writes[1].id); assert.equal(writes[1].text, 'serendipity'); assert.equal(writes[1].index, '3'); assert.equal(writes[1].bookId, 'original-book'); assert.equal(saved.id, writes[0].id);
    assert.equal(document.querySelector('.modal-backdrop'), null);
    await act(async () => root.unmount()); root = null; assert.equal(releases, 2);
  } finally {
    if (root) await act(async () => root.unmount());
    for (const [key, descriptor] of previous) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; }
    await rm(directory, { recursive: true, force: true });
  }
});
