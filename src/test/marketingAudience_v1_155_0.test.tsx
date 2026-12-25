// ============================================================
// v1.155.0 — a consent-based marketing audience for the Super Admin.
//
// Asked for: "show all the restaurants' customer data in Super Admin, city-wise, with address / number / name, so I can keep it
// for ads and marketing". The software's own privacy policy tells diners their details are kept apart per restaurant and never
// sold, so this is built as an OPT-IN with TWO yeses — the customer's (a tick at the till) and the restaurant's (a Settings
// switch, off by default) — and the database, not the screen, enforces both.
//
// Pinned: the consent record, the tick on the bill, the Settings switch, the privacy policy wording, erase withdrawing consent,
// the Super Admin screen (counts, list, filters, export, "not installed yet"), the CSV (Urdu, quotes, formula injection) and the
// migration text (both consents, super-admin gate, no anon access, access log). The migration was also run for real against an
// in-process Postgres with seeded restaurants — see the CHANGELOG entry.
// ============================================================
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';

const rpc = vi.hoisted(() => vi.fn());
// v1.156.0 — the Super Admin screen now draws a map; the real Leaflet needs a browser, so the test sees what the screen hands it.
vi.mock('@/components/LeafletMap', () => ({
  default: (p: { markers: unknown[]; circles?: unknown[]; polylines?: unknown[]; focus?: { id: string } | null }) => (
    <div data-testid="map" data-markers={p.markers.length} data-circles={p.circles?.length ?? 0} data-lines={p.polylines?.length ?? 0} data-focus={p.focus?.id ?? ''} />
  ),
}));
vi.mock('@/lib/supabase', async (orig) => ({ ...(await orig<typeof import('@/lib/supabase')>()), sb: () => ({ rpc: (...a: unknown[]) => rpc(...a) }) }));

import { audienceCsv, csvCell, totalsByCity, whatsappDigits, AudienceNotInstalled, fetchAudience, fetchCityCounts, type AudienceRow, type CityCountRow } from '@/lib/superAdminAudience';
import { TooltipProvider } from '@/components/ui/tooltip';

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as any;
Element.prototype.scrollIntoView ??= () => {};

const TID = '44444444-4444-4444-8444-444444444444';

async function seedStore(settings: Record<string, unknown> = {}) {
  const { setTenant } = await import('@/lib/tenant');
  setTenant(TID, 'Sample Restaurant');
  const put = (v: string) => { localStorage.setItem('desi-pos-data', v); localStorage.setItem(`desi-pos-data:${TID}`, v); };
  put(JSON.stringify({
    settings: { name: 'Sample Restaurant', currencySymbol: 'Rs ', ...settings },
    users: [{ id: 'a1', name: 'Ayesha', username: 'admin', password: 'x', role: 'admin', isActive: true }],
    categories: [], menuItems: [], orders: [], tables: [], floors: [], kitchens: [], waiters: [], riders: [], creditPayments: [], inventory: [], transactions: [], orderCounter: 1,
    customers: [],
  }));
  localStorage.setItem('pos-user-id', 'a1'); localStorage.setItem('pos-user-role', 'admin'); localStorage.setItem('pos-user-name', 'Ayesha');
  window.dispatchEvent(new CustomEvent('pos-tenant-change', { detail: { from: 'test', to: 'test' } }));
}

// ------------------------------------------------------------------ the consent record

