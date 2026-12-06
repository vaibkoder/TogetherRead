export const SESSION_IDLE_MS = 5 * 60000;
const MAX_TICK_MS = 15000;
const MIN_PASSAGE_MS = 5000;

export function sessionFor(room, persona) {
  return (room.sessions || []).find(s => s.persona === persona && !s.endedAt);
}

function accrue(session, at) {
  const delta = Math.max(0, Math.min(MAX_TICK_MS, at - session.lastPingAt));
  if (session.lastVisible) session.appMs += delta;
  if (session.lastReading) {
    session.readingMs += delta;
    const key = String(session.currentIndex);
    const visit = session.visits[key] ||= { ms: 0, words: session.currentWords || 0, counted: false };
    visit.ms += delta;
    if (!visit.counted && visit.ms >= MIN_PASSAGE_MS) { visit.counted = true; session.estimatedWords += visit.words; session.passagesRead++; }
  }
  if (session.lastTogether) session.togetherMs += delta;
  session.lastPingAt = at;
}

export function finishSession(session, at, turns) {
  if (session.endedAt) return session;
  accrue(session, at);
  if (Number.isInteger(turns)) session.pageTurns = Math.max(session.pageTurns, Math.min(100000, turns));
  session.endedAt = at;
  session.lastVisible = false; session.lastReading = false; session.lastTogether = false;
  delete session.visits;
  return session;
}

export function expireSessions(room, at) {
  for (const session of room.sessions || []) {
    if (!session.endedAt && at - session.lastActiveAt >= SESSION_IDLE_MS) finishSession(session, Math.min(at, session.lastPingAt + MAX_TICK_MS));
  }
}

export function startSession(room, { persona, book, mode, index, words, id }, at) {
  room.sessions ||= [];
  expireSessions(room, at);
  const previous = sessionFor(room, persona);
  if (previous?.bookId === book.id && previous.mode === mode) return previous;
  if (previous) finishSession(previous, at);
  const session = { id, persona, bookId: book.id, bookTitle: book.title, mode, startedAt: at, lastPingAt: at, lastActiveAt: at, endedAt: null,
    appMs: 0, readingMs: 0, togetherMs: 0, pageTurns: 0, estimatedWords: 0, passagesRead: 0, phrasesSaved: 0, wordsDefined: 0,
    currentIndex: index, currentWords: words, lastVisible: false, lastReading: false, lastTogether: false, visits: {},
  };
  room.sessions.unshift(session);
  return session;
}

export function tickSession(room, data, people, at) {
  const session = (room.sessions || []).find(s => s.id === data.sessionId && s.persona === data.persona && !s.endedAt);
  if (!session) return;
  if (at - session.lastActiveAt >= SESSION_IDLE_MS) { finishSession(session, Math.min(at, session.lastPingAt + MAX_TICK_MS), data.pageTurns); return; }
  accrue(session, at);
  if (Number.isInteger(data.pageTurns)) session.pageTurns = Math.max(session.pageTurns, Math.min(100000, data.pageTurns));
  session.lastVisible = data.visible === true;
  session.lastReading = session.lastVisible && data.screen === 'reader' && data.bookId === session.bookId;
  const partner = people.find(p => p.id !== data.persona);
  session.lastTogether = session.lastReading && session.mode === 'together' && !!partner?.online && partner.screen === 'reader' && partner.bookId === session.bookId && partner.mode !== 'solo';
  if (session.lastVisible) session.lastActiveAt = at;
}

export function visitPassage(room, { bookId, persona, mode, index, words }, at) {
  for (const session of room.sessions || []) {
    if (session.endedAt || session.bookId !== bookId || session.mode !== mode || (mode === 'solo' && session.persona !== persona)) continue;
    accrue(session, at);
    session.currentIndex = index; session.currentWords = words;
  }
}

export function sessionActivity(room, persona, bookId, kind) {
  const session = sessionFor(room, persona);
  if (session && session.bookId === bookId && ['phrasesSaved', 'wordsDefined'].includes(kind)) session[kind]++;
}

export function sessionPraise(session) {
  const minutes = (session.mode === 'together' ? session.togetherMs : session.readingMs) / 60000;
  const tier = minutes < 5 ? 0 : minutes < 10 ? 1 : minutes < 15 ? 2 : minutes < 30 ? 3 : minutes < 60 ? 4 : 5;
  const together = session.mode === 'together';
  const titles = together ? ['A little closer, page by page.', 'A lovely moment together.', 'Two readers, one good rhythm.', 'A story shared. A little closer.', 'Half an hour in your little world.', 'A whole hour, together.'] : ['A page toward your day.', 'A lovely little reading break.', 'You’re finding your rhythm.', 'Lost in a good story.', 'Half an hour, well spent.', 'An hour for your imagination.'];
  const descriptions = together ? ['Even a few minutes together keep this little habit growing.', 'You made a little space for each other and a good story.', 'The distance gets a little smaller when you share a story.', 'You gave each other time, attention, and a shared adventure.', 'A generous stretch of time, shared between the pages.', 'What a lovely way to spend an hour with your person.'] : ['A small step still counts toward your daily reading habit.', 'You made time for your book. That’s a little win worth keeping.', 'A good reading rhythm is growing, one visit at a time.', 'You gave your imagination room to wander.', 'You made a generous pocket of time for a story.', 'An hour of reading is a lovely gift to yourself.'];
  return { tier, title: titles[tier], description: descriptions[tier], minutes, together };
}

export const formatSessionTime = milliseconds => milliseconds < 60000 ? '<1 min' : `${Math.floor(milliseconds / 60000)} min`;

export function sessionShareText(session, name, partnerName) {
  const praise = sessionPraise(session);
  const reader = praise.together ? `${name} & ${partnerName}` : name;
  return `${reader} · TogetherRead\n${praise.title}\n“${session.bookTitle}”\n${formatSessionTime(praise.together ? session.togetherMs : session.readingMs)} ${praise.together ? 'together' : 'reading'} · ${session.pageTurns} page turns · ~${session.estimatedWords.toLocaleString()} words covered\n${session.phrasesSaved} passages saved · ${session.wordsDefined} words looked up`;
}
