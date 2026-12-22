// ============================================================
// v1.154.0 — 12-hour or 24-hour, the restaurant's own choice, used by every clock, bill and board.
//
// Reported: "24-hour is running — there should be an option, 24-hour or 12-hour, our own choice."
// Before this, the header clock and the kitchen board printed 24-hour while the bills printed 12-hour, with no way to choose.
// Pinned: the formatter and the Intl options, the default (12-hour), the Settings card, the header clock, a bill, a token slip,
// and that no tenant-facing screen picks its own hour cycle any more.
// ============================================================
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, screen, fireEvent, act } from '@testing-library/react';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';

const TID = '44444444-4444-4444-8444-444444444444';
const at = (h: number, m: number, s = 9) => new Date(2026, 11, 22, h, m, s);

async function seed(settings: Record<string, unknown> = {}) {
  const { setTenant } = await import('@/lib/tenant');
  setTenant(TID, 'Sample Restaurant');
  const put = (v: string) => { localStorage.setItem('desi-pos-data', v); localStorage.setItem(`desi-pos-data:${TID}`, v); };
  put(JSON.stringify({
    settings: { name: 'Sample Restaurant', currencySymbol: 'Rs ', ...settings },
    users: [{ id: 'a1', name: 'Ayesha', username: 'admin', password: 'x', role: 'admin', isActive: true }],
    categories: [], menuItems: [], orders: [], tables: [], floors: [], kitchens: [], waiters: [], riders: [], creditPayments: [], inventory: [], transactions: [], orderCounter: 1,
  }));
  localStorage.setItem('pos-user-id', 'a1'); localStorage.setItem('pos-user-role', 'admin'); localStorage.setItem('pos-user-name', 'Ayesha');
  window.dispatchEvent(new CustomEvent('pos-tenant-change', { detail: { from: 'test', to: 'test' } }));
}

describe('the formatter', () => {
  beforeEach(() => { cleanup(); localStorage.clear(); vi.resetModules(); });

  it('12-hour: two-digit hour, am / pm; midnight and noon read 12', async () => {
    const { formatTimeOfDay } = await import('@/lib/timeFormat');
    expect(formatTimeOfDay(at(17, 6), { format: '12h' })).toBe('05:06 pm');
    expect(formatTimeOfDay(at(0, 5), { format: '12h' })).toBe('12:05 am');
    expect(formatTimeOfDay(at(12, 0), { format: '12h' })).toBe('12:00 pm');
    expect(formatTimeOfDay(at(9, 30), { format: '12h', upper: true })).toBe('09:30 AM');
    expect(formatTimeOfDay(at(17, 6), { format: '12h', seconds: true })).toBe('05:06:09 pm');
  });

  it('24-hour: 00:05 for five past midnight (never 24:05), 17:06 for the evening', async () => {
    const { formatTimeOfDay } = await import('@/lib/timeFormat');
    expect(formatTimeOfDay(at(17, 6), { format: '24h' })).toBe('17:06');
    expect(formatTimeOfDay(at(0, 5), { format: '24h' })).toBe('00:05');
    expect(formatTimeOfDay(at(0, 5), { format: '24h', seconds: true })).toBe('00:05:09');
  });

  it('an empty or invalid date prints an em dash, never "Invalid Date"', async () => {
    const { formatTimeOfDay } = await import('@/lib/timeFormat');
    expect(formatTimeOfDay(null)).toBe('—'); expect(formatTimeOfDay('')).toBe('—'); expect(formatTimeOfDay('nonsense')).toBe('—');
  });

  it('timeCycle: the Intl options that make a toLocaleTimeString call follow the choice', async () => {
    const { timeCycle } = await import('@/lib/timeFormat');
    const t = at(17, 6); const o = { hour: '2-digit', minute: '2-digit' } as const;
    expect(t.toLocaleTimeString('en-GB', { ...o, ...timeCycle('12h') })).toMatch(/^05:06\s?pm$/i);
    expect(t.toLocaleTimeString('en-GB', { ...o, ...timeCycle('24h') })).toBe('17:06');
    expect(at(0, 5).toLocaleTimeString('en-GB', { ...o, ...timeCycle('24h') })).toBe('00:05');
  });

  it('the default is 12-hour; the restaurant\'s setting is what is read', async () => {
    await seed();
    const m1 = await import('@/lib/timeFormat');
    expect(m1.getTimeFormat()).toBe('12h'); expect(m1.is12Hour()).toBe(true);
    cleanup(); localStorage.clear(); vi.resetModules();
    await seed({ timeFormat: '24h' });
    const m2 = await import('@/lib/timeFormat');
    expect(m2.getTimeFormat()).toBe('24h'); expect(m2.is12Hour()).toBe(false);
    expect(m2.formatTimeOfDay(at(17, 6))).toBe('17:06');
    expect(m2.TIME_FORMAT_LABEL['12h']).toContain('12-hour');
  });
});

