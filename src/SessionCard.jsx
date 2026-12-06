import React, { useEffect, useState } from 'react';
import { Heart, Share2, Download, Check, Sparkles } from 'lucide-react';
import { sessionPraise, formatSessionTime, sessionShareText } from './sessions.js';

async function cardImage(session, name, partnerName) {
  const canvas = document.createElement('canvas'); canvas.width = 1080; canvas.height = 1260;
  const ctx = canvas.getContext('2d'), praise = sessionPraise(session);
  ctx.fillStyle = '#f8f7f0'; ctx.fillRect(0, 0, 1080, 1260);
  ctx.strokeStyle = '#d6ddc8'; ctx.lineWidth = 2; ctx.strokeRect(45, 45, 990, 1170);
  ctx.fillStyle = '#788668'; ctx.textAlign = 'center'; ctx.font = '24px sans-serif';
  ctx.fillText('TOGETHERREAD', 540, 140);
  ctx.font = '80px Georgia'; ctx.fillText(praise.together ? '♡' : '❧', 540, 270);
  const wrap = (text, y, font, color, width, lineHeight) => {
    ctx.font = font; ctx.fillStyle = color;
    const words = text.split(/\s+/); let line = '';
    for (const word of words) { const next = line ? line + ' ' + word : word; if (ctx.measureText(next).width > width && line) { ctx.fillText(line, 540, y); y += lineHeight; line = word; } else line = next; }
    if (line) ctx.fillText(line, 540, y);
    return y + lineHeight;
  };
  let y = wrap(praise.title, 370, '52px Georgia', '#3f4b36', 850, 65);
  y = wrap(session.bookTitle, y + 30, 'italic 29px Georgia', '#818b73', 850, 40);
  ctx.font = '85px Georgia'; ctx.fillStyle = '#56634c'; ctx.fillText(formatSessionTime(praise.together ? session.togetherMs : session.readingMs), 540, y + 95);
  ctx.font = '24px sans-serif'; ctx.fillText(praise.together ? 'reading together' : 'just you and a good book', 540, y + 135);
  const stats = [[session.pageTurns, 'page turns'], [`~${session.estimatedWords.toLocaleString()}`, 'words covered'], [session.phrasesSaved, 'passages saved'], [session.wordsDefined, 'words looked up']];
  stats.forEach(([value, label], i) => { const x = 310 + (i % 2) * 460, row = y + 245 + Math.floor(i / 2) * 130; ctx.font = '46px Georgia'; ctx.fillStyle = '#56634c'; ctx.fillText(String(value), x, row); ctx.font = '20px sans-serif'; ctx.fillStyle = '#929a85'; ctx.fillText(label, x, row + 37); });
  ctx.fillStyle = '#8c967f'; ctx.font = '23px Georgia'; ctx.fillText(praise.together ? `${name} & ${partnerName}` : name, 540, 1130);
  ctx.font = '18px sans-serif'; ctx.fillText('A little closer, one page at a time.', 540, 1170);
  return new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
}

export default function SessionCard({ session, profiles, close }) {
  const [sharing, setSharing] = useState(false), [message, setMessage] = useState('');
  const [cardBlob, setCardBlob] = useState(null);
  const praise = sessionPraise(session), name = profiles.find(p => p.id === session.persona)?.name || 'Reader', partner = profiles.find(p => p.id !== session.persona)?.name || 'Your partner';
  const shareText = sessionShareText(session, name, partner);
  useEffect(() => { let cancelled = false; setCardBlob(null); cardImage(session, name, partner).then(blob => { if (!cancelled) setCardBlob(blob); }).catch(() => {}); return () => { cancelled = true; }; }, [session.id, name, partner]);
  async function share(downloadOnly = false) {
    setSharing(true); setMessage('');
    try {
      // Prepare the image when the card opens, so native sharing keeps the
      // direct button gesture required by Safari and other mobile browsers.
      const blob = cardBlob;
      const file = blob && new File([blob], 'togetherread-reading.png', { type: 'image/png' });
      if (!downloadOnly && navigator.share) {
        if (file && navigator.canShare?.({ files: [file] })) await navigator.share({ title: 'A little reading win', text: shareText, files: [file] });
        else await navigator.share({ title: 'A little reading win', text: shareText });
      } else if (!downloadOnly && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareText); setMessage('Recap copied. Send it to your person.');
      } else if (blob) {
        const url = URL.createObjectURL(blob), anchor = document.createElement('a'); anchor.href = url; anchor.download = 'togetherread-reading.png'; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 30000); setMessage('Your card is ready to share.');
      } else setMessage('Your browser could not create the card. You can copy the recap below.');
    } catch (error) { if (error.name !== 'AbortError') setMessage('Sharing isn’t available here. Download the card or copy the recap below.'); }
    finally { setSharing(false); }
  }
  return <div className={`session-card tier-${praise.tier}`}>
    <span className="eyebrow">{praise.together ? 'A LITTLE TIME, TOGETHER' : 'YOUR LITTLE READING WIN'}</span>
    <div className="session-emblem">{praise.together ? <Heart size={30} strokeWidth={1.2} /> : <Sparkles size={29} strokeWidth={1.2} />}</div>
    <h2>{praise.title}</h2><p className="session-description">{praise.description}</p>
    <p className="session-book">{session.bookTitle}</p>
    <div className="session-minutes">{formatSessionTime(praise.together ? session.togetherMs : session.readingMs)}<span>{praise.together ? 'reading together' : 'in your book'}</span></div>
    <div className="session-stats">{[[session.pageTurns, 'page turns'], [`~${session.estimatedWords.toLocaleString()}`, 'words covered'], [session.phrasesSaved, 'passages saved'], [session.wordsDefined, 'words looked up']].map(([value, label]) => <div key={label}><strong>{value}</strong><span>{label}</span></div>)}</div>
    <p className="session-footnote">{formatSessionTime(session.readingMs)} in the book · {formatSessionTime(session.appMs)} in the app<br />Word totals are estimates from passages you spent time on.</p>
    <button className="primary full" disabled={sharing} onClick={() => share()}><Share2 size={16} />{praise.together ? 'Share our little win' : `Share with ${partner}`}</button>
    <div className="session-actions"><button className="text-button" disabled={sharing} onClick={() => share(true)}><Download size={13} /> Save card</button><button className="text-button" onClick={close}><Check size={14} /> Back to our shelf</button></div>
    {message && <p className="session-share-message" role="status">{message}</p>}
    <details className="session-copy"><summary>Copy the written recap</summary><textarea readOnly rows={6} value={shareText} onFocus={e => e.target.select()} aria-label="Reading recap to copy" /></details>
  </div>;
}
