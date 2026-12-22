// ============================================================
// v1.154.0 — the Super Admin sweep. Reported: "the red count stays after I have read the messages" and
// "when I save a client its name sometimes disappears — go through the whole panel and fix what you find."
//
// Found and pinned here:
//   1. markRead: an "ok" that changed ZERO rows (the old stuck-badge bug) is now detected and reported, not trusted.
//   2. Plans: the plan CODE is the key restaurants point at (tenants.plan). It was re-derived from the NAME on every save,
//      so a rename — or saving a seeded plan — changed the key and orphaned every restaurant on it. Set once, on create.
//   3. Plans: the `features` jsonb was replaced wholesale on edit; keys the panel does not edit are now kept.
//   4. Every admin form dialog closed on any click on the dark backdrop and dropped what was typed: a client "disappeared"
//      before it was ever saved. A backdrop now closes only on a deliberate click and only when nothing was typed.
//   5. A duplicate name says so in words instead of a Postgres constraint name.
// ============================================================
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, createElement as h, useState } from 'react';
import { mount, q, click, typeInto, byText } from './_dom';

// ---------- 1. markRead -----------------------------------------------------------------------------------------------
describe('markRead — an "ok" that changed nothing is not trusted', () => {
  let rpcData: any; let unreadRows: Array<{ direction: string | null }>;
  beforeEach(() => {
    vi.resetModules();
    rpcData = { ok: true, updated: 2 }; unreadRows = [];
    vi.doMock('@/lib/legacyFirebaseGuard', () => ({ firestoreUnavailable: () => true, legacyRead: () => undefined }));
    vi.doMock('@/lib/firebase', () => ({ fbDb: () => ({}), fbAuth: () => ({}) }));
    vi.doMock('@/lib/supabase', () => ({
      sb: () => ({
        rpc: async () => ({ data: rpcData, error: null }),
        from: () => {
          const chain: any = { select: () => chain, eq: () => chain, then: (res: any) => res({ data: unreadRows, error: null }) };
          return chain;
        },
      }),
    }));
  });
  afterEach(() => { vi.doUnmock('@/lib/supabase'); vi.doUnmock('@/lib/legacyFirebaseGuard'); vi.doUnmock('@/lib/firebase'); });

  it('the server changed rows → true', async () => {
    const { markRead } = await import('@/lib/support');
    expect(await markRead('t1', 'admin', 2)).toBe(true);
  });

  it('changed 0 rows, and the restaurant\'s messages are STILL unread → false (the old bug, now visible)', async () => {
    rpcData = { ok: true, updated: 0 }; unreadRows = [{ direction: 'owner' }, { direction: 'owner' }];
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { markRead } = await import('@/lib/support');
    expect(await markRead('t1', 'admin', 2)).toBe(false);
    err.mockRestore();
  });

  it('changed 0 rows because another tab already cleared them → true', async () => {
    rpcData = { ok: true, updated: 0 }; unreadRows = [];
    const { markRead } = await import('@/lib/support');
    expect(await markRead('t1', 'admin', 2)).toBe(true);
  });

  it('changed 0 rows, and what is left unread is OUR OWN reply (support side) → true', async () => {
    rpcData = { ok: true, updated: 0 }; unreadRows = [{ direction: 'support' }, { direction: 'out' }];
    const { markRead } = await import('@/lib/support');
    expect(await markRead('t1', 'admin', 1)).toBe(true);
  });

  it('a caller that does not know the count (default 0) is not second-guessed', async () => {
    rpcData = { ok: true, updated: 0 };
    const { markRead } = await import('@/lib/support');
    expect(await markRead('t1', 'admin')).toBe(true);
  });
});