describe('the consent record', () => {
  beforeEach(async () => { cleanup(); localStorage.clear(); vi.resetModules(); await seedStore(); });

  it('is keyed by the last ten digits, so every spelling of a number is one person', async () => {
    const c = await import('@/lib/marketingConsent');
    expect(c.consentKey('0300-1234567')).toBe('3001234567');
    expect(c.consentKey('+92 300 1234567')).toBe('3001234567');
    expect(c.consentKey('923001234567')).toBe('3001234567');
    expect(c.consentKey('5551234')).toBe('');                       // too short to contact anyone on
    expect(c.consentKey('')).toBe(''); expect(c.consentKey(null)).toBe('');
  });

  it('records, finds under any spelling, and withdraws', async () => {
    const c = await import('@/lib/marketingConsent');
    expect(c.hasConsent('0300-1234567')).toBe(false);
    expect(c.setConsent('0300-1234567', true, { name: ' Ali Khan ', city: 'Jhang', source: 'pos' })).toBe(true);
    expect(c.hasConsent('+92 300 1234567')).toBe(true);
    expect(c.consentCount()).toBe(1);
    const rec = c.getConsentList()[0];
    expect(rec).toMatchObject({ id: '3001234567', name: 'Ali Khan', city: 'Jhang', source: 'pos' });
    expect(Number.isNaN(Date.parse(rec.at))).toBe(false);
    expect(c.setConsent('0300 1234567', false)).toBe(true);
    expect(c.hasConsent('0300-1234567')).toBe(false);
    expect(c.consentCount()).toBe(0);
  });

  it('a short number is refused, a repeat changes nothing, and withdrawing a stranger changes nothing', async () => {
    const c = await import('@/lib/marketingConsent');
    expect(c.setConsent('12345', true)).toBe(false);
    expect(c.setConsent('0300-1234567', true, { name: 'Ali' })).toBe(true);
    const at = c.getConsentList()[0].at;
    expect(c.setConsent('0300-1234567', true, { name: 'Ali' })).toBe(false);
    expect(c.getConsentList()[0].at).toBe(at);                     // the date they agreed is kept
    expect(c.setConsent('0399-0000000', false)).toBe(false);
  });

  it('is mirrored to the restaurant\'s cloud documents, like the blocked-customer list', async () => {
    const { MIRRORED_KEYS } = await import('@/lib/cloudDocs');
    expect(MIRRORED_KEYS).toContain('dt-marketing-consent');
    const c = await import('@/lib/marketingConsent');
    expect(c.CONSENT_KEY).toBe('dt-marketing-consent');
    c.setConsent('0300-1234567', true, { name: 'Ali' });
    expect(JSON.parse(localStorage.getItem('dt-marketing-consent') || '[]')).toHaveLength(1);
  });

  it('sharing is OFF unless the owner turned it on', async () => {
    let c = await import('@/lib/marketingConsent');
    expect(c.marketingShareEnabled()).toBe(false);
    cleanup(); localStorage.clear(); vi.resetModules(); await seedStore({ marketingShareWithDT: true });
    c = await import('@/lib/marketingConsent');
    expect(c.marketingShareEnabled()).toBe(true);
  });

  it('erasing a customer withdraws their consent too', async () => {
    const c = await import('@/lib/marketingConsent');
    c.setConsent('0300-1234567', true, { name: 'Ali' });
    const { eraseEverywhere } = await import('@/lib/privacyErasures');
    await eraseEverywhere('0300-1234567');
    await waitFor(() => expect(c.hasConsent('0300-1234567')).toBe(false));
  });
});

// ------------------------------------------------------------------ the till

describe('the tick on the bill', () => {
  beforeEach(async () => { cleanup(); localStorage.clear(); vi.resetModules(); await seedStore(); });
  afterEach(() => cleanup());

  async function mount() {
    const { default: CustomerLookup } = await import('@/components/CustomerLookup');
    function Harness() {
      const [name, setName] = useState(''); const [phone, setPhone] = useState('');
      return <TooltipProvider><CustomerLookup name={name} phone={phone} onName={setName} onPhone={setPhone} onPick={() => {}} /></TooltipProvider>;
    }
    render(<Harness />);
  }
  const phoneBox = () => screen.getByPlaceholderText('Phone') as HTMLInputElement;
  const nameBox = () => screen.getByPlaceholderText('Customer Name') as HTMLInputElement;
  const box = () => document.querySelector('[data-customer-consent-box]') as HTMLInputElement | null;

  it('appears only once a complete number is typed', async () => {
    await mount();
    expect(box()).toBeNull();
    fireEvent.change(phoneBox(), { target: { value: '0300123' } });
    expect(box()).toBeNull();
    fireEvent.change(phoneBox(), { target: { value: '0300-1234567' } });
    await waitFor(() => expect(box()).not.toBeNull());
    expect(document.querySelector('[data-customer-consent]')!.textContent).toMatch(/agreed to receive offers/i);
    expect(box()!.checked).toBe(false);                            // never pre-ticked
  });

  it('ticking records the customer with the typed name; unticking withdraws', async () => {
    await mount();
    fireEvent.change(nameBox(), { target: { value: 'Ali Khan' } });
    fireEvent.change(phoneBox(), { target: { value: '0300-1234567' } });
    await waitFor(() => expect(box()).not.toBeNull());
    fireEvent.click(box()!);
    const c = await import('@/lib/marketingConsent');
    expect(c.hasConsent('0300-1234567')).toBe(true);
    expect(c.getConsentList()[0]).toMatchObject({ name: 'Ali Khan', source: 'pos' });
    await waitFor(() => expect(box()!.checked).toBe(true));
    fireEvent.click(box()!);
    expect(c.hasConsent('0300-1234567')).toBe(false);
  });

  it('a number that already agreed shows ticked in any spelling', async () => {
    const c = await import('@/lib/marketingConsent');
    c.setConsent('0300-1234567', true, { name: 'Ali' });
    await mount();
    fireEvent.change(phoneBox(), { target: { value: '+92 300 1234567' } });
    await waitFor(() => expect(box()!.checked).toBe(true));
  });
});

