// v1.159.0 — Super Admin → Notices: write the line that scrolls along the top of the restaurants' software.
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Loader2, Megaphone, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { NOTICE_TONES, deleteNotice, isLive, listAllNotices, saveNotice, setNoticeActive, type Notice, type NoticeTone } from '@/lib/platformNotices';
import { cn } from '@/lib/utils';

export default function SuperAdminNotices({ restaurants }: { restaurants: { id: string; name: string }[] }) {
  const [list, setList] = useState<Notice[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [bold, setBold] = useState(true);
  const [tone, setTone] = useState<NoticeTone>('info');
  const [target, setTarget] = useState('');
  const [endsOn, setEndsOn] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try { setList(await listAllNotices()); }
    catch (e: any) { setError(e?.message || 'Could not load the notices'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const publish = async () => {
    setBusy(true);
    try {
      await saveNotice({ message, bold, tone, tenant_id: target || null, ends_at: endsOn ? new Date(`${endsOn}T23:59:59`).toISOString() : null });
      toast.success(target ? 'Notice published for that restaurant' : 'Notice published for every restaurant');
      setMessage(''); setEndsOn('');
      await load();
    } catch (e: any) { toast.error(e?.message || 'Could not publish'); }
    finally { setBusy(false); }
  };
  const nameOf = (id: string | null) => (id ? restaurants.find(r => r.id === id)?.name || 'One restaurant' : 'Every restaurant');
  const t = NOTICE_TONES[tone];

  return (
    <div className="space-y-4" data-notices-root>
      <div className="rounded-xl border bg-card p-4">
        <div className="mb-2 flex items-center gap-2 text-sm font-bold"><Megaphone className="h-4 w-4" /> New notice</div>
        <textarea value={message} onChange={e => setMessage(e.target.value)} maxLength={400} rows={2} dir="auto" data-notice-message
          placeholder="e.g. Eid Mubarak from Digital Target!  /  20% off on the yearly plan this week"
          className="w-full rounded-md border bg-background p-2 text-sm" />
        <div className="mt-2 flex flex-wrap items-center gap-3 text-xs">
          <label className="flex items-center gap-1"><input type="checkbox" checked={bold} onChange={e => setBold(e.target.checked)} data-notice-bold /> Bold</label>
          <select value={tone} onChange={e => setTone(e.target.value as NoticeTone)} className="h-8 rounded-md border bg-background px-2" data-notice-tone aria-label="Colour">
            {(Object.keys(NOTICE_TONES) as NoticeTone[]).map(k => <option key={k} value={k}>{NOTICE_TONES[k].label}</option>)}
          </select>
          <select value={target} onChange={e => setTarget(e.target.value)} className="h-8 max-w-[220px] rounded-md border bg-background px-2" data-notice-target aria-label="Show to">
            <option value="">Every restaurant</option>
            {restaurants.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
          <label className="flex items-center gap-1 text-muted-foreground">Until <input type="date" value={endsOn} onChange={e => setEndsOn(e.target.value)} className="h-8 rounded-md border bg-background px-1.5 text-foreground" data-notice-ends /></label>
          <Button size="sm" className="ml-auto" disabled={busy || !message.trim()} onClick={() => void publish()} data-notice-publish>
            {busy ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : null} Publish
          </Button>
        </div>
        <div className="mt-3 text-[10px] uppercase text-muted-foreground">Preview</div>
        <div className={cn('mt-1 flex h-6 items-center overflow-hidden whitespace-nowrap px-3 text-xs', t.className)} data-notice-preview>
          <span className={bold ? 'font-bold' : ''} dir="auto">{message || 'Your notice will scroll like this…'}</span>
        </div>
      </div>

      <div className="rounded-xl border bg-card" data-notices-list>
        <div className="border-b px-3 py-2 text-sm font-bold">Published notices</div>
        {loading ? <div className="flex items-center gap-2 p-4 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading…</div>
          : error ? <div className="p-4 text-xs text-red-600" data-notices-error>{error}</div>
          : list.length === 0 ? <div className="p-4 text-xs text-muted-foreground" data-notices-empty>No notices yet.</div>
          : list.map(n => (
            <div key={n.id} className="flex items-center gap-3 border-t px-3 py-2 text-xs first:border-t-0" data-notice-row>
              <span className={cn('h-3 w-3 shrink-0 rounded-full', NOTICE_TONES[n.tone].className)} />
              <div className="min-w-0 flex-1">
                <div className={cn('truncate', n.bold && 'font-bold')} dir="auto">{n.message}</div>
                <div className="text-[10px] text-muted-foreground">
                  {nameOf(n.tenant_id)}{n.ends_at ? ` · until ${new Date(n.ends_at).toLocaleDateString('en-GB')}` : ''} · {isLive(n) ? 'showing now' : n.active ? 'finished' : 'paused'}
                </div>
              </div>
              <button type="button" className="rounded border px-2 py-1 hover:bg-muted" data-notice-toggle
                onClick={() => void setNoticeActive(n.id, !n.active).then(load).catch(e => toast.error(e.message))}>{n.active ? 'Pause' : 'Resume'}</button>
              <button type="button" aria-label="Delete notice" className="rounded p-1 text-red-600 hover:bg-red-500/10" data-notice-delete
                onClick={() => { if (window.confirm('Delete this notice?')) void deleteNotice(n.id).then(load).catch(e => toast.error(e.message)); }}><Trash2 className="h-3.5 w-3.5" /></button>
            </div>
          ))}
      </div>
    </div>
  );
}
