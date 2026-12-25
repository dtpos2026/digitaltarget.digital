// ============================================================
// v1.156.0 — the customers on a map: location, orders, categories, premium, and PDF / Excel / CSV.
//
// Asked for: customer data with the address, city, number and the LOCATION the order came from; clicking a customer in the
// software shows them on the customer map; in the Super Admin a Customers section with every restaurant, a map per
// restaurant / city, how often people order, what they order, who is premium — a connected "web" over the map — and the list
// as PDF / Excel / CSV for marketing.
//
// The two-consent rule of v1.155.0 still decides who is NAMED: people are listed, pinned and exported only when they agreed
// and the restaurant allowed it. Everything else on the map is aggregate — circles of at least 3 customers, never one home.
//
// Pinned: the migration (aggregates only, the grid threshold, the gate), the library (insights, locations, three exports,
// formula safety, negative coordinates), the Super Admin screen (map layers, filters, locate, exports, the "second file missing"
// state) and the software's customer map (click to focus, the list, the web, the WhatsApp / Maps links).
// ============================================================
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';

const rpc = vi.hoisted(() => vi.fn());
const toastInfo = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase', async (orig) => ({ ...(await orig<typeof import('@/lib/supabase')>()), sb: () => ({ rpc: (...a: unknown[]) => rpc(...a) }) }));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: toastInfo, message: vi.fn(), warning: vi.fn() }) }));
vi.mock('@/components/LeafletMap', () => ({
  default: (p: { markers: Array<{ id: string; popupHtml?: string }>; circles?: unknown[]; polylines?: unknown[]; focus?: { id: string } | null }) => (
    <div data-testid="map" data-markers={p.markers.length} data-circles={p.circles?.length ?? 0} data-lines={p.polylines?.length ?? 0} data-focus={p.focus?.id ?? ''}
      data-marker-ids={p.markers.map(m => m.id).join('|')} data-popups={p.markers.map(m => m.popupHtml || '').join('\n')} />
  ),
}));

import {
  audienceCsv, audiencePdfBlob, audienceXlsxBlob, csvCell, exportMatrix, fetchInsights, frequencyBuckets, hasLocation, insightsFromCounts,
  isPremium, mapsLink, type AudienceRow, type Insights,
} from '@/lib/superAdminAudience';

const sql = readFileSync('supabase/migrations/20261222110000_v1_156_0_customer_insights.sql', 'utf8');
const fn = (name: string) => { const i = sql.indexOf(`function public.${name}(`); expect(i).toBeGreaterThan(-1); return sql.slice(i, sql.indexOf('$function$;', sql.indexOf('as $function$', i)) + 11); };

// ------------------------------------------------------------------ the migration

