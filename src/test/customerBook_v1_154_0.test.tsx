// ============================================================
// v1.154.0 — a customer is saved by their NUMBER, filled in by their number, and has a history.
//
// Reported by a restaurant on the online software: a new number with a new name was not kept, typing the number did not fill
// the details, and there was no history of what the customer ordered — all of which the old online software did.
//
// Found:
//   1. a customer made by a bill was written to THIS device only — `if (useFirestore()) cloudSaveItem(...)` is false on the
//      Supabase backend, so it was never uploaded (and never stamped, so a repeat bill's totals / address never went either);
//   2. the bill's customer boxes were plain inputs — only the delivery pop-up suggested anyone;
//   3. a customer that came down from the cloud carries the cloud's id, and the bill looked a person up by id alone — so a
//      regular got a second, empty profile (history reset);
//   4. a customer's cloud id is a hash of the phone alone — the same primary key at every restaurant, so the second
//      restaurant to save a number was refused by row-level security.
//
// Pinned: the number rules, the store (match by number, name fill, queued to the cloud), the cloud save fallback, the merge,
// the till (autofill, the strip, History) and that nothing existing moved.
// ============================================================
import { useState } from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { phoneTail, samePhone, phoneMatches, findByPhone, historyFor, usualItem, isPlaceholderName, itemsLine } from '@/lib/customerBook';
import { mergeCollection, mergeDelta } from '@/lib/syncMerge';
import type { Order } from '@/lib/types';

const TID = '33333333-3333-4333-8333-333333333333';

describe('the number rules', () => {
  it('phoneTail: the last ten digits, however the number was written', () => {
    for (const p of ['0300-1234567', '+92 300 1234567', '923001234567', '0092 300 1234567', '(300) 123-4567', '3001234567']) expect(phoneTail(p)).toBe('3001234567');
    expect(phoneTail('5551234')).toBe('5551234');
    expect(phoneTail('')).toBe(''); expect(phoneTail(null)).toBe(''); expect(phoneTail(undefined)).toBe('');
  });

  it('samePhone: any two spellings of one number; a short or empty one is never an identity', () => {
    expect(samePhone('0300-1234567', '+92 300 1234567')).toBe(true);
    expect(samePhone('03001234567', '03001234568')).toBe(false);
    expect(samePhone('123', '123')).toBe(false);
    expect(samePhone('', '')).toBe(false);
    expect(samePhone('5551234', '5551234')).toBe(true);
  });

  it('phoneMatches: a half-typed number belongs to a stored one in any spelling', () => {
    expect(phoneMatches('+92 300 1234567', '0300123')).toBe(true);
    expect(phoneMatches('0300-1234567', '92300123')).toBe(true);
    expect(phoneMatches('0300-1234567', '300 123')).toBe(true);
    expect(phoneMatches('0300-1234567', '0311')).toBe(false);
    expect(phoneMatches('0300-1234567', '03')).toBe(false);          // two digits say nothing
    expect(phoneMatches(undefined, '0300123')).toBe(false);
  });

  it('findByPhone: one profile for a number; if two exist by mistake the busier one is the person', () => {
    const list = [
      { id: 'a', phone: '0300-1234567', totalOrders: 1 },
      { id: 'b', phone: '+92 300 1234567', totalOrders: 9 },
      { id: 'c', phone: '0311-0000000', totalOrders: 4 },
    ];
    expect(findByPhone(list, '923001234567')?.id).toBe('b');
    expect(findByPhone(list, '0311 0000000')?.id).toBe('c');
    expect(findByPhone(list, '0322 1111111')).toBeUndefined();
    expect(findByPhone(list, '12')).toBeUndefined();
    expect(findByPhone([{ id: '923001234567', phone: '', totalOrders: 0 }], '0300-1234567')?.id).toBe('923001234567');   // the id is the phone key
  });

  it('isPlaceholderName: the names that mean "not known yet"', () => {
    for (const n of ['', 'Walk-in', ' walk in ', 'Unnamed', 'GUEST', undefined, null]) expect(isPlaceholderName(n as any)).toBe(true);
    expect(isPlaceholderName('Ali Khan')).toBe(false);
  });
});

