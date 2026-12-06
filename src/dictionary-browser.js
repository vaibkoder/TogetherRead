import { DICTIONARY_VERSION, findDefinition } from './dictionary.js';

const memory = new Map();
async function loadShard(key) {
  if (memory.has(key)) return memory.get(key);
  const promise = (async () => {
    const path = `/api/dictionary/${DICTIONARY_VERSION}/${key}`;
    let cache;
    try { cache = await caches.open(`togetherread-${DICTIONARY_VERSION}`); } catch {}
    let response;
    try { response = await cache?.match(path); } catch {}
    if (!response) {
      response = await fetch(path);
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || 'The dictionary could not load. Please try again.');
      }
      try { await cache?.put(path, response.clone()); } catch {}
    }
    return response.json();
  })();
  memory.set(key, promise);
  try { const result = await promise; if (memory.size > 12) memory.delete(memory.keys().next().value); return result; }
  catch (error) { memory.delete(key); throw error; }
}

export const lookupLocalWord = word => findDefinition(word, loadShard);