// ---------- 2 + 3 + 5. plans ------------------------------------------------------------------------------------------
describe('plans — the code is a key, set once', () => {
  it('planCodeFor: a slug of the name; never empty', async () => {
    const { planCodeFor } = await import('@/lib/adminPlans');
    expect(planCodeFor('Pro Plus!')).toBe('pro-plus');
    expect(planCodeFor('  Starter  ')).toBe('starter');
    expect(planCodeFor('پریمیم', 1700000000000)).toMatch(/^plan-[a-z0-9]+$/);       // no Latin letters → generated, not ''
    expect(planCodeFor('', 1)).toBe('plan-1');
  });

  it('create sends a code; an UPDATE never does — a rename cannot orphan the restaurants on the plan', async () => {
    const { toDbPlan } = await import('@/lib/adminPlans');
    expect(toDbPlan({ name: 'Basic Plus', maxDevices: 3 }, true)).toMatchObject({ name: 'Basic Plus', code: 'basic-plus', device_limit: 3 });
    const update = toDbPlan({ id: 'p1', name: 'Basic Plus', maxDevices: 3 });
    expect(update).toMatchObject({ id: 'p1', name: 'Basic Plus', device_limit: 3 });
    expect('code' in update).toBe(false);
  });

  it('updateAdminPlan keeps the features keys the form does not edit', async () => {
    vi.resetModules();
    const saved: any[] = [];
    vi.doMock('@/lib/legacyFirebaseGuard', () => ({ firestoreUnavailable: () => true, legacyRead: () => undefined }));
    vi.doMock('@/lib/firebase', () => ({ fbDb: () => ({}) }));
    vi.doMock('@/lib/superAdminSupabase', () => ({
      listPlans: async () => [{ id: 'p1', code: 'basic', name: 'Basic', features: { yearlyRs: 1, list: ['a'], branchLimit: 3, flags: { x: true } } }],
      savePlan: async (row: any) => { saved.push(row); return { id: 'p1' }; },
    }));
    const { updateAdminPlan } = await import('@/lib/adminPlans');
    await updateAdminPlan('p1', { name: 'Basic', yearlyRs: 9, features: ['a', 'b'] });
    expect(saved).toHaveLength(1);
    expect('code' in saved[0]).toBe(false);
    expect(saved[0].features).toEqual({ yearlyRs: 9, list: ['a', 'b'], branchLimit: 3, flags: { x: true } });
    vi.doUnmock('@/lib/superAdminSupabase'); vi.doUnmock('@/lib/legacyFirebaseGuard'); vi.doUnmock('@/lib/firebase');
  });
});

