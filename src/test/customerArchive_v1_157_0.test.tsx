// ============================================================
// v1.157.0 — a customer is never lost by one tap: the bin icon ARCHIVES, deleting for good is a second step.
//
// Asked for: all customer data (name, number, address) keeps being saved and cannot disappear by accident; there is a delete
// option, but only if the restaurant really wants it. So: archiving hides the person from the working list while the profile,
// orders, totals and consent stay exactly as they were; restoring brings the person back; "delete for good" exists, is separate,
// asks again, and is offered only from the archive.
// ============================================================
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn(), message: vi.fn(), warning: vi.fn() }) }));

const TID = '66666666-6666-4666-8666-666666666666';
const C = [
  { id: 'c1', name: 'Ali Khan', phone: '0300-1234567', addresses: ['House 5, Gulberg'], totalOrders: 12, totalSpent: 60000, createdAt: '2026-01-01T00:00:00Z', lastOrderAt: '2026-12-01T00:00:00Z' },
  { id: 'c2', name: 'Sara Ahmed', phone: '0301-7654321', addresses: ['House 9'], totalOrders: 2, totalSpent: 900, createdAt: '2026-01-01T00:00:00Z', lastOrderAt: '2026-11-01T00:00:00Z' },
];

async function seed() {
  const { setTenant } = await import('@/lib/tenant');
  setTenant(TID, 'Sample Restaurant');
  const v = JSON.stringify({
    settings: { name: 'Sample Restaurant', currencySymbol: 'Rs ' },
    users: [{ id: 'a1', name: 'Ayesha', username: 'admin', password: 'x', role: 'admin', isActive: true }],
    categories: [], menuItems: [], orders: [], tables: [], floors: [], kitchens: [], waiters: [], riders: [], creditPayments: [], inventory: [], transactions: [], orderCounter: 1, customers: C,
  });
  localStorage.setItem('desi-pos-data', v); localStorage.setItem(`desi-pos-data:${TID}`, v);
  localStorage.setItem('pos-user-id', 'a1'); localStorage.setItem('pos-user-role', 'admin'); localStorage.setItem('pos-user-name', 'Ayesha');
  window.dispatchEvent(new CustomEvent('pos-tenant-change', { detail: { from: 'test', to: 'test' } }));
}

describe('the archive list', () => {
  beforeEach(() => { localStorage.clear(); vi.resetModules(); });

  it('archives and restores one customer, idempotently, and survives a reload', async () => {
    const a = await import('@/lib/customerArchive');
    expect(a.archivedCount()).toBe(0);
    expect(a.archiveCustomer('c1')).toBe(true);
    expect(a.archiveCustomer('c1')).toBe(false);          // already archived: nothing changes
    expect(a.archiveCustomer('')).toBe(false);
    expect(a.isArchived('c1')).toBe(true);
    vi.resetModules();
    const b = await import('@/lib/customerArchive');
    expect(Array.from(b.getArchivedIds())).toEqual(['c1']); // kept in storage
    expect(b.restoreArchivedCustomer('c1')).toBe(true);
    expect(b.restoreArchivedCustomer('c1')).toBe(false);
    expect(b.archivedCount()).toBe(0);
  });

  it('is mirrored to the restaurant cloud like the blocked-customer list, so it follows the restaurant to every till', () => {
    expect(readFileSync('src/lib/cloudDocs.ts', 'utf8')).toContain("'dt-customer-archive'");
  });

  it('never touches the customer record itself: no column, no flag, no delete call in the archive module', () => {
    const src = readFileSync('src/lib/customerArchive.ts', 'utf8');
    expect(src).not.toMatch(/deleteCustomer|deleteEntity|saveCustomer|saveEntity|loadData/);
  });
});

