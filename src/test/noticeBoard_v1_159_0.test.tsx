// v1.159.0 — the notice board: the platform owner writes a line in Super Admin → Notices and it scrolls along the top of the software.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';

const state = vi.hoisted(() => ({ rows: [] as any[], fail: false, inserted: [] as any[] }));
const chain = (table: string) => {
  const q: any = {
    select: () => q, order: () => q, limit: () => Promise.resolve(state.fail ? { data: null, error: { message: 'offline' } } : { data: state.rows, error: null }),
    insert: (r: any) => { state.inserted.push(r); return Promise.resolve({ error: null }); },
    update: () => ({ eq: () => Promise.resolve({ error: null }) }),
    delete: () => ({ eq: () => Promise.resolve({ error: null }) }),
  };
  return q;
};
vi.mock('@/lib/supabase', async (orig) => ({ ...(await orig<typeof import('@/lib/supabase')>()), sb: () => ({ from: chain }) }));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn(), message: vi.fn(), warning: vi.fn() }) }));

const row = (o: any = {}) => ({ id: 'n1', message: 'Eid Mubarak!', bold: true, tone: 'good', tenant_id: null, active: true, starts_at: '2020-01-01T00:00:00Z', ends_at: null, created_at: '2026-12-27T00:00:00Z', ...o });

describe('the migration', () => {
  const sql = readFileSync('supabase/migrations/20261227100000_v1_159_0_platform_notices.sql', 'utf8');
  it('lets a restaurant only READ what is meant for it, and only a super admin write', () => {
    expect(sql).toContain('enable row level security');
    expect(sql).toMatch(/for all to authenticated using \(public\.is_super_admin\(\)\) with check \(public\.is_super_admin\(\)\)/);
    expect(sql).toMatch(/for select to authenticated/);
    expect(sql).toContain('tenant_id = public.auth_tenant_id()');
    expect(sql).toContain('revoke all on public.platform_notices from public, anon;');
  });
});

describe('the library', () => {
  beforeEach(() => { state.rows = []; state.fail = false; state.inserted = []; localStorage.clear(); });
  it('keeps only live notices, and falls back to the last copy offline', async () => {
    const { fetchMyNotices } = await import('@/lib/platformNotices');
    state.rows = [row(), row({ id: 'n2', active: false }), row({ id: 'n3', ends_at: '2020-02-01T00:00:00Z' }), row({ id: 'n4', tone: 'weird' })];
    const live = await fetchMyNotices();
    expect(live.map(n => n.id)).toEqual(['n1', 'n4']);
    expect(live[1].tone).toBe('info');
    state.fail = true;
    expect((await fetchMyNotices()).map(n => n.id)).toEqual(['n1', 'n4']);
  });
  it('refuses an empty or over-long notice', async () => {
    const { saveNotice } = await import('@/lib/platformNotices');
    await expect(saveNotice({ message: '   ', bold: true, tone: 'info', tenant_id: null, ends_at: null })).rejects.toThrow(/Write the notice/);
    await expect(saveNotice({ message: 'x'.repeat(401), bold: true, tone: 'info', tenant_id: null, ends_at: null })).rejects.toThrow(/400/);
  });
});

describe('the strip', () => {
  beforeEach(() => { cleanup(); state.rows = []; state.fail = false; localStorage.clear(); sessionStorage.clear(); });
  afterEach(() => cleanup());
  it('shows nothing when there is no notice', async () => {
    const { default: Ticker } = await import('@/components/NoticeTicker');
    render(<Ticker />);
    await act(async () => { await new Promise(r => setTimeout(r, 30)); });
    expect(document.querySelector('[data-notice-ticker]')).toBeNull();
  });
  it('scrolls the text in bold, and the X hides it', async () => {
    state.rows = [row()];
    const { default: Ticker } = await import('@/components/NoticeTicker');
    render(<Ticker />);
    await waitFor(() => expect(document.querySelector('[data-notice-ticker]')).toBeTruthy());
    expect(document.querySelector('[data-notice-track]')!.textContent).toContain('Eid Mubarak!');
    expect(document.querySelector('[data-notice-track] .font-bold')).toBeTruthy();
    fireEvent.click(document.querySelector('[data-notice-hide]')!);
    expect(document.querySelector('[data-notice-ticker]')).toBeNull();
  });
});

describe('Super Admin → Notices', () => {
  beforeEach(() => { cleanup(); state.rows = [row()]; state.inserted = []; state.fail = false; });
  afterEach(() => cleanup());
  it('publishes to one restaurant or all, previews the text, and lists what is published', async () => {
    const { default: Screen } = await import('@/components/SuperAdminNotices');
    render(<Screen restaurants={[{ id: 't1', name: 'First Step' }]} />);
    await waitFor(() => expect(document.querySelectorAll('[data-notice-row]')).toHaveLength(1));
    const publish = document.querySelector('[data-notice-publish]') as HTMLButtonElement;
    expect(publish.disabled).toBe(true);
    fireEvent.change(document.querySelector('[data-notice-message]')!, { target: { value: '20% off this week' } });
    expect(document.querySelector('[data-notice-preview]')!.textContent).toBe('20% off this week');
    fireEvent.change(document.querySelector('[data-notice-target]')!, { target: { value: 't1' } });
    fireEvent.change(document.querySelector('[data-notice-tone]')!, { target: { value: 'offer' } });
    fireEvent.click(publish);
    await waitFor(() => expect(state.inserted).toHaveLength(1));
    expect(state.inserted[0]).toMatchObject({ message: '20% off this week', tenant_id: 't1', tone: 'offer', bold: true, active: true });
  });
  it('says so when the notices cannot be loaded', async () => {
    state.fail = true;
    const { default: Screen } = await import('@/components/SuperAdminNotices');
    render(<Screen restaurants={[]} />);
    await waitFor(() => expect(document.querySelector('[data-notices-error]')).toBeTruthy());
  });
});
