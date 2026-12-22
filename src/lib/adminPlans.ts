import { firestoreUnavailable, legacyRead } from './legacyFirebaseGuard';
// DT POS — Subscription Plans (Super Admin defined)
// Different from Packages: Plans = device-tier monthly/yearly tiers.
// Stored at top-level Firestore collection: adminPlans/{id}

import { fbDb } from '@/lib/firebase';
import {
  collection, doc, getDocs, addDoc, updateDoc, deleteDoc, serverTimestamp,
  query, orderBy,
} from 'firebase/firestore';

export interface AdminPlan {
  id: string;
  name: string;             // e.g. "Basic" / "Starter" / "Pro" / "Enterprise"
  maxDevices: number;       // 0 = unlimited
  monthlyRs: number;
  yearlyRs: number;
  features?: string[];
  active: boolean;
  createdAt?: any;
}

// v1.20.0 — Supabase mapping. The panel's camelCase shape is preserved so no
// UI code changes; snake_case stays inside this boundary.
async function fetchPlansSupabase(): Promise<AdminPlan[]> {
  const { listPlans } = await import('./superAdminSupabase');
  const rows = await listPlans();
  return rows.map(r => ({
    id: r.id, name: r.name,
    maxDevices: r.device_limit ?? 0,
    monthlyRs: Number(r.price || 0),
    yearlyRs: Number((r.features as any)?.yearlyRs ?? 0),
    features: ((r.features as any)?.list as string[]) ?? [],
    active: r.is_active !== false,
  }));
}

/**
 * v1.154.0 — the plan's `code` is the KEY restaurants point at (tenants.plan = 'basic'; the device-limit check looks the
 * plan up by that code). It used to be re-derived from the NAME on every save, so renaming "Basic" to "Basic Plus" — or
 * even saving a seeded plan whose code was not the slug of its name — changed the code, and every restaurant on that plan
 * silently fell back to the default of one device. The code is now set ONCE, when the plan is created, and never sent on an
 * update. A name with no letters or digits (Urdu, say) gets a generated code instead of an empty one.
 */
export function planCodeFor(name: string, now = Date.now()): string {
  const slug = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug || `plan-${now.toString(36)}`;
}

export function toDbPlan(d: Partial<AdminPlan>, forCreate = false): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (d.id !== undefined) out.id = d.id;
  if (d.name !== undefined) {
    out.name = d.name;
    if (forCreate) out.code = planCodeFor(d.name);
  }
  if (d.maxDevices !== undefined) out.device_limit = d.maxDevices;
  if (d.monthlyRs !== undefined) out.price = d.monthlyRs;
  if (d.active !== undefined) out.is_active = d.active;
  if (d.yearlyRs !== undefined || d.features !== undefined) {
    out.features = { yearlyRs: d.yearlyRs ?? 0, list: d.features ?? [] };
  }
  return out;
}

export async function fetchAdminPlans(): Promise<AdminPlan[]> {
  if (firestoreUnavailable()) return fetchPlansSupabase();
  const q = query(collection(fbDb(), 'adminPlans'), orderBy('createdAt', 'desc'));
  const snap = await getDocs(q);
  return snap.docs.map(d => ({ id: d.id, ...(d.data() as any) }));
}

export async function createAdminPlan(data: Omit<AdminPlan, 'id' | 'createdAt'>): Promise<string> {
  if (firestoreUnavailable()) {
    const { savePlan } = await import('./superAdminSupabase');
    const saved = await savePlan(toDbPlan(data, true) as any);
    return saved.id;
  }
  const ref = await addDoc(collection(fbDb(), 'adminPlans'), {
    ...data,
    createdAt: serverTimestamp(),
  });
  return ref.id;
}

export async function updateAdminPlan(id: string, data: Partial<AdminPlan>): Promise<void> {
  if (firestoreUnavailable()) {
    const { savePlan, listPlans } = await import('./superAdminSupabase');
    const row: Record<string, unknown> = { ...toDbPlan(data), id };
    // `features` is a jsonb the panel only partly owns — keep any key it does not edit instead of replacing the whole object.
    if (row.features) {
      const cur = (await listPlans()).find(p => p.id === id);
      row.features = { ...((cur?.features as Record<string, unknown>) ?? {}), ...(row.features as Record<string, unknown>) };
    }
    await savePlan(row as any);
    return;
  }
  await updateDoc(doc(fbDb(), 'adminPlans', id), data as any);
}

export async function deleteAdminPlan(id: string): Promise<void> {
  if (firestoreUnavailable()) {
    const { deletePlan } = await import('./superAdminSupabase');
    await deletePlan(id);
    return;
  }
  await deleteDoc(doc(fbDb(), 'adminPlans', id));
}