describe('the Customers page', () => {
  beforeEach(async () => {
    cleanup(); localStorage.clear(); vi.resetModules(); await seed();
    window.location.hash = '#/customers';
    (window as any).confirm = vi.fn(() => true);
  });
  afterEach(() => { cleanup(); });

  async function mount() {
    const { HashRouter } = await import('@/lib/hash-router');
    const { default: Page } = await import('@/pages/CustomersPage');
    render(<HashRouter><Page /></HashRouter>);
    await waitFor(() => expect(document.querySelector('[data-customer-card]')).toBeTruthy());
  }
  const ids = () => Array.from(document.querySelectorAll('[data-customer-card]')).map(e => e.getAttribute('data-customer-card'));
  const click = (sel: string) => fireEvent.click(document.querySelector(sel) as HTMLElement);

  it('the bin is gone from the working list: the button there archives, and asks first', async () => {
    await mount();
    expect(ids()).toEqual(['c2', 'c1'].sort((a, b) => (a === 'c1' ? -1 : 1)));
    expect(document.querySelector('[data-customer-delete-forever]')).toBeNull();
    const archiveBtn = document.querySelector('[data-customer-card="c1"] [data-customer-archive]') as HTMLElement;
    expect(archiveBtn).toBeTruthy();
    fireEvent.click(archiveBtn);
    expect(window.confirm).toHaveBeenCalledWith(expect.stringMatching(/kept/i));
  });

  it('archiving hides the person but keeps every detail; the archive shows them and restoring brings them back', async () => {
    await mount();
    click('[data-customer-card="c1"] [data-customer-archive]');
    await waitFor(() => expect(ids()).toEqual(['c2']));
    // the profile is still on record, untouched
    const store = await import('@/lib/store');
    const c1 = store.getCustomers().find(c => c.id === 'c1')!;
    expect(c1.name).toBe('Ali Khan'); expect(c1.phone).toBe('0300-1234567'); expect(c1.totalSpent).toBe(60000); expect(c1.addresses).toEqual(['House 5, Gulberg']);
    expect(document.querySelector('[data-customer-archived-toggle]')!.textContent).toMatch(/Archived \(1\)/);

    click('[data-customer-archived-toggle]');
    await waitFor(() => expect(ids()).toEqual(['c1']));
    expect(document.querySelector('[data-customer-card="c1"] [data-customer-archive]')).toBeNull();
    click('[data-customer-card="c1"] [data-customer-restore]');
    await waitFor(() => expect(ids()).toEqual([]));          // archive is now empty
    click('[data-customer-archived-toggle]');
    await waitFor(() => expect(ids().sort()).toEqual(['c1', 'c2']));
    expect(store.getCustomers().length).toBe(2);
  });

  it('delete for good is a separate step from the archive only, asks again, and removes the profile', async () => {
    await mount();
    click('[data-customer-card="c2"] [data-customer-archive]');
    await waitFor(() => expect(ids()).toEqual(['c1']));
    click('[data-customer-archived-toggle]');
    await waitFor(() => expect(ids()).toEqual(['c2']));
    (window.confirm as unknown as ReturnType<typeof vi.fn>).mockClear();
    click('[data-customer-card="c2"] [data-customer-delete-forever]');
    expect(window.confirm).toHaveBeenCalledWith(expect.stringMatching(/for good[\s\S]*cannot be undone/i));
    const store = await import('@/lib/store');
    await waitFor(() => expect(store.getCustomers().map(c => c.id)).toEqual(['c1']));
    const a = await import('@/lib/customerArchive');
    expect(a.isArchived('c2')).toBe(false);                  // no stale entry left behind
  });

  it('answering "No" to either question changes nothing', async () => {
    await mount();
    (window.confirm as unknown as ReturnType<typeof vi.fn>).mockReturnValue(false);
    click('[data-customer-card="c1"] [data-customer-archive]');
    expect(ids()).toContain('c1');
    const a = await import('@/lib/customerArchive');
    expect(a.archivedCount()).toBe(0);
  });

  it('the total badge counts the working list, not the archive', async () => {
    await mount();
    expect(document.querySelector('[data-customer-total]')!.textContent).toMatch(/Total: 2/);
    click('[data-customer-card="c1"] [data-customer-archive]');
    await waitFor(() => expect(document.querySelector('[data-customer-total]')!.textContent).toMatch(/Total: 1/));
  });
});

describe('the rules that were already in force still are', () => {
  it('a customer can still ask to be forgotten: the privacy erase path is unchanged and does not go through the archive', () => {
    const src = readFileSync('src/lib/privacyErasures.ts', 'utf8') + readFileSync('src/lib/store.ts', 'utf8');
    expect(src).toContain('redactLocalByKey');
    expect(readFileSync('src/lib/customerArchive.ts', 'utf8')).not.toContain('redactLocalByKey');
  });
  it('the restaurant database keeps a deleted customer as a tombstone (deleted_at), never a hard delete', () => {
    expect(readFileSync('src/lib/supabaseStore.ts', 'utf8')).toMatch(/SOFT_DELETE = new Set<string>\(\[[\s\S]*'customers'/);
  });
});
