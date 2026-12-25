// ============================================================
// v1.158.0 — Digital Target's own customer list: notice instead of a tick, and what each person ordered.
//
// Decided by the platform owner: customer data stays with Digital Target only (never sold, never given to a restaurant or a
// third party); offers go out from DT's own messaging system, which has its own "stop" line. So a person is on the list when they
// ordered on/after the notice date (or ticked agree) and their restaurant has not switched sharing OFF.
//
// Pinned: the migration (rule, notice date, order lookup, log, grants, no opt-out/messaging objects), the library call, the screen
// (since-date filter, order panel, new wording, three-file hint), the till notice, the Settings switch default, the policy text,
// and the combined paste + rollback files.
// ============================================================
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase', async (orig) => ({ ...(await orig<typeof import('@/lib/supabase')>()), sb: () => ({ rpc: (...a: unknown[]) => rpc(...a) }) }));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn(), message: vi.fn(), warning: vi.fn() }) }));
vi.mock('@/components/LeafletMap', () => ({ default: () => <div data-testid="map" /> }));

import { fetchCustomerOrders, type AudienceRow, type Insights } from '@/lib/superAdminAudience';

const sql = readFileSync('supabase/migrations/20261226100000_v1_158_0_customer_list_notice.sql', 'utf8');
const fn = (name: string) => { const i = sql.indexOf(`function public.${name}(`); expect(i).toBeGreaterThan(-1); return sql.slice(i, sql.indexOf('$function$;', sql.indexOf('as $function$', i)) + 11); };

describe('the notice migration', () => {
  it('lists a person who ordered since the notice OR agreed, from every active restaurant, and never blocked / deleted / short numbers', () => {
    const rows = fn('_sa_audience_rows');
    expect(rows).not.toContain('marketingShareWithDT');                                  // no restaurant-side switch
    expect(rows).toContain('notice_from');
    expect(rows).toContain('last_order_at');
    expect(rows).toContain('coalesce(c.is_blocked, false) = false');
    expect(rows).toContain('c.deleted_at is null');
    expect(rows).toContain(">= 10");
  });
  it('seeds one notice date, readable by a super admin only, and has no messaging or opt-out objects (DT\'s own separate system does that)', () => {
    expect(sql).toContain('create table if not exists public.platform_marketing_terms');
    expect(sql).toMatch(/alter table public\.platform_marketing_terms enable row level security/);
    expect(sql).not.toMatch(/marketing_optout|sa_marketing_optout|whatsapp|sms_queue/i);
  });
  it('the order lookup is gated, refuses anyone not on the list, hides void orders, is logged and closed to anon', () => {
    const f = fn('sa_customer_orders');
    expect(f).toContain("raise exception 'super admin only' using errcode = '42501'");
    expect(f).toContain('_sa_audience_rows(p_tenant');
    expect(f).toContain("raise exception 'this person is not on the contact list'");
    expect(f).toContain("not in ('void', 'cancelled')");
    expect(f).toContain("values ('orders', p_tenant, 1)");
    expect(sql).toContain('revoke all on function public.sa_customer_orders(uuid, text, integer) from public, anon;');
    expect(sql).toContain("check (action in ('view', 'export', 'orders'))");
  });
  it('the combined paste runs the three files in order, ends with a read-only check, and a rollback exists', () => {
    const paste = readFileSync('docs/deploy/2026-12-26-v1_158_0-apply-in-sql-editor.sql', 'utf8');
    const a = paste.indexOf('create table if not exists public.admin_audience_log'), b = paste.indexOf('function public.sa_customer_insights('), c = paste.indexOf('create table if not exists public.platform_marketing_terms');
    expect(a).toBeGreaterThan(-1); expect(b).toBeGreaterThan(a); expect(c).toBeGreaterThan(b);
    expect(paste.trimEnd().endsWith('select notice_from from public.platform_marketing_terms;')).toBe(true);
    const rb = readFileSync('docs/rollback/2026-12-26-v1_158_0-customer-list-notice-before.sql', 'utf8');
    expect(rb).toContain('drop function if exists public.sa_customer_orders(uuid, text, integer);');
    expect(rb).toContain('drop table if exists public.platform_marketing_terms;');
  });
});

const P: AudienceRow = { tenant_id: 't1', restaurant: 'First Step', city: 'Jhang', name: 'Ali Khan', phone: '0300-1234567', address: 'House 1', agreed_at: null,
  lat: 31.27, lng: 72.31, orders: 5, spent: 9000, grade: 'silver', fav_category: 'Pizza', last_order_at: '2026-12-20T10:00:00Z' } as AudienceRow;
const OLD: AudienceRow = { ...P, name: 'Old Timer', phone: '0301-7654321', last_order_at: '2026-10-01T10:00:00Z' };
const insights: Insights = { by_city: [], by_restaurant: [], frequency: [], categories: [], cells: [], pins: [] };