const order = (id: string, phone: string, status: Order['status'], at: string, total: number, items: Array<[string, number]>, extra: Partial<Order> = {}): Order => ({
  id, orderNumber: Number(id.replace(/\D/g, '')) || 1, orderType: 'takeaway', status, createdAt: at, grandTotal: total,
  customer: { id: 'c', name: 'Ali', phone },
  items: items.map(([name, quantity], i) => ({ id: `${id}-${i}`, menuItemId: name, name, price: 100, quantity })),
  ...extra,
} as unknown as Order);

describe('history', () => {
  const orders = [
    order('o1', '0300-1234567', 'paid', '2026-12-01T12:00:00Z', 900, [['Zinger', 2], ['Fries', 1]]),
    order('o2', '+92 300 1234567', 'paid', '2026-12-10T19:30:00Z', 1200, [['Zinger', 1], ['Pizza', 1]]),
    order('o3', '03001234567', 'running', '2026-12-20T20:00:00Z', 300, [['Cola', 1]]),
    order('o4', '0311-9999999', 'paid', '2026-12-11T10:00:00Z', 500, [['Burger', 1]]),
    order('o2', '0300-1234567', 'paid', '2026-12-10T19:30:00Z', 1200, [['Zinger', 1]]),                        // the same bill seen twice (live + archive)
    order('o5', '0000', 'paid', '2026-12-12T10:00:00Z', 100, [['Tea', 1]], { customer: undefined, creditCustomerPhone: '0300 1234567' } as any),
  ];

  it('is this number\'s bills, newest first, each bill once, in any spelling of the number', () => {
    const rows = historyFor(orders, '923001234567');
    expect(rows.map(r => r.id)).toEqual(['o3', 'o5', 'o2', 'o1']);
    expect(rows[2]).toMatchObject({ total: 1200, items: '1 × Zinger, 1 × Pizza', itemCount: 2, counted: true });
    expect(rows[0]).toMatchObject({ status: 'running', counted: false });
  });

  it('respects the limit, and a number too short to be a person has no history', () => {
    expect(historyFor(orders, '0300 1234567', 2)).toHaveLength(2);
    expect(historyFor(orders, '12')).toEqual([]);
  });

  it('usualItem: what they order most, from paid bills only', () => {
    expect(usualItem(orders, '0300-1234567')).toBe('Zinger');
    expect(usualItem(orders, '0311 9999999')).toBe('Burger');
    expect(usualItem(orders, '0322 0000000')).toBeUndefined();
  });

  it('itemsLine: shortens a long bill with an ellipsis', () => {
    const o = order('o9', '0300', 'paid', '2026-12-01T00:00:00Z', 1, Array.from({ length: 12 }, (_, i) => [`Dish number ${i}`, 1] as [string, number]));
    const line = itemsLine(o, 40);
    expect(line.length).toBeLessThanOrEqual(40); expect(line.endsWith('…')).toBe(true);
  });
});

describe('the cloud merge keys a customer by number', () => {
  const cloud = { id: '11111111-1111-4111-8111-111111111111', name: 'Ali Khan', phone: '03001234567', totalOrders: 5, _updatedAt: 1000 };
  const local = { id: '923001234567', name: 'Ali Khan', phone: '0300-1234567', totalOrders: 5, _updatedAt: 2000 };

  it('one person under two ids is one row, and it keeps the local id', () => {
    const { rows, requeue } = mergeCollection('customers', [cloud], [local], new Set(), () => 'some-other-uuid');
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe('923001234567');
    expect(requeue).toEqual([]);                                  // the cloud HAS this person — nothing to re-upload
  });

  it('the newer copy wins; an older local copy takes the cloud\'s figures', () => {
    const older = { ...local, _updatedAt: 500, totalOrders: 1 };
    const { rows } = mergeCollection('customers', [cloud], [older], new Set(), () => 'x');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: '923001234567', totalOrders: 5 });
  });

  it('a different number is a different person — and other collections are untouched by the rule', () => {
    const other = { id: 'z', name: 'Sara', phone: '0322-1111111', _updatedAt: 1 };
    expect(mergeCollection('customers', [cloud], [other], new Set(), () => 'y').rows).toHaveLength(2);
    const a = { id: 'a', phone: '03001234567', _updatedAt: 1 }; const b = { id: 'b', phone: '03001234567', _updatedAt: 1 };
    expect(mergeCollection('employees', [a], [b], new Set(), () => 'q').rows).toHaveLength(2);
  });

  it('a delta that holds only the cloud copy still lands on the local person, not beside them', () => {
    const r = mergeDelta('customers', [cloud], [local, { id: 'z', phone: '0322-1111111' }], new Set(), () => 'u');
    expect(r.changed).toBe(true);
    expect(r.rows).toHaveLength(2);
    expect(r.rows.map((x: any) => x.id).sort()).toEqual(['923001234567', 'z']);
  });
});