// ------------------------------------------------------------------ Settings

describe('Settings → Offers & marketing', () => {
  beforeEach(async () => { cleanup(); localStorage.clear(); vi.resetModules(); await seedStore(); window.location.hash = '#/settings'; });
  afterEach(() => cleanup());

  it('has one switch, ON unless the restaurant turns it off, that saves the choice and when it was made', async () => {
    vi.doMock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn(), message: vi.fn(), warning: vi.fn() }) }));
    const c = await import('@/lib/marketingConsent');
    c.setConsent('0300-1234567', true, { name: 'Ali' });
    c.setConsent('0301-7654321', true, { name: 'Sara' });
    const { HashRouter } = await import('@/lib/hash-router');
    const { default: Page } = await import('@/pages/SettingsPage');
    render(<TooltipProvider><HashRouter><Page /></HashRouter></TooltipProvider>);
    const card = await screen.findByTestId('marketing-share-card');
    const sw = card.querySelector('[data-marketing-share-switch]') as HTMLButtonElement;
    expect(sw.getAttribute('aria-checked')).toBe('true');          // v1.158.0 — on unless the restaurant says no
    expect(card.textContent).toMatch(/ON/);
    expect(card.querySelector('[data-marketing-agreed-count]')!.textContent).toBe('2');
    expect(card.textContent).toMatch(/never sold/i);
    expect(card.textContent).toMatch(/never given to another restaurant or any third party|never sold and never given to another restaurant/i);
    fireEvent.click(sw);
    expect(sw.getAttribute('aria-checked')).toBe('false');
    await act(async () => { await new Promise(r => setTimeout(r, 700)); });
    const { getSettings } = await import('@/lib/store');
    expect(getSettings().marketingShareWithDT).toBe(false);
    expect(Number.isNaN(Date.parse(getSettings().marketingShareChangedAt || ''))).toBe(false);
  });
});

// ------------------------------------------------------------------ the policy

describe('the privacy policy', () => {
  it('says Digital Target keeps the details and may send offers, that they are never sold or given to anyone else, and how to stop', async () => {
    cleanup(); localStorage.clear(); vi.resetModules(); await seedStore();
    const { default: Page, PRIVACY_SECTIONS, PRIVACY_POLICY_UPDATED } = await import('@/pages/PrivacyPolicyPage');
    expect(PRIVACY_SECTIONS.map(s => s.id)).toContain('offers');
    expect(PRIVACY_POLICY_UPDATED).toBe('26 December 2026');
    render(<Page />);
    const text = screen.getByTestId('privacy-policy').textContent || '';
    expect(text).toMatch(/Offers from Digital Target/);
    expect(text).toMatch(/keeps the name, phone number, address and orders/i);
    expect(text).toMatch(/never sold, and never given to another restaurant or to any third party/i);
    expect(text).toMatch(/every look at the list is recorded/i);
    expect(text).toMatch(/carries a line telling you how to stop/i);
  });
});

// ------------------------------------------------------------------ the Super Admin library

const A: AudienceRow = { tenant_id: 't1', restaurant: 'First Step', city: 'Jhang', name: 'Ali Khan', phone: '0300-1234567', address: 'House 1, Street 2', agreed_at: '2026-12-01T10:00:00Z' };

