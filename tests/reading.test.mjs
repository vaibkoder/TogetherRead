import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser } from 'linkedom';
import { zipSync, strToU8 } from 'fflate';
import { annotatedParagraphs } from '../src/annotations.js';
import { parseEpub, makePassages } from '../src/epub.js';
globalThis.DOMParser = DOMParser;

test('a saved selection can cross paragraphs and overlap another note without losing text', () => {
  const paragraphs = ['The moon was bright.', 'We read together, across the sea.'];
  const phrases = [
    { id: 'a', bookId: 'b', index: 1, text: 'was bright.\n\nWe read', by: 'reader1' },
    { id: 'c', bookId: 'b', index: 1, text: 'We read together', by: 'reader2' },
  ];
  const output = annotatedParagraphs(paragraphs, phrases, [], 'b', 1);
  assert.equal(output[0].map(r => r.text).join(''), paragraphs[0]);
  assert.equal(output[1].map(r => r.text).join(''), paragraphs[1]);
  const overlap = output[1].find(r => r.text === 'We read');
  assert.equal(overlap.annotations.length, 2);
  assert.equal(annotatedParagraphs(paragraphs, phrases, [], 'b', 2)[0][0].annotations.length, 0);
});

test('learned words are marked only at their discovery locations and at word boundaries', () => {
  const words = [{ word: 'art', occurrences: [{ bookId: 'book', index: 0 }] }];
  const out = annotatedParagraphs(['Art brings us closer. A cart goes by.'], [], words, 'book', 0)[0];
  assert.equal(out.filter(r => r.annotations.length).length, 1);
  assert.equal(out.find(r => r.annotations.length).text, 'Art');
  assert.equal(annotatedParagraphs(['Art'], [], words, 'book', 1)[0][0].annotations.length, 0);
});

test('shared passages preserve the exact word sequence at any preferred text size', () => {
  const paragraphs = [Array.from({ length: 530 }, (_, i) => `word${i}`).join(' '), 'The last line.'];
  const passages = makePassages(paragraphs, 'One');
  assert.equal(passages.flatMap(p => p.paragraphs).join(' '), paragraphs.join(' '));
  assert.ok(passages.every(p => p.paragraphs.join(' ').split(/\s+/).length <= 220));
});

test('EPUB import follows the spine, reads metadata, and excludes scripts', async () => {
  const entries = {
    'mimetype': 'application/epub+zip',
    'META-INF/container.xml': '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" /></rootfiles></container>',
    'OEBPS/content.opf': '<package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Our shared story</dc:title><dc:creator>A. Reader</dc:creator></metadata><manifest><item id="first" href="first.xhtml" /><item id="second" href="second.xhtml" /></manifest><spine><itemref idref="second" /><itemref idref="first" /></spine></package>',
    'OEBPS/first.xhtml': '<html><head><title>One</title></head><body><h1>One</h1><p>First chapter.</p><script>alert("bad")</script></body></html>',
    'OEBPS/second.xhtml': '<html><head><title>Two</title></head><body><h1>Two</h1><p>Second chapter.</p></body></html>',
  };
  const file = new File([zipSync(Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, strToU8(v)])))], 'story.epub');
  const book = await parseEpub(file);
  assert.equal(book.title, 'Our shared story'); assert.equal(book.author, 'A. Reader');
  assert.equal(book.passages[0].chapter, 'Two'); assert.equal(book.passages[0].paragraphs[0], 'Second chapter.');
  assert.ok(!JSON.stringify(book).includes('alert'));
});

test('a single-file EPUB is split into chapters at its contents anchors, keeping every word', async () => {
  const entries = {
    'mimetype': 'application/epub+zip',
    'META-INF/container.xml': '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" /></rootfiles></container>',
    'OEBPS/content.opf': '<package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>One file</dc:title><dc:creator>A. Reader</dc:creator></metadata><manifest><item id="book" href="book.html" /><item id="ncx" href="toc.ncx" /></manifest><spine toc="ncx"><itemref idref="book" /></spine></package>',
    'OEBPS/toc.ncx': '<ncx><navMap><navPoint><navLabel><text>Front</text></navLabel><content src="book.html#top"/></navPoint><navPoint><navLabel><text>Chapter 1</text></navLabel><content src="book.html#c%201"/></navPoint><navPoint><navLabel><text>Chapter 2</text></navLabel><content src="book.html#c2"/></navPoint></navMap></ncx>',
    'OEBPS/book.html': '<html><body><a id="top"/><p>A note before.</p><a id="c 1"/><p>Chapter 1</p><p>The first words.</p><p>More of one.</p><p><a name="c2"></a>Two begins here.</p><p>The end.</p></body></html>',
  };
  const file = new File([zipSync(Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, strToU8(v)])))], 'one.epub');
  const book = await parseEpub(file);
  const chapters = book.passages.map(p => [p.chapter, p.paragraphs]);
  assert.deepEqual(chapters, [['Front', ['A note before.']], ['Chapter 1', ['The first words.', 'More of one.']], ['Chapter 2', ['Two begins here.', 'The end.']]]);
});
