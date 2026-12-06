import React from 'react';

export default function VoicePlayback({ clips, profiles }) {
  if (!clips.length) return null;
  return <div className="bubble-voices">{clips.map(clip => <div key={clip.id}><span>{clip.label || 'Voice note'} · {profiles.find(person => person.id === clip.by)?.name}</span><audio controls preload="none" src={`/api/voice/${clip.id}`} aria-label={`${clip.label || 'Voice note'} by ${profiles.find(person => person.id === clip.by)?.name}`} /></div>)}</div>;
}