describe('city totals', () => {
  it('group by city (any spelling of its case), count restaurants, and count the reachable only where the restaurant shares', () => {
    const rows: CityCountRow[] = [
      { tenant_id: 't1', restaurant: 'A', city: 'Lahore', customers: 100, agreed: 20, shared: true },
      { tenant_id: 't2', restaurant: 'B', city: 'lahore', customers: 50, agreed: 30, shared: false },
      { tenant_id: 't1', restaurant: 'A', city: 'Jhang', customers: 10, agreed: 5, shared: true },
    ];
    const t = totalsByCity(rows);
    expect(t.map(x => x.city)).toEqual(['Lahore', 'Jhang']);
    expect(t[0]).toMatchObject({ restaurants: 2, customers: 150, agreed: 50, sharing: 1, shared: 20 });   // B agreed 30 but has not allowed sharing
    expect(t[1]).toMatchObject({ restaurants: 1, customers: 10, agreed: 5, sharing: 1, shared: 5 });
  });
});

describe('the CSV', () => {
  it('has a BOM, a header, Urdu text intact, and quotes escaped', () => {
    const csv = audienceCsv([{ ...A, name: 'علی "خان"', address: 'House 1, Street 2' }]);
    expect(csv.charCodeAt(0)).toBe(0xFEFF);
    const [head, line] = csv.slice(1).split('\r\n');
    expect(head).toBe('City,Restaurant,Name,Phone,WhatsApp,Address,Latitude,Longitude,Map link,Orders,Spent,Grade,Favourite category,Last order,Agreed on');
    expect(line).toBe(['Jhang', 'First Step', '"علی ""خان"""', '0300-1234567', 'https://wa.me/923001234567', '"House 1, Street 2"', '', '', '', '', '', '', '', '', '2026-12-01'].join(','));
  });

  it('a name that would run as a spreadsheet formula is kept as text; a phone starting with + is left as written', () => {
    expect(csvCell('=HYPERLINK("http://x","click")')).toBe(`"'=HYPERLINK(""http://x"",""click"")"`);
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell('-2+3')).toBe("'-2+3");
    expect(csvCell('+92 300 1234567')).toBe('+92 300 1234567');
    expect(csvCell(null)).toBe(''); expect(csvCell('line1\nline2')).toBe('line1 line2');
  });

  it('whatsappDigits: 0300… → 92300…', () => {
    expect(whatsappDigits('0300-1234567')).toBe('923001234567');
    expect(whatsappDigits('+92 300 1234567')).toBe('923001234567');
    expect(whatsappDigits('3001234567')).toBe('923001234567');
    expect(whatsappDigits('')).toBe('');
  });
});

describe('the RPC wrappers', () => {
  beforeEach(() => rpc.mockReset());
  it('map a missing function to "not installed yet" and a refusal to a plain sentence', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.sa_customer_city_counts' } });
    await expect(fetchCityCounts()).rejects.toBeInstanceOf(AudienceNotInstalled);
    rpc.mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'super admin only' } });
    await expect(fetchAudience()).rejects.toThrow(/Only a Super Admin/);
  });
  it('pass the filters through and never ask for more than was asked', async () => {
    rpc.mockResolvedValueOnce({ data: [A], error: null });
    const rows = await fetchAudience({ tenantId: 't1', city: 'Jhang', limit: 50 });
    expect(rows).toHaveLength(1);
    expect(rpc).toHaveBeenCalledWith('sa_marketing_audience', { p_tenant: 't1', p_city: 'Jhang', p_limit: 50 });
  });
});

// ------------------------------------------------------------------ the Super Admin screen

