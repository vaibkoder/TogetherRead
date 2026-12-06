// Keep original character offsets so a search result can land on its exact text.
export function indexBook(passages) {
  const starts = [], lengths = []; let offset = 0;
  const text = passages.map(passage => {
    const value = passage.paragraphs.join(' ');
    starts.push(offset); lengths.push(value.length); offset += value.length + 1;
    return value;
  }).join('\n');
  return { text, starts, lengths };
}

function passageAt(starts, offset) {
  let low = 0, high = starts.length - 1;
  while (low < high) { const middle = Math.ceil((low + high) / 2); if (starts[middle] <= offset) low = middle; else high = middle - 1; }
  return low;
}

export function searchBook(index, query, matchCase = false) {
  const trimmed = query.trim(); if (!trimmed) return [];
  const escape = token => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const literal = trimmed.split(/\s+/).map(escape).join('\\s+');
  const wordCharacter = /[\p{L}\p{M}\p{N}_]/u, boundary = "[\\p{L}\\p{M}\\p{N}_'’\\-]";
  const regex = new RegExp(`${wordCharacter.test(trimmed[0]) ? `(?<!${boundary})` : ''}${literal}${wordCharacter.test(trimmed.at(-1)) ? `(?!${boundary})` : ''}`, matchCase ? 'gu' : 'giu');
  return [...index.text.matchAll(regex)].map(match => {
    const start = match.index, end = start + match[0].length, passage = passageAt(index.starts, start), last = passageAt(index.starts, end - 1);
    return { index: passage, offset: start - index.starts[passage], endIndex: last, endOffset: end - index.starts[last], start, end, query: trimmed };
  });
}

export function searchSpan(match, index, paragraphLength) {
  if (!match || index < match.index || index > match.endIndex) return null;
  return { start: index === match.index ? match.offset : 0, end: index === match.endIndex ? match.endOffset : paragraphLength };
}

export function jumpHistory(history, action, current) {
  const back = history?.back || [], forward = history?.forward || [];
  if (action === 'jump') return { history: { back: [...back, current], forward: [] } };
  if (action === 'back' && back.length) return { target: back.at(-1), history: { back: back.slice(0, -1), forward: [...forward, current] } };
  if (action === 'forward' && forward.length) return { target: forward.at(-1), history: { back: [...back, current], forward: forward.slice(0, -1) } };
  return { history: { back, forward } };
}