describe('the insights migration', () => {
  it('replaces the audience functions (new columns need a new return type) and keeps both yeses for every named person', () => {
    expect(sql).toContain('drop function if exists public.sa_marketing_audience(uuid, text, integer);');
    expect(sql).toContain('drop function if exists public._sa_audience_rows(uuid, text, integer);');
    const rows = fn('_sa_audience_rows');
    expect(rows).toContain("(s.settings ->> 'marketingShareWithDT') = 'true'");
    expect(rows).toContain("d.kind = 'dt-marketing-consent' and d.deleted_at is null");
    expect(rows).toMatch(/join allowed a on a\.tenant_id = c\.tenant_id/);
    expect(rows).toMatch(/join consent k on k\.tenant_id = c\.tenant_id/);
    expect(rows).toContain('coalesce(c.is_blocked, false) = false');
    expect(rows).toContain('c.deleted_at is null');
    // the location of the last delivery and the favourite category come from ONE pass over the picked people's orders, not one scan per person
    expect(rows).toContain("not in ('void', 'cancelled')");
    expect(rows).toContain('distinct on (od.tenant_id, od.k)');
    expect(rows).toMatch(/o\.tenant_id in \(select p\.tenant_id from picked p\)/);
    expect(rows).toContain("when p.spent >= 50000 then 'platinum' when p.spent >= 20000 then 'gold' when p.spent >= 5000 then 'silver'");
  });

  it('the insights are aggregates: no name, number or address, a 3-customer floor on the map grid, super admin only', () => {
    const f = fn('sa_customer_insights');
    expect(f).toContain('if not public.is_super_admin() then');
    expect(f).toContain("errcode = '42501'");
    expect(f).toContain('having count(*) >= 3');
    expect(f).toContain('round(x.lat::numeric, 2)');
    expect(f).not.toMatch(/c\.name|c\.address|\bx\.phone\b|as phone/);
    expect(f).toContain("'by_city'"); expect(f).toContain("'frequency'"); expect(f).toContain("'categories'"); expect(f).toContain("'cells'"); expect(f).toContain("'pins'");
    expect(f).toContain("not in ('void', 'cancelled')");
    expect(f).toContain('limit 2000');
  });

  it('nothing is callable by the public or anonymous; the helper by no one; the rollback removes what it made; no table is altered', () => {
    expect(sql).toContain('revoke all on function public._sa_audience_rows(uuid, text, integer) from public, anon, authenticated;');
    expect(sql).toContain('revoke all on function public.sa_marketing_audience(uuid, text, integer) from public, anon;');
    expect(sql).toContain('revoke all on function public.sa_customer_insights(uuid, text) from public, anon;');
    expect(sql).toContain('grant execute on function public.sa_customer_insights(uuid, text) to authenticated, service_role;');
    expect(sql).not.toMatch(/\balter table\b/i);
    expect(sql).toContain("insert into public.admin_audience_log (action, tenant_id, city, rows_returned) values ('view'");   // the audience is still logged
    const rb = readFileSync('docs/rollback/2026-12-22-v1_156_0-customer-insights-before.sql', 'utf8');
    for (const f of ['sa_customer_insights(uuid, text)', 'sa_marketing_audience(uuid, text, integer)', '_sa_audience_rows(uuid, text, integer)']) expect(rb).toContain(`drop function if exists public.${f};`);
  });
});

// ------------------------------------------------------------------ the library

const P: AudienceRow = {
  tenant_id: 't1', restaurant: 'First Step', city: 'Jhang', name: 'Ali Khan', phone: '0300-1234567', address: 'House 1', agreed_at: '2026-12-01T10:00:00Z',
  lat: 31.2801, lng: 72.3055, location_source: 'last order', orders: 12, spent: 60000, grade: 'platinum', last_order_at: '2026-12-20T10:00:00Z', fav_category: 'Pizza',
};