describe('Super Admin → Marketing audience', () => {
  const counts: CityCountRow[] = [
    { tenant_id: 't1', restaurant: 'First Step', city: 'Jhang', customers: 300, agreed: 40, shared: true },
    { tenant_id: 't2', restaurant: 'Burger Hub', city: 'Lahore', customers: 120, agreed: 10, shared: false },
  ];
  const people: AudienceRow[] = [
    A,
    { tenant_id: 't1', restaurant: 'First Step', city: 'Lahore', name: 'Sara', phone: '0301-7654321', address: null, agreed_at: null },
  ];
  const insights = {
    by_city: [
      { city: 'Jhang', restaurants: 1, customers: 300, repeat: 80, premium: 12, orders: 900, spent: 700000, located: 200, agreed: 40, reachable: 40 },
      { city: 'Lahore', restaurants: 1, customers: 120, repeat: 20, premium: 3, orders: 200, spent: 150000, located: 90, agreed: 10, reachable: 0 },
    ],
    by_restaurant: [
      { tenant_id: 't1', restaurant: 'First Step', city: 'Jhang', shared: true, customers: 300, repeat: 80, premium: 12, orders: 900, spent: 700000, agreed: 40, reachable: 40 },
      { tenant_id: 't2', restaurant: 'Burger Hub', city: 'Lahore', shared: false, customers: 120, repeat: 20, premium: 3, orders: 200, spent: 150000, agreed: 10, reachable: 0 },
    ],
    frequency: [], categories: [], cells: [], pins: [],
  };
  const wire = () => rpc.mockImplementation(async (fn: string) => {
    if (fn === 'sa_customer_city_counts') return { data: counts, error: null };
    if (fn === 'sa_customer_insights') return { data: insights, error: null };
    if (fn === 'sa_marketing_audience') return { data: people, error: null };
    return { data: null, error: null };
  });
  beforeEach(() => { cleanup(); rpc.mockReset(); });
  afterEach(() => cleanup());

  async function mount() {
    vi.doMock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
    const { default: Screen } = await import('@/components/SuperAdminAudience');
    render(<Screen />);
    await waitFor(() => expect(document.querySelector('[data-audience-root]')).toBeTruthy());
  }

  it('shows the counts, the city table and the consented list — never anyone the database did not return', async () => {
    wire();
    await mount();
    await waitFor(() => expect(document.querySelectorAll('[data-audience-row]')).toHaveLength(2));
    const card = (n: string) => document.querySelector(`[data-audience-card="${n}"]`)!.textContent;
    expect(card('Customers')).toBe('420');
    expect(card('Can be contacted')).toBe('50');
    expect(card('Reachable now')).toBe('40');
    expect(card('Restaurants sharing')).toBe('1');
    expect(document.querySelectorAll('[data-audience-city]')).toHaveLength(2);
    expect(document.body.textContent).toContain('Ali Khan');
    expect(document.body.textContent).not.toContain('Hina');
  });

  it('clicking a city filters the list; clicking it again clears it; search narrows by name', async () => {
    wire();
    await mount();
    await waitFor(() => expect(document.querySelectorAll('[data-audience-row]')).toHaveLength(2));
    fireEvent.click(document.querySelector('[data-audience-city="Jhang"]')!);
    expect(document.querySelectorAll('[data-audience-row]')).toHaveLength(1);
    expect(document.querySelector('[data-audience-count]')!.textContent).toMatch(/1 contact in Jhang/);
    fireEvent.click(document.querySelector('[data-audience-city="Jhang"]')!);
    expect(document.querySelectorAll('[data-audience-row]')).toHaveLength(2);
    fireEvent.change(document.querySelector('[data-audience-search]')!, { target: { value: 'sara' } });
    expect(document.querySelectorAll('[data-audience-row]')).toHaveLength(1);
    fireEvent.change(document.querySelector('[data-audience-search]')!, { target: { value: 'zzz' } });
    expect(document.querySelector('[data-audience-empty]')!.textContent).toMatch(/Nothing matches/);
  });

  it('exports the filtered list as a CSV and tells the server (the access log)', async () => {
    wire();
    const blobs: Blob[] = [];
    (URL as any).createObjectURL = (b: Blob) => { blobs.push(b); return 'blob:x'; };
    (URL as any).revokeObjectURL = () => {};
    await mount();
    await waitFor(() => expect(document.querySelectorAll('[data-audience-row]')).toHaveLength(2));
    fireEvent.click(document.querySelector('[data-audience-city="Jhang"]')!);
    await act(async () => { fireEvent.click(document.querySelector('[data-audience-export]')!); });
    expect(blobs).toHaveLength(1);
    const text = await new Response(blobs[0]).text();
    expect(text).toContain('Ali Khan'); expect(text).not.toContain('Sara');
    expect(rpc).toHaveBeenCalledWith('sa_audience_log_export', { p_tenant: null, p_city: 'Jhang', p_rows: 1 });
  });

  it('says plainly when nobody has agreed yet', async () => {
    rpc.mockImplementation(async (fn: string) => ({ data: fn === 'sa_customer_insights' ? insights : fn === 'sa_customer_city_counts' ? counts : [], error: null }));
    await mount();
    await waitFor(() => expect(document.querySelector('[data-audience-empty]')).toBeTruthy());
    expect(document.querySelector('[data-audience-empty]')!.textContent).toMatch(/Nobody yet/);
  });

  it('says the database part is not installed yet, with the migration name, instead of failing', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: '42883', message: 'function sa_customer_city_counts() does not exist' } });
    const { default: Screen } = await import('@/components/SuperAdminAudience');
    render(<Screen />);
    const box = await waitFor(() => { const e = document.querySelector('[data-audience-not-installed]'); expect(e).toBeTruthy(); return e as HTMLElement; });
    expect(box.textContent).toContain('20261222100000_v1_155_0_marketing_audience.sql');
  });

  it('is a tab of the Super Admin page', () => {
    const page = readFileSync('src/pages/SuperAdminPage.tsx', 'utf8');
    expect(page).toContain("id: 'audience', label: 'Customers'");
    expect(page).toMatch(/tab === 'audience' \? \(\s*<SuperAdminAudience \/>/);
  });
});

