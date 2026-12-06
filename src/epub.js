import { unzipSync, strFromU8 } from 'fflate';

const parseXml = text => {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('This EPUB contains a damaged document.');
  return doc;
};
const nodes = (doc, tag) => [...doc.querySelectorAll('*')].filter(node => node.localName?.split(':').at(-1) === tag);
const tidy = s => s.replace(/\s+/g, ' ').trim();
const resolve = (base, href) => {
  try { return decodeURIComponent(new URL(href, 'https://epub.local/' + base).pathname.slice(1)); }
  catch { throw new Error('This EPUB contains an unreadable file path.'); }
};

export function makePassages(paragraphs, chapter) {
  const passages = [];
  let parts = [], count = 0;
  const flush = () => { if (parts.length) passages.push({ chapter, paragraphs: parts }); parts = []; count = 0; };
  for (const paragraph of paragraphs) {
    const words = paragraph.split(/\s+/);
    if (words.length > 220) {
      flush();
      for (let i = 0; i < words.length; i += 180) passages.push({ chapter, paragraphs: [words.slice(i, i + 180).join(' ')] });
      continue;
    }
    if (count + words.length > 220) flush();
    parts.push(paragraph); count += words.length;
    if (count >= 160) flush();
  }
  flush();
  return passages;
}

// Groups a document's text blocks into chapters using contents-entry anchors
// (id="…" or <a name="…">). Blocks before the first anchor keep the file's title.
function splitByAnchors(doc, blocks, marks, chapter) {
  if (!marks?.size) return [{ chapter, blocks }];
  const blockSet = new Set(blocks), labelOf = new Map();
  let current = chapter;
  for (const el of doc.body.querySelectorAll('*')) {
    const key = el.getAttribute('id') || (el.tagName.toLowerCase() === 'a' ? el.getAttribute('name') : null);
    if (key && marks.has(key)) {
      current = marks.get(key);
      for (let up = el; up && up !== doc.body; up = up.parentElement) if (blockSet.has(up)) { labelOf.set(up, current); break; }
    }
    if (blockSet.has(el) && !labelOf.has(el)) labelOf.set(el, current);
  }
  const runs = [];
  for (const block of blocks) {
    const label = labelOf.get(block) || chapter;
    if (runs.at(-1)?.chapter === label) runs.at(-1).blocks.push(block);
    else runs.push({ chapter: label, blocks: [block] });
  }
  return runs.length ? runs : [{ chapter, blocks }];
}

