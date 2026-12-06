export const DICTIONARY_VERSION = 'wordnet-3.0-v1';
export const DICTIONARY_SOURCE = 'WordNet 3.0';

export function normalizeWord(word) {
  return word.normalize('NFKC').toLowerCase().replaceAll('’', "'").replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '').trim();
}

export function dictionaryShard(word) {
  let hash = 2166136261;
  for (const letter of word) hash = Math.imul(hash ^ letter.codePointAt(0), 16777619) >>> 0;
  return (hash % 64).toString(16).padStart(2, '0');
}

export function wordCandidates(word) {
  const forms = [{ word, parts: null }];
  const add = (candidate, parts) => { if (candidate.length > 1 && !forms.some(f => f.word === candidate)) forms.push({ word: candidate, parts }); };
  if (word.endsWith("'s")) add(word.slice(0, -2), null);
  if (word.endsWith('ies')) add(word.slice(0, -3) + 'y', ['noun', 'verb']);
  if (word.endsWith('ves')) { add(word.slice(0, -3) + 'f', ['noun']); add(word.slice(0, -3) + 'fe', ['noun']); }
  if (word.endsWith('es')) add(word.slice(0, -2), ['noun', 'verb']);
  if (word.endsWith('s')) add(word.slice(0, -1), ['noun', 'verb']);
  for (const suffix of ['ing', 'ed', 'er', 'est']) {
    if (!word.endsWith(suffix)) continue;
    const stem = word.slice(0, -suffix.length), parts = ['ing', 'ed'].includes(suffix) ? ['verb'] : ['adjective', 'adverb'];
    add(stem, parts); add(stem + 'e', parts);
    if (/([^aeiou])\1$/.test(stem)) add(stem.slice(0, -1), parts);
    if (stem.endsWith('i')) add(stem.slice(0, -1) + 'y', parts);
  }
  return forms;
}

// loadShard can read from the browser cache or the app's own R2 bucket.
export async function findDefinition(input, loadShard) {
  const word = normalizeWord(input);
  for (const candidate of wordCandidates(word)) {
    const shard = await loadShard(dictionaryShard(candidate.word));
    const entry = Object.hasOwn(shard.entries, candidate.word) ? shard.entries[candidate.word] : null;
    if (!entry) continue;
    const counts = {}, meanings = [];
    for (const id of entry.senses) {
      const sense = shard.senses[id];
      if (!sense || (candidate.parts && !candidate.parts.includes(sense[0]))) continue;
      const [part, definition, example] = sense;
      if ((counts[part] || 0) >= 3) continue;
      counts[part] = (counts[part] || 0) + 1;
      meanings.push({ part, definition, example });
      if (meanings.length >= 9) break;
    }
    if (meanings.length) return { word, lemma: entry.lemma, phonetic: '', meanings, source: DICTIONARY_SOURCE, sourceUrl: 'https://wordnet.princeton.edu/', dictionaryVersion: DICTIONARY_VERSION };
  }
  return null;
}
