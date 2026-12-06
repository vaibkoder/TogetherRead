import React, { useLayoutEffect, useRef, useState } from 'react';
import { annotationPreview } from './library.js';
import VoicePlayback from './VoicePlayback.jsx';

export default function AnnotationBubble({ anchor, items, profiles, onExpand, onEdit, persona, onOutside, voiceNotes = [] }) {
  const ref = useRef(), [placement, setPlacement] = useState({ left: 8, top: 8, arrow: 24, below: false });
  const preview = annotationPreview(items);
  const clips = voiceNotes.filter(clip => clip.targetType === 'phrase' && items.some(item => item.id === clip.targetId));
  useLayoutEffect(() => {
    if (!ref.current || !anchor?.isConnected) { onOutside(); return; }
    const rect = anchor.getBoundingClientRect(), box = ref.current.getBoundingClientRect();
    const left = Math.max(10, Math.min(window.innerWidth - box.width - 10, rect.left + rect.width / 2 - box.width / 2));
    const below = rect.top < box.height + 20;
    setPlacement({ left, top: below ? Math.min(window.innerHeight - box.height - 10, rect.bottom + 10) : rect.top - box.height - 10, arrow: Math.max(16, Math.min(box.width - 16, rect.left + rect.width / 2 - left)), below });
    const outside = event => { if (!ref.current?.contains(event.target) && !anchor.contains(event.target) && !event.target.closest?.('mark.annotation')) onOutside(event); };
    const key = event => { if (event.key === 'Escape') onOutside(); };
    document.addEventListener('pointerdown', outside, true); document.addEventListener('keydown', key); window.addEventListener('resize', onOutside);
    return () => { document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', key); window.removeEventListener('resize', onOutside); };
  }, [anchor, items, clips.length]);
  return <aside ref={ref} role="dialog" aria-label="Annotation" className={`annotation-bubble ${placement.below ? 'below' : ''}`} style={{ left: placement.left, top: placement.top, '--arrow-left': `${placement.arrow}px` }}>
    {preview.items.map(item => <div key={item.id}><span className={`bubble-author ${item.by}`}>{profiles.find(p => p.id === item.by)?.name}</span><p>{item.preview}{preview.expanded && '…'}</p></div>)}
    <VoicePlayback clips={clips} profiles={profiles} />
    {preview.expanded ? <button className="bubble-more" onClick={onExpand}>… Read the full note{items.length > 1 ? 's' : ''}</button> : items.some(item => item.by === persona) && <button className="bubble-edit" onClick={() => onEdit(items.find(item => item.by === persona))}>Edit my note</button>}
  </aside>;
}