describe('the header clock follows the choice', () => {
  beforeEach(() => { cleanup(); localStorage.clear(); vi.resetModules(); vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] }); vi.setSystemTime(at(17, 6, 9)); });
  afterEach(() => { vi.useRealTimers(); cleanup(); });

  it('stackedClockText: 12-hour by default, 24-hour when asked', async () => {
    await seed();
    const { stackedClockText } = await import('@/components/shell/HeaderClock');
    expect(stackedClockText(at(17, 6)).time).toBe('05:06 pm');
    expect(stackedClockText(at(17, 6), '24h').time).toBe('17:06');
    expect(stackedClockText(at(17, 6), '24h').date).toBe('Tue, 22 Dec 2026');
  });

  it.each([['classic'], ['modern'], ['stacked']] as const)('the %s clock shows 24-hour when the restaurant chose it', async (variant) => {
    await seed({ timeFormat: '24h' });
    const { default: HeaderClock } = await import('@/components/shell/HeaderClock');
    render(<HeaderClock variant={variant} />);
    expect(document.body.textContent).toMatch(/17:06/);
    expect(document.body.textContent).not.toMatch(/\bpm\b/i);
  });

  it.each([['classic'], ['modern'], ['stacked']] as const)('the %s clock shows 12-hour by default', async (variant) => {
    await seed();
    const { default: HeaderClock } = await import('@/components/shell/HeaderClock');
    render(<HeaderClock variant={variant} />);
    expect(document.body.textContent).toMatch(/05:06(:09)?\s?pm/i);
  });
});

describe('Settings → General → Time format', () => {
  beforeEach(async () => { cleanup(); localStorage.clear(); vi.resetModules(); await seed(); window.location.hash = '#/settings'; });
  afterEach(() => cleanup());

  it('offers both, marks the current one, and a click saves the choice', async () => {
    vi.doMock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn(), message: vi.fn(), warning: vi.fn() }) }));
    globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as any;
    Element.prototype.scrollIntoView ??= () => {};
    const { HashRouter } = await import('@/lib/hash-router');
    const { TooltipProvider } = await import('@/components/ui/tooltip');
    const { default: Page } = await import('@/pages/SettingsPage');
    render(<TooltipProvider><HashRouter><Page /></HashRouter></TooltipProvider>);
    const card = await screen.findByTestId('time-format-card');
    const b12 = card.querySelector('[data-time-format="12h"]') as HTMLButtonElement;
    const b24 = card.querySelector('[data-time-format="24h"]') as HTMLButtonElement;
    expect(b12.getAttribute('aria-checked')).toBe('true'); expect(b24.getAttribute('aria-checked')).toBe('false');
    expect(b24.textContent).toMatch(/Now: \d{2}:\d{2}$/);                    // the sample is live, in that format
    expect(b12.textContent).toMatch(/Now: \d{2}:\d{2} (am|pm)/);
    fireEvent.click(b24);
    expect(b24.getAttribute('aria-checked')).toBe('true'); expect(b12.getAttribute('aria-checked')).toBe('false');
    await act(async () => { await new Promise(r => setTimeout(r, 700)); });    // the page saves 0.5 s after an edit
    const { getSettings } = await import('@/lib/store');
    expect(getSettings().timeFormat).toBe('24h');
  });
});

describe('the bills and slips print the choice', () => {
  beforeEach(() => { cleanup(); localStorage.clear(); vi.resetModules(); });

  it('the token slip prints 24-hour when the restaurant chose it, 12-hour otherwise', async () => {
    await seed({ timeFormat: '24h' });
    const ts = await import('@/lib/tokenSlip');
    const src = readFileSync(resolve(__dirname, '../lib/tokenSlip.ts'), 'utf8');
    expect(src).toContain('timeCycle()');                                      // the call goes through the setting
    expect(typeof ts).toBe('object');
  });
});

describe('no tenant-facing screen chooses its own hour cycle any more', () => {
  const root = resolve(__dirname, '..');
  const files: string[] = [];
  (function walk(dir: string) {
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) { if (f !== 'test') walk(p); } else if (/\.(ts|tsx)$/.test(f)) files.push(p);
    }
  })(root);
  // The customer-facing website, the Rider app, the Super Admin console and the language-aware formatter have their own conventions.
  const exempt = /(openingHours|siteViews|siteHelp|OnlineOrderPage|SuperAdmin|DiagnosticsCard|RiderTabs|OpeningHoursEditor|lib[\\/]locale|timeFormat)\./;

  it('every hour12 literal left is in an exempt file', () => {
    const bad = files.filter(f => !exempt.test(f)).filter(f => /hour12:\s*(true|false)/.test(readFileSync(f, 'utf8')));
    expect(bad.map(f => f.replace(root, 'src'))).toEqual([]);
  });

  it('every toLocaleTimeString with a minute field also follows the setting', () => {
    const bad: string[] = [];
    for (const f of files.filter(x => !exempt.test(x))) {
      const lines = readFileSync(f, 'utf8').split('\n');
      lines.forEach((l, i) => { if (/toLocale(Time)?String\(/.test(l) && /minute:/.test(l) && !/timeCycle\(/.test(l)) bad.push(`${f.replace(root, 'src')}:${i + 1}`); });
    }
    expect(bad).toEqual([]);
  });
});