describe('the library', () => {
  beforeEach(() => rpc.mockReset());

  it('fetchInsights turns the database document into numbers, drops pins without a real coordinate, and passes the filters', async () => {
    rpc.mockResolvedValueOnce({ data: {
      by_city: [{ city: '', restaurants: '1', customers: '10', repeat: 2, premium: 1, orders: '30', spent: '5000.5', located: 4, agreed: 3, reachable: 2 }],
      by_restaurant: [{ tenant_id: 't1', restaurant: 'A', city: 'Jhang', shared: true, customers: 10, repeat: 2, premium: 1, orders: 30, spent: 5000, agreed: 3, reachable: 2 }],
      frequency: [{ bucket: '2-4', customers: '5' }], categories: [{ category: null, qty: '7', orders: 2 }],
      cells: [{ tenant_id: 't1', city: 'Jhang', lat: '31.27', lng: '72.31', customers: 4, orders: 9, spent: 800 }],
      pins: [{ tenant_id: 't1', restaurant: 'A', branch: 'Main', city: 'Jhang', lat: 31.27, lng: 72.31 }, { tenant_id: 't1', restaurant: 'A', branch: 'Bad', city: 'Jhang', lat: null, lng: 72 }],
    }, error: null });
    const r = await fetchInsights({ tenantId: 't1', city: 'Jhang' });
    expect(rpc).toHaveBeenCalledWith('sa_customer_insights', { p_tenant: 't1', p_city: 'Jhang' });
    expect(r.by_city[0]).toMatchObject({ city: 'Unknown', restaurants: 1, customers: 10, orders: 30, spent: 5000.5 });
    expect(r.categories[0]).toEqual({ category: 'Other', qty: 7, orders: 2 });
    expect(r.cells[0]).toMatchObject({ lat: 31.27, lng: 72.31, customers: 4 });
    expect(r.pins).toHaveLength(1);
    rpc.mockResolvedValueOnce({ data: null, error: null });
    expect(await fetchInsights()).toMatchObject({ by_city: [], cells: [], pins: [] });
  });

  it('order-frequency buckets keep their order and show the empty ones', () => {
    expect(frequencyBuckets([{ bucket: '10+', customers: 3 }, { bucket: '1', customers: 8 }]).map(b => [b.bucket, b.customers])).toEqual([['0', 0], ['1', 8], ['2-4', 0], ['5-9', 0], ['10+', 3]]);
  });

  it('a location is a real coordinate: never 0,0, never out of range, never missing', () => {
    expect(hasLocation({ lat: 31.2, lng: 72.3 })).toBe(true);
    expect(hasLocation({ lat: -33.86, lng: 151.2 })).toBe(true);
    expect(hasLocation({ lat: 0, lng: 0 })).toBe(false);
    expect(hasLocation({ lat: 95, lng: 10 })).toBe(false);
    expect(hasLocation({ lat: 10, lng: 200 })).toBe(false);
    expect(hasLocation({ lat: null, lng: 72 })).toBe(false);
    expect(hasLocation({ lat: NaN, lng: 72 })).toBe(false);
    expect(hasLocation({})).toBe(false);
    expect(mapsLink(31.28, 72.3055)).toBe('https://www.google.com/maps?q=31.28,72.3055');
  });

  it('premium is Gold or Platinum', () => {
    expect(['platinum', 'gold', 'silver', 'regular', undefined].map(g => isPremium(g))).toEqual([true, true, false, false, false]);
  });

  it('before the second file is applied, the counts of the first still give cities and restaurants', () => {
    const r = insightsFromCounts([
      { tenant_id: 't1', restaurant: 'A', city: 'Jhang', customers: 100, agreed: 10, shared: true },
      { tenant_id: 't1', restaurant: 'A', city: 'Lahore', customers: 50, agreed: 5, shared: true },
      { tenant_id: 't2', restaurant: 'B', city: 'Jhang', customers: 20, agreed: 4, shared: false },
    ]);
    expect(r.by_city.find(c => c.city === 'Jhang')).toMatchObject({ restaurants: 2, customers: 120, agreed: 14, reachable: 10 });
    expect(r.by_restaurant.find(x => x.tenant_id === 't1')).toMatchObject({ customers: 150, agreed: 15, reachable: 15 });
    expect(r.cells).toEqual([]);
  });

  it('each person exports with WhatsApp, coordinates and a map link — and a person without a location leaves those cells empty', () => {
    const [a, b] = exportMatrix([P, { ...P, name: 'No Pin', lat: null, lng: null, orders: undefined, spent: undefined }]);
    expect(a.slice(0, 9)).toEqual(['Jhang', 'First Step', 'Ali Khan', '0300-1234567', 'https://wa.me/923001234567', 'House 1', 31.2801, 72.3055, 'https://www.google.com/maps?q=31.2801,72.3055']);
    expect(a.slice(9)).toEqual([12, 60000, 'platinum', 'Pizza', '2026-12-20', '2026-12-01']);
    expect(b.slice(6, 9)).toEqual(['', '', '']);
    expect(b[9]).toBe('');
  });

  it('CSV: numbers (including negative coordinates) are not formulas; text that would be one still is neutralised', () => {
    expect(csvCell(-33.86)).toBe('-33.86'); expect(csvCell(60000)).toBe('60000'); expect(csvCell(NaN)).toBe('');
    expect(csvCell('=1+1')).toBe("'=1+1");
    const csv = audienceCsv([{ ...P, lat: -33.86, lng: 151.2 }]);
    expect(csv).toContain(',-33.86,151.2,');
    expect(csv).toContain('Pizza');
  });

  it('Excel: a real workbook with the same columns, formulas written as text', async () => {
    const XLSX = await import('xlsx');
    const blob = await audienceXlsxBlob([P, { ...P, name: '=HYPERLINK("http://x")', phone: '0301-0000000' }]);
    const wb = XLSX.read(await new Response(blob).arrayBuffer());
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[wb.SheetNames[0]]);
    expect(wb.SheetNames).toEqual(['Audience']);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ City: 'Jhang', Name: 'Ali Khan', Orders: 12, Spent: 60000, Grade: 'platinum', 'Favourite category': 'Pizza', Latitude: 31.2801 });
    expect(rows[1].Name).toBe(`'=HYPERLINK("http://x")`);
  });

  it('PDF: a real document with a header', async () => {
    const blob = await audiencePdfBlob([P], 'Marketing audience — Jhang');
    const bytes = new Uint8Array(await new Response(blob).arrayBuffer());
    expect(bytes.length).toBeGreaterThan(1500);
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-');
  });
});

