export const BOOK_CATEGORIES = ['Short stories', 'Novels', 'Darkly funny', 'Twists & surprises', 'Mystery & suspense', 'Strange & unsettling'];
export function cleanCategories(value) {
  return Array.isArray(value) ? [...new Set(value.filter(v => typeof v === 'string').map(v => v.trim().slice(0, 40)).filter(Boolean))].slice(0, 8) : [];
}
export function annotationPreview(items) {
  const length = items.reduce((n, item) => n + (item.note || '').length, 0);
  const expanded = length > 140 || items.length > 2 || items.some(item => (item.note || '').split('\n').length > 3);
  const visible = expanded ? items.slice(0, 1) : items;
  return { expanded, items: visible.map(item => ({ ...item, preview: (item.note || 'A line worth keeping.').slice(0, expanded ? 125 : 140).trimEnd() })) };
}