export async function parseEpub(file) {
  if (!file.name.toLowerCase().endsWith('.epub')) throw new Error('Please choose an .epub book.');
  if (file.size > 25 * 1024 * 1024) throw new Error('Please choose an EPUB under 25 MB.');
  let expanded = 0, files;
  try {
    files = unzipSync(new Uint8Array(await file.arrayBuffer()), { filter: entry => {
      const needed = /\.(xml|opf|xhtml|html|htm|ncx)$/i.test(entry.name) || entry.name === 'mimetype';
      if (!needed) return false;
      expanded += entry.originalSize;
      if (expanded > 60 * 1024 * 1024 || entry.originalSize > 8 * 1024 * 1024) throw new Error('This EPUB expands to a very large file.');
      return true;
    } });
  } catch (error) { throw new Error(error.message.includes('very large') ? error.message : 'We couldn’t open this EPUB. The file may be damaged or protected.'); }
  const get = path => { if (!files[path]) throw new Error('This EPUB is missing part of its contents.'); return strFromU8(files[path]); };
  if (files['META-INF/encryption.xml']) {
    const encryption = get('META-INF/encryption.xml');
    if (/aes|adobe\.com\/adept/i.test(encryption)) throw new Error('This EPUB is copy-protected. Please upload a DRM-free copy.');
  }
  const container = parseXml(get('META-INF/container.xml'));
  const root = nodes(container, 'rootfile')[0]?.getAttribute('full-path');
  if (!root) throw new Error('This EPUB has no book manifest.');
  const opf = parseXml(get(root));
  const title = tidy(nodes(opf, 'title')[0]?.textContent || file.name.replace(/\.epub$/i, ''));
  const author = nodes(opf, 'creator').map(n => tidy(n.textContent)).join(', ') || 'Unknown author';
  const manifest = Object.fromEntries(nodes(opf, 'item').map(item => [item.getAttribute('id'), { href: resolve(root, item.getAttribute('href')), properties: item.getAttribute('properties') || '' }]));
  // titles: first contents label per file. anchors: labels for #fragments, so a
  // single-file book (e.g. a Kindle conversion) can still be split into chapters.
  const titles = {}, anchors = {};
  const addEntry = (base, href, label) => {
    const hash = href.indexOf('#');
    if (!label || hash === 0) return;
    const path = resolve(base, hash > 0 ? href.slice(0, hash) : href);
    let fragment = hash > 0 ? href.slice(hash + 1) : '';
    try { fragment = decodeURIComponent(fragment); } catch {}
    titles[path] ||= label;
    if (fragment) (anchors[path] ||= new Map()).has(fragment) || anchors[path].set(fragment, label);
  };
  const navItem = Object.values(manifest).find(i => i.properties.split(' ').includes('nav'));
  if (navItem && files[navItem.href]) {
    const nav = new DOMParser().parseFromString(get(navItem.href), 'text/html');
    for (const link of nav.querySelectorAll('nav a[href]')) addEntry(navItem.href, link.getAttribute('href'), tidy(link.textContent));
  }
  const ncxItem = Object.values(manifest).find(i => i.href.endsWith('.ncx'));
  if (ncxItem && files[ncxItem.href]) {
    const ncx = parseXml(get(ncxItem.href));
    for (const point of nodes(ncx, 'navPoint')) {
      const src = nodes(point, 'content')[0]?.getAttribute('src'), label = nodes(point, 'text')[0]?.textContent;
      if (src && label) addEntry(ncxItem.href, src, tidy(label));
    }
  }
  const passages = [];
  const spine = nodes(opf, 'itemref').filter(ref => ref.getAttribute('linear') !== 'no').map(ref => manifest[ref.getAttribute('idref')]).filter(item => item && !item.properties.includes('nav'));
  // Only one-file books (e.g. Kindle/Calibre conversions) are split at contents anchors;
  // multi-file books keep one chapter per file so in-story sub-headings don't clutter the contents.
  const splitAnchors = spine.length === 1;
  for (const item of spine) {
    const doc = new DOMParser().parseFromString(get(item.href), 'text/html');
    doc.querySelectorAll('script,style,nav,noscript,iframe,object,svg').forEach(n => n.remove());
    const chapter = titles[item.href] || tidy(doc.querySelector('h1,h2,h3')?.textContent || doc.title || `Part ${passages.length + 1}`);
    const blocks = [...doc.body.querySelectorAll('p,li,blockquote,pre,h1,h2,h3,h4')].filter(n => !n.querySelector('p,li,blockquote,pre,h1,h2,h3,h4'));
    const runs = splitByAnchors(doc, blocks, splitAnchors ? anchors[item.href] : null, chapter);
    if (!runs.some(run => run.blocks.some(n => tidy(n.textContent)))) runs.splice(0, runs.length, { chapter, blocks: [], fallback: tidy(doc.body.textContent) });
    for (const run of runs) {
      const paragraphs = run.fallback ? [run.fallback] : run.blocks.map(n => tidy(n.textContent)).filter(Boolean);
      if (!paragraphs.length) continue;
      if (paragraphs[0] === run.chapter && paragraphs.length > 1) paragraphs.shift();
      passages.push(...makePassages(paragraphs, run.chapter));
    }
  }
  if (!passages.length) throw new Error('This EPUB has no readable text. Illustrated-only books aren’t supported yet.');
  return { title, author, passages };
}