// ------------------------------------------------------------------ the Super Admin screen

const insights: Insights = {
  by_city: [
    { city: 'Jhang', restaurants: 1, customers: 300, repeat: 80, premium: 12, orders: 900, spent: 700000, located: 200, agreed: 40, reachable: 40 },
    { city: 'Lahore', restaurants: 1, customers: 120, repeat: 20, premium: 3, orders: 200, spent: 150000, located: 90, agreed: 10, reachable: 0 },
  ],
  by_restaurant: [
    { tenant_id: 't1', restaurant: 'First Step', city: 'Jhang', shared: true, customers: 300, repeat: 80, premium: 12, orders: 900, spent: 700000, agreed: 40, reachable: 40 },
    { tenant_id: 't2', restaurant: 'Burger Hub', city: 'Lahore', shared: false, customers: 120, repeat: 20, premium: 3, orders: 200, spent: 150000, agreed: 10, reachable: 0 },
  ],
  frequency: [{ bucket: '1', customers: 100 }, { bucket: '2-4', customers: 200 }, { bucket: '10+', customers: 20 }],
  categories: [{ category: 'Pizza', qty: 500, orders: 300 }, { category: 'Burgers', qty: 250, orders: 200 }],
  cells: [{ tenant_id: 't1', city: 'Jhang', lat: 31.27, lng: 72.31, customers: 40, orders: 120, spent: 90000 }, { tenant_id: 't1', city: 'Jhang', lat: 31.3, lng: 72.4, customers: 5, orders: 9, spent: 7000 }],
  pins: [{ tenant_id: 't1', restaurant: 'First Step', branch: 'Main', city: 'Jhang', lat: 31.27, lng: 72.31 }, { tenant_id: 't2', restaurant: 'Burger Hub', branch: 'Main', city: 'Lahore', lat: 31.52, lng: 74.35 }],
};
const people: AudienceRow[] = [
  P,
  { ...P, name: 'Sara', phone: '0301-7654321', lat: 31.29, lng: 72.33, orders: 3, spent: 4000, grade: 'regular', fav_category: 'Burgers', address: 'House 2' },
  { ...P, name: 'No Pin', phone: '0302-1111111', lat: null, lng: null, orders: 1, spent: 500, grade: 'regular', fav_category: 'Pizza', address: null },
];