describe('a duplicate says so in words', () => {
  it('23505 from Postgres becomes a plain sentence, not a constraint name', async () => {
    vi.resetModules();
    vi.doMock('@/lib/supabase', () => ({
      sb: () => ({
        from: () => {
          const chain: any = {
            insert: () => chain, select: () => chain, update: () => chain, eq: () => chain,
            single: async () => ({ data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "admin_plans_code_key"' } }),
          };
          return chain;
        },
      }),
    }));
    const { savePlan } = await import('@/lib/superAdminSupabase');
    await expect(savePlan({ name: 'Basic', code: 'basic' } as any)).rejects.toThrow(/already exists/i);
    await expect(savePlan({ name: 'Basic', code: 'basic' } as any)).rejects.not.toThrow(/admin_plans_code_key/);
    vi.doUnmock('@/lib/supabase');
  });
});

// ---------- 4. the backdrop -------------------------------------------------------------------------------------------
describe('useBackdropClose — a stray click does not throw a form away', () => {
  let view: ReturnType<typeof mount> | null = null;
  afterEach(() => { view?.unmount(); view = null; document.body.innerHTML = ''; vi.restoreAllMocks(); });

  async function Harness(onClose: () => void) {
    const { useBackdropClose } = await import('@/lib/useBackdropClose');
    return function Dlg() {
      const [text, setText] = useState('');
      const { backdropProps, requestClose } = useBackdropClose(text !== '', onClose);
      return h('div', { 'data-backdrop': '1', ...backdropProps },
        h('div', { 'data-card': '1', onClick: (e: any) => e.stopPropagation() },
          h('input', { 'data-input': '1', value: text, onChange: (e: any) => setText(e.target.value) }),
          h('button', { 'data-cancel': '1', onClick: requestClose }, 'Cancel')));
    };
  }
  const press = (el: Element, type: string) => act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true })); });
  const clickBackdrop = () => { const b = q('[data-backdrop]')!; press(b, 'mousedown'); press(b, 'mouseup'); press(b, 'click'); };

  it('nothing typed: a deliberate click on the backdrop closes it', async () => {
    const onClose = vi.fn(); const Dlg = await Harness(onClose);
    view = mount(h(Dlg));
    clickBackdrop();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('something typed: the backdrop does NOT close it — the client is not lost', async () => {
    const onClose = vi.fn(); const Dlg = await Harness(onClose);
    view = mount(h(Dlg));
    typeInto(q<HTMLInputElement>('[data-input]'), 'Ali Burgers');
    clickBackdrop();
    expect(onClose).not.toHaveBeenCalled();
    expect(q<HTMLInputElement>('[data-input]')!.value).toBe('Ali Burgers');
  });

  it('a drag that STARTS inside the card (selecting text) and ends over the backdrop does not close it', async () => {
    const onClose = vi.fn(); const Dlg = await Harness(onClose);
    view = mount(h(Dlg));
    press(q('[data-input]')!, 'mousedown');           // pressed inside the card …
    press(q('[data-backdrop]')!, 'click');            // … released over the backdrop → the browser reports the click there
    expect(onClose).not.toHaveBeenCalled();
  });

  it('Cancel with something typed asks first; "no" keeps the dialog, "yes" closes it', async () => {
    const onClose = vi.fn(); const Dlg = await Harness(onClose);
    const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    (window as any).confirm = confirm;
    view = mount(h(Dlg));
    typeInto(q<HTMLInputElement>('[data-input]'), 'x');
    click(q('[data-cancel]'));
    expect(confirm).toHaveBeenCalledTimes(1); expect(onClose).not.toHaveBeenCalled();
    click(q('[data-cancel]'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Cancel with nothing typed closes without asking', async () => {
    const onClose = vi.fn(); const Dlg = await Harness(onClose);
    const confirm = vi.fn(() => false); (window as any).confirm = confirm;
    view = mount(h(Dlg));
    click(q('[data-cancel]'));
    expect(confirm).not.toHaveBeenCalled(); expect(onClose).toHaveBeenCalledTimes(1);
  });
});

// ---------- 4b. the real Marketing Contacts form ----------------------------------------------------------------------
describe('Marketing Contacts — the Add Contact form keeps what was typed', () => {
  let view: ReturnType<typeof mount> | null = null;
  afterEach(() => { view?.unmount(); view = null; document.body.innerHTML = ''; });

  it('typing a client then clicking the dark area leaves the form (and the name) in place', async () => {
    vi.resetModules();
    vi.doMock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
    vi.doMock('@/lib/legacyFirebaseGuard', () => ({ firestoreUnavailable: () => true, legacyRead: () => undefined }));
    vi.doMock('@/lib/firebase', () => ({ fbDb: () => ({}) }));
    vi.doMock('@/lib/marketingContacts', () => ({
      fetchContacts: async () => [], createContact: vi.fn(async () => 'c1'), updateContact: vi.fn(), deleteContact: vi.fn(),
      CONTACT_SOURCES: ['Facebook Ads', 'Referral'],
    }));
    vi.doMock('@/lib/supabase', () => ({ sb: () => ({ from: () => ({ select: () => ({ order: async () => ({ data: [] }) }) }) }) }));
    vi.doMock('@/components/ClientBillingDialog', () => ({ default: () => null }));
    vi.doMock('@/lib/clientExport', () => ({ exportClientsToExcel: vi.fn(), exportClientsToCSV: vi.fn(), exportClientsToPDF: vi.fn() }));
    const { default: Panel } = await import('@/components/MarketingContactsPanel');
    view = mount(h(Panel));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    click(byText('Add Contact'));
    const input = document.body.querySelector('input[placeholder="e.g. Ali Khan"]') as HTMLInputElement;
    expect(input).not.toBeNull();
    typeInto(input, 'Hafiz Taimoor');
    const backdrop = document.body.querySelector('.fixed.inset-0.z-50') as HTMLElement;
    const fire = (type: string) => act(() => { backdrop.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true })); });
    fire('mousedown'); fire('click');
    const again = document.body.querySelector('input[placeholder="e.g. Ali Khan"]') as HTMLInputElement | null;
    expect(again).not.toBeNull();
    expect(again!.value).toBe('Hafiz Taimoor');
    vi.doUnmock('@/lib/marketingContacts'); vi.doUnmock('@/lib/supabase'); vi.doUnmock('sonner');
    vi.doUnmock('@/components/ClientBillingDialog'); vi.doUnmock('@/lib/clientExport');
    vi.doUnmock('@/lib/legacyFirebaseGuard'); vi.doUnmock('@/lib/firebase');
  });
});
