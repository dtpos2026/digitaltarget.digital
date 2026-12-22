// ============================================================
// v1.155.0 — the Super Admin's marketing audience: the people who AGREED to receive offers, at the restaurants that
// ALLOWED it, city-wise. The consent rules are enforced by the database functions (see the migration
// 20261222100000_v1_155_0_marketing_audience.sql); this file only asks for the rows, groups them for the screen and
// builds the CSV. A person who did not agree can never appear here — there is nothing on this side to switch that off.
// ============================================================
import { sb } from './supabase';

export interface CityCountRow { tenant_id: string; restaurant: string; city: string; customers: number; agreed: number; shared: boolean }
export interface AudienceRow {
  tenant_id: string; restaurant: string; city: string;
  name: string | null; phone: string; address: string | null; agreed_at: string | null;
}
export interface CityTotal { city: string; restaurants: number; customers: number; agreed: number; sharing: number; shared: number }

/** The database part (migration 20261222100000) has not been applied yet. */
export class AudienceNotInstalled extends Error {
  constructor() { super('The database part of the marketing audience is not installed yet (migration 20261222100000_v1_155_0_marketing_audience.sql).'); }
}

function explain(e: any): never {
  const msg = String(e?.message ?? e ?? '');
  // 42883 = undefined function (Postgres), PGRST202 = function not found in the schema cache (PostgREST)
  if (e?.code === '42883' || e?.code === 'PGRST202' || /could not find the function|does not exist/i.test(msg)) throw new AudienceNotInstalled();
  if (e?.code === '42501' || /super admin only|permission denied/i.test(msg)) throw new Error('Only a Super Admin can open the marketing audience.');
  throw new Error(`Marketing audience: ${msg || 'failed'}`);
}

export async function fetchCityCounts(): Promise<CityCountRow[]> {
  const { data, error } = await (sb() as any).rpc('sa_customer_city_counts');
  if (error) explain(error);
  return ((data ?? []) as any[]).map(r => ({
    tenant_id: r.tenant_id, restaurant: r.restaurant ?? '', city: r.city || 'Unknown',
    customers: Number(r.customers) || 0, agreed: Number(r.agreed) || 0, shared: r.shared === true,
  }));
}

export async function fetchAudience(opts: { tenantId?: string | null; city?: string | null; limit?: number } = {}): Promise<AudienceRow[]> {
  const { data, error } = await (sb() as any).rpc('sa_marketing_audience', {
    p_tenant: opts.tenantId || null, p_city: opts.city || null, p_limit: opts.limit ?? 5000,
  });
  if (error) explain(error);
  return (data ?? []) as AudienceRow[];
}

/** Record that a list was exported — the file is built in the browser, so the server is told separately. */
export async function logAudienceExport(rows: number, opts: { tenantId?: string | null; city?: string | null } = {}): Promise<void> {
  try {
    await (sb() as any).rpc('sa_audience_log_export', { p_tenant: opts.tenantId || null, p_city: opts.city || null, p_rows: rows });
  } catch { /* the export itself must not fail because the note could not be written; the 'view' was already recorded */ }
}

/** One line per city: how many restaurants, customers, how many agreed, and how many restaurants have switched sharing on. */
export function totalsByCity(rows: CityCountRow[]): CityTotal[] {
  const map = new Map<string, { t: CityTotal; tenants: Set<string>; sharing: Set<string> }>();
  for (const r of rows) {
    const key = (r.city || 'Unknown').trim().toLowerCase();
    let e = map.get(key);
    if (!e) { e = { t: { city: r.city || 'Unknown', restaurants: 0, customers: 0, agreed: 0, sharing: 0, shared: 0 }, tenants: new Set(), sharing: new Set() }; map.set(key, e); }
    e.tenants.add(r.tenant_id);
    if (r.shared) e.sharing.add(r.tenant_id);
    e.t.customers += r.customers; e.t.agreed += r.agreed;
    if (r.shared) e.t.shared += r.agreed;          // people actually reachable: agreed AND the restaurant allows it
  }
  return Array.from(map.values())
    .map(({ t, tenants, sharing }) => ({ ...t, restaurants: tenants.size, sharing: sharing.size }))
    .sort((a, b) => b.customers - a.customers || a.city.localeCompare(b.city));
}

/** A spreadsheet reads a cell that starts with = + - or @ as a formula — a name like "=HYPERLINK(...)" must stay text. */
export function csvCell(v: unknown): string {
  let s = v == null ? '' : String(v).replace(/\r?\n/g, ' ').trim();
  if (/^[=+\-@]/.test(s) && !/^\+?[\d\s()-]+$/.test(s)) s = `'${s}`;     // a phone number may start with + or 0 and stays as written
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function audienceCsv(rows: AudienceRow[]): string {
  const head = ['City', 'Restaurant', 'Name', 'Phone', 'Address', 'Agreed on'];
  const lines = rows.map(r => [r.city, r.restaurant, r.name ?? '', r.phone, r.address ?? '', r.agreed_at ? r.agreed_at.slice(0, 10) : ''].map(csvCell).join(','));
  // The BOM makes Excel read Urdu names as UTF-8 instead of garbage.
  return '\uFEFF' + [head.join(','), ...lines].join('\r\n');
}

/** wa.me wants digits with the country code: 0300-1234567 → 923001234567. */
export function whatsappDigits(phone: string): string {
  const d = String(phone || '').replace(/\D/g, '');
  if (!d) return '';
  if (d.startsWith('92') && d.length >= 12) return d;
  if (d.startsWith('0')) return '92' + d.slice(1);
  return d.length === 10 ? '92' + d : d;
}