// ------------------------------------------------------------------ the migration

describe('the migration enforces the consent, not the screen', () => {
  const sql = readFileSync('supabase/migrations/20261222100000_v1_155_0_marketing_audience.sql', 'utf8');
  const fn = (name: string) => { const i = sql.indexOf(`function public.${name}(`); expect(i).toBeGreaterThan(-1); return sql.slice(i, sql.indexOf('$function$;', sql.indexOf('as $function$', i)) + 11); };

  it('the list requires BOTH yeses: the restaurant\'s switch and the customer\'s consent record', () => {
    const body = fn('_sa_audience_rows');
    expect(body).toContain("(s.settings ->> 'marketingShareWithDT') = 'true'");
    expect(body).toContain("d.kind = 'dt-marketing-consent' and d.deleted_at is null");
    expect(body).toMatch(/join allowed a on a\.tenant_id = c\.tenant_id/);
    expect(body).toMatch(/join consent k on k\.tenant_id = c\.tenant_id/);
    expect(body).toContain('c.deleted_at is null');
    expect(body).toContain('coalesce(c.is_blocked, false) = false');
    expect(body).toContain('t.is_active is not false');
    expect(body).toMatch(/limit least\(greatest\(coalesce\(p_limit, 5000\), 1\), 20000\)/);
  });

  it('the people-level functions are super-admin only, the counts carry no name or number, and every look is logged', () => {
    for (const n of ['sa_marketing_audience', 'sa_audience_log_export', 'sa_customer_city_counts']) {
      expect(fn(n)).toContain('if not public.is_super_admin() then');
      expect(fn(n)).toContain("errcode = '42501'");
      expect(fn(n)).toContain("set search_path to 'pg_catalog', 'public'");
      expect(fn(n)).toContain('security definer');
    }
    const counts = fn('sa_customer_city_counts');
    expect(counts).not.toMatch(/c\.phone::text as phone|c\.name|c\.address/);
    expect(fn('sa_marketing_audience')).toContain("insert into public.admin_audience_log (action, tenant_id, city, rows_returned) values ('view'");
    expect(fn('sa_audience_log_export')).toContain("'export'");
  });

  it('nothing is callable by the public or anonymous; the internal helper by no one; the log is readable by super admins only', () => {
    expect(sql).toContain('revoke all on function public._sa_audience_rows(uuid, text, integer) from public, anon, authenticated;');
    for (const sig of ['sa_marketing_audience(uuid, text, integer)', 'sa_audience_log_export(uuid, text, integer)', 'sa_customer_city_counts()']) {
      expect(sql).toContain(`revoke all on function public.${sig} from public, anon;`);
      expect(sql).toContain(`grant execute on function public.${sig} to authenticated, service_role;`);
    }
    expect(sql).toContain('alter table public.admin_audience_log enable row level security;');
    expect(sql).toMatch(/create policy admin_audience_log_read on public\.admin_audience_log for select to authenticated using \(public\.is_super_admin\(\)\)/);
    expect(sql).toContain('revoke all on public.admin_audience_log from public, anon;');
  });

  it('is additive, and its rollback removes exactly what it made', () => {
    expect(sql).not.toMatch(/\balter table public\.(customers|tenants|branches|tenant_settings|module_documents)\b/i);
    expect(sql).not.toMatch(/\bdrop (table|column)\b(?! if exists public\.admin_audience_log)/i);
    const rb = readFileSync('docs/rollback/2026-12-22-v1_155_0-marketing-audience-before.sql', 'utf8');
    for (const f of ['sa_marketing_audience(uuid, text, integer)', 'sa_audience_log_export(uuid, text, integer)', 'sa_customer_city_counts()', '_sa_audience_rows(uuid, text, integer)']) expect(rb).toContain(`drop function if exists public.${f};`);
    expect(rb).toContain('drop table if exists public.admin_audience_log;');
  });
});