describe('a customer\'s cloud id belongs to one restaurant', () => {
  it('restaurantScopedId: stable, different per restaurant, different from the shared id', async () => {
    const { restaurantScopedId, cloudId, isRowOwnedElsewhere } = await import('@/lib/supabaseStore');
    const a = restaurantScopedId('tenant-A', '923001234567'); const b = restaurantScopedId('tenant-B', '923001234567');
    expect(a).not.toBe(b);
    expect(a).toBe(restaurantScopedId('tenant-A', '923001234567'));
    expect(a).not.toBe(cloudId('923001234567'));
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(isRowOwnedElsewhere({ code: '42501', message: 'x' })).toBe(true);
    expect(isRowOwnedElsewhere({ message: 'new row violates row-level security policy (USING expression) for table "customers"' })).toBe(true);
    expect(isRowOwnedElsewhere({ code: '23505', message: 'duplicate key' })).toBe(false);
    expect(isRowOwnedElsewhere(null)).toBe(false);
  });
});

describe('saving a customer to the cloud when its id is taken by another restaurant', () => {
  afterEach(() => { vi.resetModules(); vi.doUnmock('@/lib/supabase'); vi.doUnmock('@/lib/authProvider'); });

  it('retries once under the restaurant-scoped id, and remembers it', async () => {
    const calls: Array<{ table: string; row: any }> = [];
    const upsert = vi.fn(async (row: any) => {
      calls.push({ table: 'customers', row: { ...row } });
      return calls.length === 1
        ? { error: { code: '42501', message: 'new row violates row-level security policy (USING expression) for table "customers"' } }
        : { error: null };
    });
    vi.resetModules();
    vi.doMock('@/lib/supabase', () => ({ sb: () => ({ from: () => ({ upsert }) }), isSupabaseConfigured: () => true }));
    vi.doMock('@/lib/authProvider', async (orig) => ({ ...(await orig<any>()), authTenantId: () => 'tenant-B', authBranchId: () => null }));
    const m = await import('@/lib/supabaseStore');
    const cust = { id: '923001234567', name: 'Ali', phone: '0300-1234567', addresses: [], totalOrders: 1, totalSpent: 500, createdAt: '2026-12-01T00:00:00Z' };

    await m.sbSaveItem('customers', cust.id, cust);
    expect(upsert).toHaveBeenCalledTimes(2);
    expect(calls[0].row.id).toBe(m.cloudId(cust.id));
    expect(calls[1].row.id).toBe(m.restaurantScopedId('tenant-B', cust.id));
    expect(calls[1].row.tenant_id).toBe('tenant-B');

    await m.sbSaveItem('customers', cust.id, cust);                      // next save goes straight to the scoped id
    expect(upsert).toHaveBeenCalledTimes(3);
    expect(calls[2].row.id).toBe(m.restaurantScopedId('tenant-B', cust.id));
  });

  it('other tables are not retried — a refusal there is still an error', async () => {
    const upsert = vi.fn(async () => ({ error: { code: '42501', message: 'new row violates row-level security policy' } }));
    vi.resetModules();
    vi.doMock('@/lib/supabase', () => ({ sb: () => ({ from: () => ({ upsert }) }), isSupabaseConfigured: () => true }));
    vi.doMock('@/lib/authProvider', async (orig) => ({ ...(await orig<any>()), authTenantId: () => 'tenant-B', authBranchId: () => null }));
    const m = await import('@/lib/supabaseStore');
    await expect(m.sbSaveItem('categories', 'c1', { id: 'c1', name: 'Pizza' })).rejects.toBeTruthy();
    expect(upsert).toHaveBeenCalledTimes(1);
  });
});

