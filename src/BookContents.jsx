import React, { useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, List, Search } from 'lucide-react';
import { indexBook, searchBook } from './book-search.js';

export default function BookContents({ book, index, mode, history, busy, onJump, onHistory }) {
  const [tab, setTab] = useState('chapters'), [query, setQuery] = useState(''), [matchCase, setMatchCase] = useState(false), [submitted, setSubmitted] = useState(null), [shown, setShown] = useState(40);
  const indexed = useMemo(() => indexBook(book.passages), [book.id]);
  const chapters = useMemo(() => {
    const list = [];
    book.passages.forEach((passage, i) => {
      if (!i || book.passages[i - 1].chapter !== passage.chapter) { if (list.length) list.at(-1).end = i - 1; list.push({ title: passage.chapter, index: i, end: book.passages.length - 1 }); }
    });
    return list;
  }, [book.id]);
  const results = useMemo(() => submitted ? searchBook(indexed, submitted.query, submitted.matchCase) : [], [indexed, submitted]);
  return <>
    <span className="eyebrow">FIND YOUR PLACE</span><h2>Contents</h2>
    <div className="jump-history"><button className="secondary" disabled={busy || !history?.back.length} onClick={() => onHistory('back')}><ArrowLeft size={15} /> Back to last position</button><button className="secondary" disabled={busy || !history?.forward.length} onClick={() => onHistory('forward')}><ArrowRight size={15} /> Forward</button></div>
    <p className="contents-hint">{mode === 'together' ? 'Jumps move both readers. You can return to the place you left.' : 'Explore the book, then return to the place you left.'}</p>
    <div className="segmented contents-tabs"><button className={tab === 'chapters' ? 'selected' : ''} onClick={() => setTab('chapters')}><List size={15} /> Chapters</button><button className={tab === 'search' ? 'selected' : ''} onClick={() => setTab('search')}><Search size={15} /> Search this book</button></div>
    {tab === 'chapters' ? <div className="chapter-list">{chapters.map(chapter => <button disabled={busy} className={index >= chapter.index && index <= chapter.end ? 'current' : ''} key={chapter.index} onClick={() => onJump({ index: chapter.index, scrollTop: 0 })}><span>{chapter.title}</span><small>{chapter.index + 1}</small></button>)}</div> : <div className="book-search">
      <form onSubmit={event => { event.preventDefault(); setSubmitted({ query: query.trim(), matchCase }); setShown(40); }}><label htmlFor="book-search-query">An exact word or phrase</label><div><input id="book-search-query" type="search" value={query} maxLength={200} onChange={event => setQuery(event.target.value)} placeholder="Find a word or phrase…" autoFocus /><button className="primary" disabled={!query.trim()} type="submit"><Search size={15} /> Search</button></div><label className="match-case"><input type="checkbox" checked={matchCase} onChange={event => { const value = event.target.checked; setMatchCase(value); if (submitted) setSubmitted({ ...submitted, matchCase: value }); }} /> Match case</label></form>
      {submitted && <p className="search-result-count" role="status">{results.length ? `${results.length.toLocaleString()} exact ${results.length === 1 ? 'match' : 'matches'}` : 'No exact matches.'}</p>}
      <div className="book-search-results">{results.slice(0, shown).map(result => <button key={result.start} disabled={busy} onClick={() => onJump({ index: result.index, scrollTop: 0, match: result, alignMatch: true })}><span>{book.passages[result.index].chapter}<small>Passage {result.index + 1}</small></span><p>{result.start > 65 && '…'}{indexed.text.slice(Math.max(0, result.start - 65), result.start)}<mark>{indexed.text.slice(result.start, result.end)}</mark>{indexed.text.slice(result.end, result.end + 75)}{result.end + 75 < indexed.text.length && '…'}</p></button>)}</div>
      {results.length > shown && <button className="secondary full" onClick={() => setShown(value => value + 40)}>Show more matches</button>}
    </div>}
  </>;
}
