// v1.159.0 — the thin strip along the top of the software with the platform owner's notice scrolling across it.
// Shows nothing when there is no notice. Pauses under the pointer; the X hides it until the notice changes.
import { useEffect, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { NOTICE_TONES, fetchMyNotices, type Notice } from '@/lib/platformNotices';
import { cn } from '@/lib/utils';

const HIDE_KEY = 'dt-notice-hidden';
const REFRESH_MS = 10 * 60 * 1000;

export default function NoticeTicker() {
  const [notices, setNotices] = useState<Notice[]>([]);
  const [hidden, setHidden] = useState(() => { try { return sessionStorage.getItem(HIDE_KEY) || ''; } catch { return ''; } });

  useEffect(() => {
    let alive = true;
    const load = () => { void fetchMyNotices().then(l => { if (alive) setNotices(l); }).catch(() => { /* keeps the last list */ }); };
    load();
    const t = setInterval(load, REFRESH_MS);
    const onFocus = () => load();
    window.addEventListener('focus', onFocus);
    return () => { alive = false; clearInterval(t); window.removeEventListener('focus', onFocus); };
  }, []);

  const signature = useMemo(() => notices.map(n => `${n.id}:${n.message}`).join('|'), [notices]);
  if (!notices.length || hidden === signature) return null;
  const tone = NOTICE_TONES[notices[0].tone];
  // one long line: every notice in turn, twice, so the loop has no gap
  const items = notices.map(n => (
    <span key={n.id} className={cn('mx-8 inline-block', n.bold && 'font-bold')} dir="auto">{n.message}</span>
  ));
  return (
    <div data-notice-ticker className={cn('relative flex h-6 shrink-0 items-center overflow-hidden text-xs', tone.className)} role="status" aria-live="polite">
      <div className="dt-notice-track flex min-w-max items-center whitespace-nowrap" data-notice-track>
        <div className="flex items-center">{items}</div>
        <div className="flex items-center" aria-hidden="true">{items}</div>
      </div>
      <button type="button" aria-label="Hide this notice" data-notice-hide
        onClick={() => { setHidden(signature); try { sessionStorage.setItem(HIDE_KEY, signature); } catch { /* private mode */ } }}
        className="absolute right-0 top-0 flex h-6 w-6 items-center justify-center bg-black/25 hover:bg-black/40"><X className="h-3 w-3" /></button>
      <style>{`
        .dt-notice-track { animation: dt-notice-scroll 40s linear infinite; }
        [data-notice-ticker]:hover .dt-notice-track { animation-play-state: paused; }
        @keyframes dt-notice-scroll { from { transform: translateX(0); } to { transform: translateX(-50%); } }
        @media (prefers-reduced-motion: reduce) { .dt-notice-track { animation: none; } }
      `}</style>
    </div>
  );
}