// ------------------------------------------------------------------ the store

async function seedStore(over: Record<string, unknown> = {}) {
  const { setTenant } = await import('@/lib/tenant');                  // the SAME module instance the store will import after a reset
  setTenant(TID, 'Sample Restaurant');
  const put = (v: string) => { localStorage.setItem('desi-pos-data', v); localStorage.setItem(`desi-pos-data:${TID}`, v); };
  put(JSON.stringify({
    settings: { name: 'Sample Restaurant', currencySymbol: 'Rs ' },
    users: [{ id: 'a1', name: 'Ayesha', username: 'admin', password: 'x', role: 'admin', isActive: true }],
    categories: [], menuItems: [], orders: [], tables: [], floors: [], kitchens: [], waiters: [], riders: [], creditPayments: [], inventory: [], transactions: [], orderCounter: 1,
    customers: [], ...over,
  }));
  localStorage.setItem('pos-user-id', 'a1'); localStorage.setItem('pos-user-role', 'admin'); localStorage.setItem('pos-user-name', 'Ayesha');
  window.dispatchEvent(new CustomEvent('pos-tenant-change', { detail: { from: 'test', to: 'test' } }));
}

describe('the store: a bill makes (or finds) the customer by number', () => {
  beforeEach(async () => { cleanup(); localStorage.clear(); vi.resetModules(); await seedStore(); });

  it('a new number with a new name becomes a profile — with an address, stamped for the sync', async () => {
    const s = await import('@/lib/store');
    s.saveOrder(order('o1', '0300-1234567', 'paid', new Date().toISOString(), 800, [['Zinger', 2]], { customer: { id: 'c', name: 'Ali Khan', phone: '0300-1234567', address: 'House 5, Street 2', fullAddress: 'House 5, Street 2', city: 'Lahore' } } as any));
    const c = s.getCustomers();
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ id: '923001234567', name: 'Ali Khan', phone: '0300-1234567', totalOrders: 1, totalSpent: 800, city: 'Lahore' });
    expect(c[0].addresses).toContain('House 5, Street 2');
    expect(Number((c[0] as any)._updatedAt)).toBeGreaterThan(0);
  });

  it('a regular typed another way is the same person: totals add up, no second profile', async () => {
    const s = await import('@/lib/store');
    s.saveOrder(order('o1', '0300-1234567', 'paid', new Date().toISOString(), 800, [['Zinger', 2]]));
    s.saveOrder(order('o2', '+92 300 1234567', 'paid', new Date().toISOString(), 700, [['Fries', 1]]));
    s.saveOrder(order('o3', '3001234567', 'paid', new Date().toISOString(), 500, [['Cola', 1]]));
    const c = s.getCustomers();
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ totalOrders: 3, totalSpent: 2000 });
  });

  it('a customer that came down from the cloud (cloud id, not the phone key) keeps ITS history when they order again', async () => {
    cleanup(); localStorage.clear(); vi.resetModules();
    await seedStore({ customers: [{ id: '11111111-1111-4111-8111-111111111111', name: 'Ali Khan', phone: '03001234567', addresses: [], totalOrders: 12, totalSpent: 18400, createdAt: '2026-01-01T00:00:00Z' }] });
    const s = await import('@/lib/store');
    s.saveOrder(order('o9', '0300-1234567', 'paid', new Date().toISOString(), 600, [['Zinger', 1]]));
    const c = s.getCustomers();
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ id: '11111111-1111-4111-8111-111111111111', name: 'Ali Khan', totalOrders: 13, totalSpent: 19000 });
  });

  it('"Walk-in" is replaced by a real name; a real name is not replaced by a different one', async () => {
    cleanup(); localStorage.clear(); vi.resetModules();
    await seedStore({ customers: [
      { id: '923001111111', name: 'Walk-in', phone: '0300-1111111', addresses: [], totalOrders: 1, totalSpent: 100, createdAt: '2026-01-01T00:00:00Z' },
      { id: '923002222222', name: 'Sara', phone: '0300-2222222', addresses: [], totalOrders: 1, totalSpent: 100, createdAt: '2026-01-01T00:00:00Z' },
    ] });
    const s = await import('@/lib/store');
    s.saveOrder(order('o1', '0300-1111111', 'paid', new Date().toISOString(), 100, [['Tea', 1]], { customer: { id: 'c', name: 'Bilal', phone: '0300-1111111' } } as any));
    s.saveOrder(order('o2', '0300-2222222', 'paid', new Date().toISOString(), 100, [['Tea', 1]], { customer: { id: 'c', name: 'Someone Else', phone: '0300-2222222' } } as any));
    const by = (id: string) => s.getCustomers().find(x => x.id === id)!;
    expect(by('923001111111').name).toBe('Bilal');
    expect(by('923002222222').name).toBe('Sara');
  });

  it('findCustomerByPhone: any spelling; getCustomerHistory: this number\'s bills, newest first', async () => {
    const s = await import('@/lib/store');
    s.saveOrder(order('o1', '0300-1234567', 'paid', '2026-12-01T12:00:00Z', 800, [['Zinger', 2]]));
    s.saveOrder(order('o2', '+92 300 1234567', 'paid', '2026-12-10T12:00:00Z', 700, [['Fries', 1]]));
    s.saveOrder(order('o3', '0311-0000000', 'paid', '2026-12-11T12:00:00Z', 100, [['Tea', 1]]));
    expect(s.findCustomerByPhone('923001234567')?.id).toBe('923001234567');
    expect(s.findCustomerByPhone('0300 123 4567')?.totalOrders).toBe(2);
    expect(s.findCustomerByPhone('0399 0000000')).toBeUndefined();
    const h = s.getCustomerHistory('0300-1234567');
    expect(h.map(r => r.id)).toEqual(['o2', 'o1']);
    expect(s.getCustomerUsualItem('0300-1234567')).toBe('Zinger');
  });
});

