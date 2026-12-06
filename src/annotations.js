export const normalize = text => text.replace(/\s+/g, ' ').trim();

export function annotatedParagraphs(paragraphs, phrases, words, bookId, index, searchMatch = null) {
  const full = paragraphs.join(' '), spans = [];
  if (searchMatch && searchMatch.start >= 0 && searchMatch.end > searchMatch.start) spans.push({ ...searchMatch, type: 'search' });
  for (const phrase of phrases.filter(p => p.bookId === bookId && p.index === index)) {
    const needle = normalize(phrase.text), start = full.indexOf(needle);
    if (start >= 0) spans.push({ start, end: start + needle.length, type: 'phrase', item: phrase });
  }
  for (const word of words.filter(w => w.occurrences?.some(o => o.bookId === bookId && o.index === index))) {
    const escaped = word.word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(?<![\\p{L}])${escaped}(?![\\p{L}])`, 'giu');
    for (const m of full.matchAll(re)) spans.push({ start: m.index, end: m.index + m[0].length, type: 'word', item: word });
  }
  let offset = 0;
  return paragraphs.map(paragraph => {
    const end = offset + paragraph.length;
    const overlaps = spans.filter(s => s.end > offset && s.start < end);
    const boundaries = [...new Set([offset, end, ...overlaps.flatMap(s => [Math.max(offset, s.start), Math.min(end, s.end)])])].sort((a, b) => a - b);
    const runs = boundaries.slice(0, -1).map((start, i) => ({
      text: full.slice(start, boundaries[i + 1]),
      annotations: overlaps.filter(s => s.start <= start && s.end >= boundaries[i + 1]),
    }));
    offset = end + 1;
    return runs;
  });
}
