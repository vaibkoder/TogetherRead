export function placeSelectionBubble(anchor, box, viewport) {
  const gap = 10, width = Math.min(box.width, viewport.width - gap * 2);
  const center = anchor.left + anchor.width / 2;
  const left = Math.max(gap, Math.min(viewport.width - width - gap, center - width / 2));
  const below = anchor.top < box.height + gap * 2;
  const top = Math.max(gap, Math.min(viewport.height - box.height - gap, below ? anchor.bottom + gap : anchor.top - box.height - gap));
  return { left, top, below, arrow: Math.max(16, Math.min(width - 16, center - left)) };
}
