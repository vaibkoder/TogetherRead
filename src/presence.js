export function readerPresence(person, currentBookId = null, connected = true) {
  if (!connected || !person?.online) return { state: 'away', label: 'Away' };
  if (person.screen === 'reader' && person.bookId) {
    if (!currentBookId || person.bookId === currentBookId) return { state: 'reading', label: currentBookId ? 'In this book' : 'Reading a book' };
    return { state: 'around', label: 'Reading a different book' };
  }
  const labels = { shelf: 'At the bookshelf', words: 'In our dictionary', phrases: 'In saved phrases', waiting: 'Waiting to read' };
  return { state: 'around', label: labels[person.screen] || 'In the app' };
}