describe('Super Admin → Customers', () => {
  const wire = (over: Partial<Record<string, unknown>> = {}) => rpc.mockImplementation(async (name: string, args: any) => {
    if (name in over) return over[name] as any;
    if (name === 'sa_customer_insights') {
      // a filtered call comes back narrowed, so the test can see the screen asked
      if (args?.p_tenant === 't2') return { data: { ...insights, cells: [], pins: [insights.pins[1]], by_restaurant: [insights.by_restaurant[1]] }, error: null };
      if (args?.p_city === 'Lahore') return { data: { ...insights, cells: [], pins: [insights.pins[1]] }, error: null };
      return { data: insights, error: null };
    }
    if (name === 'sa_marketing_audience') return { data: people, error: null };
    return { data: null, error: null };
  });
  beforeEach(() => { cleanup(); rpc.mockReset(); toastInfo.mockReset(); });
  afterEach(() => cleanup());

  async function mount() {
    const { default: Screen } = await import('@/components/SuperAdminAudience');
    render(<Screen />);
    await waitFor(() => expect(document.querySelector('[data-audience-root]')).toBeTruthy());
  }
  const map = () => screen.getByTestId('map');
  const card = (n: string) => document.querySelector(`[data-audience-card="${n}"]`)!.textContent;

  it('shows the cards (customers, repeat, premium, agreed, reachable, sharing) for every customer — named or not', async () => {
    wire(); await mount();
    expect(card('Customers')).toBe('420'); expect(card('Repeat customers')).toBe('100'); expect(card('Premium')).toBe('15');
    expect(card('Can be contacted')).toBe('50'); expect(card('Reachable now')).toBe('40'); expect(card('Restaurants sharing')).toBe('1');
  });

  it('draws the restaurants, the people who have a location, the density circles and the web — and the toggle takes the web away', async () => {
    wire(); await mount();
    expect(map().getAttribute('data-markers')).toBe('4');          // 2 restaurants + Ali + Sara (the third has no location)
    expect(map().getAttribute('data-circles')).toBe('2');
    expect(map().getAttribute('data-lines')).toBe('4');            // 2 circles + 2 people, each joined to their restaurant
    expect(map().getAttribute('data-popups')).toContain('wa.me/923001234567');
    expect(map().getAttribute('data-popups')).toContain('likes <b>Pizza</b>');
    expect(map().getAttribute('data-popups')).toContain('google.com/maps?q=31.2801,72.3055');
    fireEvent.click(document.querySelector('[data-audience-web-toggle]')!);
    expect(map().getAttribute('data-lines')).toBe('0');
    fireEvent.click(document.querySelector('[data-audience-web-toggle]')!);
    expect(map().getAttribute('data-lines')).toBe('4');
  });

  it('a restaurant click asks the database for that restaurant and the map follows; clicking again returns to everyone', async () => {
    wire(); await mount();
    fireEvent.click(document.querySelector('[data-audience-restaurant="t2"]')!);
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('sa_customer_insights', { p_tenant: 't2', p_city: null }));
    await waitFor(() => expect(map().getAttribute('data-circles')).toBe('0'));
    expect(document.querySelectorAll('[data-audience-row]')).toHaveLength(0);       // the people are of t1
    expect(document.querySelectorAll('[data-audience-city]')).toHaveLength(2);      // the city table keeps the whole market
    fireEvent.click(document.querySelector('[data-audience-restaurant="t2"]')!);
    await waitFor(() => expect(map().getAttribute('data-circles')).toBe('2'));
  });

  it('a city click filters the people and the breakdowns', async () => {
    wire(); await mount();
    fireEvent.click(document.querySelector('[data-audience-city="Lahore"]')!);
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('sa_customer_insights', { p_tenant: null, p_city: 'Lahore' }));
    expect(document.querySelectorAll('[data-audience-row]')).toHaveLength(0);       // the three named people are in Jhang
  });

  it('shows how often they order and what they order', async () => {
    wire(); await mount();
    const bucket = (b: string) => document.querySelector(`[data-audience-bucket="${b}"]`)!.textContent || '';
    expect(bucket('2-4')).toMatch(/200$/); expect(bucket('1')).toMatch(/100$/); expect(bucket('5-9')).toMatch(/0$/);
    expect(document.querySelector('[data-audience-category="Pizza"]')!.textContent).toContain('500');
    expect(document.querySelector('[data-audience-category="Burgers"]')!.textContent).toContain('250');
  });

  it('lists grade, orders, spend and favourite category; premium-only and category filters narrow it', async () => {
    wire(); await mount();
    const rows = () => Array.from(document.querySelectorAll('[data-audience-row]')).map(r => r.textContent || '');
    expect(rows()).toHaveLength(3);
    expect(rows()[0]).toMatch(/Ali Khan.*platinum.*Pizza/i);
    fireEvent.click(document.querySelector('[data-audience-premium]')!);
    expect(rows()).toHaveLength(3 - 2);                                              // P and the copies of P (platinum) stay; Sara and No Pin are regular
    fireEvent.click(document.querySelector('[data-audience-premium]')!);
    fireEvent.change(document.querySelector('[data-audience-category-filter]')!, { target: { value: 'Burgers' } });
    expect(rows()).toHaveLength(1); expect(rows()[0]).toContain('Sara');
  });

  it('the locate button flies the map to a person; a person with no location says so instead', async () => {
    wire(); await mount();
    const buttons = Array.from(document.querySelectorAll('[data-audience-locate]'));
    fireEvent.click(buttons[0]);
    expect(map().getAttribute('data-focus')).toBe('p:t1:0300-1234567');
    fireEvent.click(buttons[2]);
    expect(toastInfo).toHaveBeenCalled();
    expect(map().getAttribute('data-focus')).toBe('p:t1:0300-1234567');             // unchanged
  });

  it('exports the filtered list as Excel, CSV and PDF and records each in the access log', async () => {
    wire();
    const blobs: Blob[] = [];
    (URL as any).createObjectURL = (b: Blob) => { blobs.push(b); return 'blob:x'; };
    (URL as any).revokeObjectURL = () => {};
    await mount();
    fireEvent.change(document.querySelector('[data-audience-category-filter]')!, { target: { value: 'Pizza' } });
    for (const sel of ['[data-audience-export-xlsx]', '[data-audience-export]', '[data-audience-export-pdf]']) {
      await act(async () => { fireEvent.click(document.querySelector(sel)!); await new Promise(r => setTimeout(r, 50)); });
    }
    await waitFor(() => expect(blobs).toHaveLength(3));
    expect(blobs.map(b => b.type)).toEqual([expect.stringContaining('spreadsheetml'), expect.stringContaining('text/csv'), expect.stringMatching(/pdf/i)]);
    const logged = rpc.mock.calls.filter(c => c[0] === 'sa_audience_log_export');
    expect(logged).toHaveLength(3);
    expect(logged.every(c => c[1].p_rows === 2)).toBe(true);                         // Ali and No Pin like Pizza
  });

  it('with only the first database file applied it still shows the counts and says what the second one adds', async () => {
    wire({ sa_customer_insights: { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.sa_customer_insights' } },
           sa_customer_city_counts: { data: [{ tenant_id: 't1', restaurant: 'First Step', city: 'Jhang', customers: 300, agreed: 40, shared: true }], error: null } });
    await mount();
    expect(document.querySelector('[data-audience-map-missing]')!.textContent).toContain('20261222110000_v1_156_0_customer_insights.sql');
    expect(card('Customers')).toBe('300');
    expect(document.querySelector('[data-audience-frequency]')).toBeNull();
  });

  it('with nothing installed it names both files, in order', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: '42883', message: 'function does not exist' } });
    const { default: Screen } = await import('@/components/SuperAdminAudience');
    render(<Screen />);
    const box = await waitFor(() => { const e = document.querySelector('[data-audience-not-installed]'); expect(e).toBeTruthy(); return e as HTMLElement; });
    const t = box.textContent || '';
    expect(t.indexOf('20261222100000_v1_155_0')).toBeGreaterThan(-1);
    expect(t.indexOf('20261222110000_v1_156_0')).toBeGreaterThan(t.indexOf('20261222100000_v1_155_0'));
  });
});

