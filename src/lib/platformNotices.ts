// v1.159.0 — the notice board: text the platform owner writes in Super Admin → Notices, scrolling along the top of the software.
// A restaurant reads only the notices meant for it (the database enforces it); the last good answer is kept so the line still shows offline.
import { sb } from './supabase';

export type NoticeTone = 'info' | 'good' | 'offer' | 'warn';
export interface Notice {
  id: string; message: string; bold: boolean; tone: NoticeTone;
  tenant_id: string | null; active: boolean; starts_at: string; ends_at: string | null; created_at: string;
}
export const NOTICE_TONES: Record<NoticeTone, { label: string; className: string }> = {
  info: { label: 'Information', className: 'bg-slate-800 text-white' },
  good: { label: 'Congratulations', className: 'bg-emerald-600 text-white' },
  offer: { label: 'Offer / discount', className: 'bg-amber-500 text-black' },
  warn: { label: 'Important', className: 'bg-red-600 text-white' },
};
const CACHE = 'dt-notices-cache-v1';
const TONES = Object.keys(NOTICE_TONES);

const clean = (r: any): Notice => ({
  id: String(r.id), message: String(r.message ?? ''), bold: r.bold !== false,
  tone: (TONES.includes(r.tone) ? r.tone : 'info') as NoticeTone,
  tenant_id: r.tenant_id ?? null, active: r.active !== false,
  starts_at: String(r.starts_at ?? ''), ends_at: r.ends_at ?? null, created_at: String(r.created_at ?? ''),
});
/** Still showing right now? (the database filters too; this covers the offline copy) */
export function isLive(n: Notice, now = Date.now()): boolean {
  return n.active && (!n.starts_at || Date.parse(n.starts_at) <= now) && (!n.ends_at || Date.parse(n.ends_at) > now);
}

/** The notices this restaurant should see now. Falls back to the last copy when offline. */
export async function fetchMyNotices(): Promise<Notice[]> {
  try {
    const { data, error } = await (sb() as any).from('platform_notices').select('*').order('created_at', { ascending: false }).limit(20);
    if (error) throw error;
    const list = ((data ?? []) as any[]).map(clean).filter(n => isLive(n));
    try { localStorage.setItem(CACHE, JSON.stringify(list)); } catch { /* full */ }
    return list;
  } catch {
    try { return (JSON.parse(localStorage.getItem(CACHE) || '[]') as any[]).map(clean).filter(n => isLive(n)); } catch { return []; }
  }
}

// ---- Super Admin
export async function listAllNotices(): Promise<Notice[]> {
  const { data, error } = await (sb() as any).from('platform_notices').select('*').order('created_at', { ascending: false }).limit(200);
  if (error) throw new Error(error.message || 'Could not load the notices');
  return ((data ?? []) as any[]).map(clean);
}
export interface NoticeInput { message: string; bold: boolean; tone: NoticeTone; tenant_id: string | null; ends_at: string | null }
export async function saveNotice(input: NoticeInput): Promise<void> {
  const message = input.message.trim();
  if (!message) throw new Error('Write the notice first');
  if (message.length > 400) throw new Error('Keep it under 400 characters');
  const { error } = await (sb() as any).from('platform_notices').insert({
    message, bold: input.bold, tone: input.tone, tenant_id: input.tenant_id || null, ends_at: input.ends_at || null, active: true,
  });
  if (error) throw new Error(error.message || 'Could not save the notice');
}
export async function setNoticeActive(id: string, active: boolean): Promise<void> {
  const { error } = await (sb() as any).from('platform_notices').update({ active }).eq('id', id);
  if (error) throw new Error(error.message || 'Could not change the notice');
}
export async function deleteNotice(id: string): Promise<void> {
  const { error } = await (sb() as any).from('platform_notices').delete().eq('id', id);
  if (error) throw new Error(error.message || 'Could not delete the notice');
}