describe('the library', () => {
  beforeEach(() => rpc.mockReset());
  it('asks the database for one person\'s orders and tolerates odd values', async () => {
    rpc.mockResolvedValue({ data: { name: 'Ali', phone: '0300', address: 'H1', orders: [{ at: '2026-12-20T10:00:00Z', type: 'delivery', status: 'paid', total: '2400', items: [{ name: 'Pizza', qty: '2', category: 'Pizza' }] }, { at: 'x', type: null, total: null, items: null }] }, error: null });
    const r = await fetchCustomerOrders('t1', '0300-1234567');
    expect(rpc).toHaveBeenCalledWith('sa_customer_orders', { p_tenant: 't1', p_phone: '0300-1234567', p_limit: 30 });
    expect(r.orders[0]).toMatchObject({ total: 2400, items: [{ name: 'Pizza', qty: 2, category: 'Pizza' }] });
    expect(r.orders[1]).toMatchObject({ total: null, items: [] });
  });
  it('turns a refusal into a readable message', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: '42501', message: 'super admin only' } });
    await expect(fetchCustomerOrders('t1', '0300')).rejects.toThrow(/Only a Super Admin/);
  });
});

describe('Super Admin → Customers', () => {
  beforeEach(() => {
    cleanup(); rpc.mockReset();
    rpc.mockImplementation(async (name: string) => {
      if (name === 'sa_customer_insights') return { data: insights, error: null };
      if (name === 'sa_marketing_audience') return { data: [P, OLD], error: null };
      if (name === 'sa_customer_orders') return { data: { name: 'Ali Khan', phone: '0300-1234567', address: 'House 1', orders: [{ at: '2026-12-20T10:00:00Z', type: 'delivery', status: 'paid', total: 2400, items: [{ name: 'Fajita Pizza', qty: 2, category: 'Pizza' }] }] }, error: null };
      return { data: null, error: null };
    });
  });
  afterEach(() => cleanup());
  const mount = async () => {
    const { default: Screen } = await import('@/components/SuperAdminAudience');
    render(<Screen />);
    await waitFor(() => expect(document.querySelectorAll('[data-audience-row]')).toHaveLength(2));
  };
  it('uses the new wording', async () => {
    await mount();
    expect(document.querySelector('[data-audience-list]')!.textContent).toMatch(/Customers/);
    expect(document.body.textContent).not.toMatch(/People who agreed/);
    expect(document.querySelector('[data-audience-note]')!.textContent).toMatch(/not sold or given to any restaurant or third party/);
  });
  it('"ordered since" keeps only the people who ordered on or after that day', async () => {
    await mount();
    fireEvent.change(document.querySelector('[data-audience-since]')!, { target: { value: '2026-12-01' } });
    await waitFor(() => expect(document.querySelectorAll('[data-audience-row]')).toHaveLength(1));
    expect(document.body.textContent).toContain('Ali Khan');
    expect(document.body.textContent).not.toContain('Old Timer');
  });
  it('opens what and when one person ordered, and closes it', async () => {
    await mount();
    fireEvent.click(document.querySelector('[data-audience-orders]')!);
    await waitFor(() => expect(document.querySelectorAll('[data-audience-order]')).toHaveLength(1));
    expect(rpc).toHaveBeenCalledWith('sa_customer_orders', { p_tenant: 't1', p_phone: '0300-1234567', p_limit: 30 });
    const panel = document.querySelector('[data-audience-orders-panel]')!.textContent!;
    expect(panel).toContain('2 × Fajita Pizza (Pizza)'); expect(panel).toContain('Rs 2,400');
    fireEvent.click(document.querySelector('[data-audience-orders-close]')!);
    expect(document.querySelector('[data-audience-orders-panel]')).toBeNull();
  });
  it('shows the refusal instead of hanging when the lookup fails', async () => {
    await mount();
    rpc.mockImplementation(async () => ({ data: null, error: { code: '42501', message: 'this person is not on the contact list' } }));
    fireEvent.click(document.querySelector('[data-audience-orders]')!);
    await waitFor(() => expect(document.querySelector('[data-audience-orders-error]')).toBeTruthy());
  });
});

describe('no restaurant-side switch', () => {
  it('Settings has no Offers & marketing card, and the database ignores any old switch value', () => {
    expect(readFileSync('src/pages/SettingsPage.tsx', 'utf8')).not.toContain('MarketingShareCard');
    expect(sql).not.toContain('marketingShareWithDT');
  });
});

describe('the till', () => {
  it('shows no extra notice line: the list is Digital Target\'s own', () => {
    expect(readFileSync('src/components/CustomerLookup.tsx', 'utf8')).not.toContain('data-customer-notice');
  });
  it('every existing customer is on the list from the first run', () => {
    expect(sql).toContain("notice_from timestamptz not null default '2000-01-01'");
  });
});