// ------------------------------------------------------------------ the software's customer map

const TID = '55555555-5555-4555-8555-555555555555';
async function seedStore(customers: unknown[]) {
  const { setTenant } = await import('@/lib/tenant');
  setTenant(TID, 'Sample Restaurant');
  const put = (v: string) => { localStorage.setItem('desi-pos-data', v); localStorage.setItem(`desi-pos-data:${TID}`, v); };
  put(JSON.stringify({
    settings: { name: 'Sample Restaurant', currencySymbol: 'Rs ', restaurantLat: 31.27, restaurantLng: 72.31 },
    users: [{ id: 'a1', name: 'Ayesha', username: 'admin', password: 'x', role: 'admin', isActive: true }],
    categories: [], menuItems: [], orders: [], tables: [], floors: [], kitchens: [], waiters: [], riders: [], creditPayments: [], inventory: [], transactions: [], orderCounter: 1, customers,
  }));
  localStorage.setItem('pos-user-id', 'a1'); localStorage.setItem('pos-user-role', 'admin'); localStorage.setItem('pos-user-name', 'Ayesha');
  window.dispatchEvent(new CustomEvent('pos-tenant-change', { detail: { from: 'test', to: 'test' } }));
}

describe('the customer map in the software', () => {
  const C = [
    { id: 'c1', name: 'Ali Khan', phone: '0300-1234567', addresses: [], fullAddress: 'House 5, Gulberg', city: 'Lahore', lat: 31.5, lng: 74.3, totalOrders: 12, totalSpent: 60000, createdAt: '2026-01-01T00:00:00Z' },
    { id: 'c2', name: 'Sara Ahmed', phone: '0301-7654321', addresses: [], fullAddress: 'House 9', city: 'Lahore', totalOrders: 2, totalSpent: 900, createdAt: '2026-01-01T00:00:00Z' },
  ];
  beforeEach(async () => { cleanup(); localStorage.clear(); vi.resetModules(); toastInfo.mockReset(); await seedStore(C); window.location.hash = '#/customer-map'; });
  afterEach(() => cleanup());

  async function mount() {
    const { HashRouter } = await import('@/lib/hash-router');
    const { default: Page } = await import('@/pages/CustomerMapPage');
    render(<HashRouter><Page /></HashRouter>);
    await screen.findByTestId('map');
  }
  const map = () => screen.getByTestId('map');

  it('opens on the customer list, richest first, with a location marker for those who have one', async () => {
    await mount();
    const rows = Array.from(document.querySelectorAll('[data-customer-row]'));
    expect(rows.map(r => r.getAttribute('data-customer-row'))).toEqual(['c1', 'c2']);
    expect(rows[0].textContent).toMatch(/Ali Khan/);
    expect(rows[0].textContent).toMatch(/0300-1234567/);
    expect(rows[0].textContent).toMatch(/Lahore/);
    expect(rows[0].textContent).toMatch(/House 5, Gulberg/);
    expect(rows[0].textContent).toMatch(/12 orders/);
  });

  it('clicking a customer who has a location takes the map to them; clicking one without says so', async () => {
    await mount();
    expect(map().getAttribute('data-focus')).toBe('');
    fireEvent.click(document.querySelector('[data-customer-row="c1"]')!);
    expect(map().getAttribute('data-focus')).toBe('c1');
    fireEvent.click(document.querySelector('[data-customer-row="c2"]')!);
    expect(toastInfo).toHaveBeenCalledTimes(1);
    expect(toastInfo.mock.calls[0][0]).toMatch(/no location saved/i);
    expect(map().getAttribute('data-focus')).toBe('c1');
  });

  it('the pin of a customer carries WhatsApp and Google Maps links', async () => {
    await mount();
    const popups = map().getAttribute('data-popups') || '';
    expect(popups).toContain('https://wa.me/923001234567');
    expect(popups).toContain('https://www.google.com/maps?q=31.5,74.3');
  });

  it('the customer web draws a line from the branch to every customer pin, and the toggle removes it', async () => {
    await mount();
    expect(map().getAttribute('data-lines')).toBe('0');
    const toggle = document.querySelector('[data-customer-web-toggle]') as HTMLButtonElement;
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(map().getAttribute('data-lines')).toBe('1');                               // c1 is the only customer with a pin
    fireEvent.click(toggle);
    expect(map().getAttribute('data-lines')).toBe('0');
  });
});

