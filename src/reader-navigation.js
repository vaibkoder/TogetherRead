export function tapIntent(start, end, bounds) {
  if (!start || start.cancelled || start.interactive || start.hadSelection || end.hasSelection || start.pointerId !== end.pointerId) return null;
  if (end.time - start.time > 350 || Math.hypot(end.x - start.x, end.y - start.y) > 10 || Math.abs(end.scrollTop - start.scrollTop) > 3) return null;
  if (bounds.width <= 0 || end.x < bounds.left || end.x > bounds.left + bounds.width) return null;
  const fraction = (end.x - bounds.left) / bounds.width;
  return fraction <= 0.3 ? 'previous' : fraction >= 0.7 ? 'next' : 'controls';
}

// Large text can occupy several screens within a shared passage. Turn through
// those screens, with an overlap, before changing the synchronized passage.
export function screenTurn(direction, { top, height, contentHeight }) {
  const maximum = Math.max(0, contentHeight - height);
  if (direction > 0 && maximum - top > 3) return { scrollTop: Math.min(maximum, top + height * 0.88) };
  if (direction < 0 && top > 3) return { scrollTop: Math.max(0, top - height * 0.88) };
  return { passage: direction };
}

// Display turns immediately, then serialize writes against the last confirmed
// revision. Rapid taps update the desired destination while a write is in flight.
export function createNavigationQueue({ initial, send, onDisplay, onCommit, onError, onSettled }) {
  let confirmed = initial, desired = initial.index, running = false, cancelled = false, pending;
  async function flush() {
    running = true;
    try {
      while (!cancelled && desired !== confirmed.index) {
        const target = desired;
        const result = await send({ index: target, revision: confirmed.revision });
        onCommit(result);
        if (cancelled) return;
        confirmed = result.position;
      }
    } catch (error) {
      if (!cancelled) await onError(error);
    } finally {
      running = false;
      if (!cancelled) onSettled();
    }
  }
  return {
    get index() { return desired; },
    move(index) {
      if (cancelled || desired === index) return;
      desired = index;
      onDisplay(index);
      if (!running) pending = flush();
      return pending;
    },
    cancel() { cancelled = true; },
    wait() { return pending || Promise.resolve(); },
  };
}