// ------------------------------------------------------------------ the till

import { TooltipProvider } from '@/components/ui/tooltip';
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as any;
Element.prototype.scrollIntoView ??= () => {};

describe('the bill\'s customer boxes', () => {
  beforeEach(async () => {
    cleanup(); localStorage.clear(); vi.resetModules();
    await seedStore({ customers: [
      { id: '923001234567', name: 'Ali Khan', phone: '0300-1234567', addresses: ['House 5, Street 2'], fullAddress: 'House 5, Street 2', city: 'Lahore', area: 'Gulberg', totalOrders: 12, totalSpent: 18400, lastOrderAt: '2026-12-10T19:30:00Z', createdAt: '2026-01-01T00:00:00Z' },
      { id: '923009998888', name: 'Sara Ahmed', phone: '0300-9998888', addresses: [], totalOrders: 2, totalSpent: 900, createdAt: '2026-01-01T00:00:00Z' },
    ], orders: [
      order('o1', '0300-1234567', 'paid', '2026-12-01T12:00:00Z', 900, [['Zinger', 2], ['Fries', 1]]),
      order('o2', '+92 300 1234567', 'paid', '2026-12-10T19:30:00Z', 1200, [['Zinger', 1], ['Pizza', 1]]),
    ] });
  });
  afterEach(() => cleanup());

  async function mount() {
    const { default: CustomerLookup } = await import('@/components/CustomerLookup');
    const picks: Array<[string, string]> = [];
    function Harness() {
      const [name, setName] = useState(''); const [phone, setPhone] = useState('');
      return (
        <TooltipProvider>
          <CustomerLookup name={name} phone={phone} onName={setName} onPhone={setPhone}
            onPick={(c, mode) => { picks.push([c.name, mode]); setName(p => (mode === 'fill' && p ? p : c.name)); setPhone(p => (mode === 'fill' && p ? p : c.phone)); }} />
        </TooltipProvider>
      );
    }
    render(<Harness />);
    return picks;
  }
  const phoneBox = () => screen.getByPlaceholderText('Phone') as HTMLInputElement;
  const nameBox = () => screen.getByPlaceholderText('Customer Name') as HTMLInputElement;

  it('typing a known number in ANY spelling fills the name and shows who it is', async () => {
    const picks = await mount();
    fireEvent.change(phoneBox(), { target: { value: '+92 300 1234567' } });
    await waitFor(() => expect(nameBox().value).toBe('Ali Khan'));
    expect(picks).toEqual([['Ali Khan', 'fill']]);
    const strip = document.querySelector('[data-customer-strip="known"]') as HTMLElement;
    expect(strip.textContent).toContain('Ali Khan');
    expect(strip.textContent).toContain('12 orders');
    expect(strip.textContent).toContain('Rs 18,400');
  });

  it('a name the cashier already typed is not overwritten', async () => {
    await mount();
    fireEvent.change(nameBox(), { target: { value: 'Ali' } });
    fireEvent.change(phoneBox(), { target: { value: '03001234567' } });
    await waitFor(() => expect(document.querySelector('[data-customer-strip="known"]')).toBeTruthy());
    expect(nameBox().value).toBe('Ali');
  });

  it('a half-typed number offers the matching customers; choosing one takes the whole profile', async () => {
    const picks = await mount();
    fireEvent.change(phoneBox(), { target: { value: '0300999' } });
    const option = await screen.findByRole('button', { name: /Sara Ahmed/ });
    fireEvent.click(option);
    expect(picks.at(-1)).toEqual(['Sara Ahmed', 'replace']);
    await waitFor(() => expect(nameBox().value).toBe('Sara Ahmed'));
  });

  it('a complete number nobody has used says it will be saved', async () => {
    await mount();
    fireEvent.change(phoneBox(), { target: { value: '0345 5550000' } });
    const strip = await waitFor(() => { const e = document.querySelector('[data-customer-strip="new"]'); expect(e).toBeTruthy(); return e as HTMLElement; });
    expect(strip.textContent).toMatch(/saved with this bill/i);
    expect(document.querySelector('[data-customer-strip="known"]')).toBeNull();
  });

  it('an incomplete number shows no strip at all', async () => {
    await mount();
    fireEvent.change(phoneBox(), { target: { value: '0345' } });
    expect(document.querySelector('[data-customer-strip]')).toBeNull();
  });

  it('History opens: the customer, the totals, the usual dish and the last bills with their items', async () => {
    await mount();
    fireEvent.change(phoneBox(), { target: { value: '0300-1234567' } });
    fireEvent.click(await screen.findByRole('button', { name: /History/ }));
    const dlg = await screen.findByRole('dialog');
    expect(within(dlg).getByText('Ali Khan')).toBeInTheDocument();
    expect(dlg.textContent).toContain('House 5, Street 2');
    expect(dlg.querySelector('[data-customer-usual]')!.textContent).toContain('Zinger');
    const rows = dlg.querySelectorAll('[data-customer-history-row]');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('1 × Zinger, 1 × Pizza');       // newest first
    expect(rows[1].textContent).toContain('2 × Zinger, 1 × Fries');
    expect(rows[0].textContent).toMatch(/\d{2}:\d{2} (am|pm)/);          // the restaurant's time format (12-hour by default)
  });

  it('History of a customer with no bills yet says so', async () => {
    await mount();
    fireEvent.change(phoneBox(), { target: { value: '0300-9998888' } });
    fireEvent.click(await screen.findByRole('button', { name: /History/ }));
    expect(await screen.findByText(/No bills for this number yet/)).toBeInTheDocument();
  });
});