describe('the one-paste deploy file', () => {
  it('is exactly the two migrations, in order, so it cannot drift from what the tests pinned', () => {
    const one = readFileSync('supabase/migrations/20261222100000_v1_155_0_marketing_audience.sql', 'utf8');
    const two = readFileSync('supabase/migrations/20261222110000_v1_156_0_customer_insights.sql', 'utf8');
    const all = readFileSync('docs/deploy/2026-12-22-v1_156_0-apply-in-sql-editor.sql', 'utf8');
    expect(all).toContain(one);
    expect(all).toContain(two);
    expect(all.indexOf(one)).toBeLessThan(all.indexOf(two));
    // running the paste twice (or after the first file alone) must not fail on "cannot change return type of existing function"
    expect(one).toContain('drop function if exists public.sa_marketing_audience(uuid, text, integer);');
    expect(one.indexOf('drop function if exists public._sa_audience_rows(uuid, text, integer);')).toBeLessThan(one.indexOf('create or replace function public._sa_audience_rows('));
    expect(one.indexOf('drop function if exists public.sa_marketing_audience(uuid, text, integer);')).toBeLessThan(one.indexOf('create or replace function public.sa_marketing_audience('));
    expect(all).toMatch(/select p\.proname as function_name,[\s\S]*has_function_privilege\('anon'/);
    expect(readFileSync('docs/deploy/v1_156_0-DEPLOY.md', 'utf8')).toContain('2026-12-22-v1_156_0-apply-in-sql-editor.sql');
  });
});

describe('the map component', () => {
  it('can be told to focus a marker, and opens its popup', () => {
    const src = readFileSync('src/components/LeafletMap.tsx', 'utf8');
    expect(src).toContain('focus?: { id: string; nonce: number } | null;');
    expect(src).toContain('markerById.current.set(m.id, marker);');
    expect(src).toMatch(/mk\.openPopup\(\);/);
    expect(src).toContain('}, [focus, markers]);');                                    // re-applied after the map refits to a changed marker set
  });
});
