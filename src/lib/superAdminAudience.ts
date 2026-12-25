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
  // v1.156.0 — present once migration 20261222110000 is applied; absent (undefined) before it
  lat?: number | null; lng?: number | null; location_source?: string | null;
  orders?: number; spent?: number; grade?: string; last_order_at?: string | null; fav_category?: string | null;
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

// ---- v1.156.0 — insights: aggregates only (no person) for the map and the breakdowns ----
export interface InsightCity { city: string; restaurants: number; customers: number; repeat: number; premium: number; orders: number; spent: number; located: number; agreed: number; reachable: number }
export interface InsightRestaurant { tenant_id: string; restaurant: string; city: string; shared: boolean; customers: number; repeat: number; premium: number; orders: number; spent: number; agreed: number; reachable: number }
export interface InsightBucket { bucket: string; customers: number }
export interface InsightCategory { category: string; qty: number; orders: number }
export interface InsightCell { tenant_id: string; city: string; lat: number; lng: number; customers: number; orders: number; spent: number }
export interface InsightPin { tenant_id: string; restaurant: string; branch: string; city: string; lat: number; lng: number }
export interface Insights { by_city: InsightCity[]; by_restaurant: InsightRestaurant[]; frequency: InsightBucket[]; categories: InsightCategory[]; cells: InsightCell[]; pins: InsightPin[] }

const arr = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
/** A coordinate, or NaN: a missing one is NOT 0 (Number(null) is 0, which would put a pin in the Atlantic). */
const coord = (v: unknown) => (v === null || v === undefined || v === '' ? NaN : Number(v));

export async function fetchInsights(opts: { tenantId?: string | null; city?: string | null } = {}): Promise<Insights> {
  const { data, error } = await (sb() as any).rpc('sa_customer_insights', { p_tenant: opts.tenantId || null, p_city: opts.city || null });
  if (error) explain(error);
  const d = (data ?? {}) as Record<string, unknown>;
  return {
    by_city: arr<InsightCity>(d.by_city).map(r => ({ ...r, city: r.city || 'Unknown', customers: num(r.customers), repeat: num(r.repeat), premium: num(r.premium), orders: num(r.orders), spent: num(r.spent), located: num(r.located), agreed: num(r.agreed), reachable: num(r.reachable), restaurants: num(r.restaurants) })),
    by_restaurant: arr<InsightRestaurant>(d.by_restaurant).map(r => ({ ...r, shared: r.shared === true, customers: num(r.customers), repeat: num(r.repeat), premium: num(r.premium), orders: num(r.orders), spent: num(r.spent), agreed: num(r.agreed), reachable: num(r.reachable) })),
    frequency: arr<InsightBucket>(d.frequency).map(r => ({ bucket: String(r.bucket), customers: num(r.customers) })),
    categories: arr<InsightCategory>(d.categories).map(r => ({ category: r.category || 'Other', qty: num(r.qty), orders: num(r.orders) })),
    cells: arr<InsightCell>(d.cells).filter(r => Number.isFinite(coord(r.lat)) && Number.isFinite(coord(r.lng))).map(r => ({ ...r, lat: coord(r.lat), lng: coord(r.lng), customers: num(r.customers), orders: num(r.orders), spent: num(r.spent) })),
    pins: arr<InsightPin>(d.pins).filter(r => Number.isFinite(coord(r.lat)) && Number.isFinite(coord(r.lng))).map(r => ({ ...r, lat: coord(r.lat), lng: coord(r.lng) })),
  };
}

/** Before migration 20261222110000 only the v1.155 counts exist: show what they can (no map, no categories). */
export function insightsFromCounts(rows: CityCountRow[]): Insights {
  const cities = totalsByCity(rows);
  const byRest = new Map<string, InsightRestaurant>();
  for (const r of rows) {
    const e = byRest.get(r.tenant_id) ?? { tenant_id: r.tenant_id, restaurant: r.restaurant, city: r.city, shared: r.shared, customers: 0, repeat: 0, premium: 0, orders: 0, spent: 0, agreed: 0, reachable: 0 };
    e.customers += r.customers; e.agreed += r.agreed; if (r.shared) e.reachable += r.agreed; byRest.set(r.tenant_id, e);
  }
  return {
    by_city: cities.map(c => ({ city: c.city, restaurants: c.restaurants, customers: c.customers, repeat: 0, premium: 0, orders: 0, spent: 0, located: 0, agreed: c.agreed, reachable: c.shared })),
    by_restaurant: Array.from(byRest.values()).sort((a, b) => b.customers - a.customers),
    frequency: [], categories: [], cells: [], pins: [],
  };
}

/** Order-frequency buckets always in the same order, with the empty ones present. */
export function frequencyBuckets(rows: InsightBucket[]): InsightBucket[] {
  const by = new Map(rows.map(r => [r.bucket, r.customers] as const));
  return ['0', '1', '2-4', '5-9', '10+'].map(b => ({ bucket: b, customers: by.get(b) ?? 0 }));
}

export const GRADE_ORDER = ['platinum', 'gold', 'silver', 'regular'] as const;
/** Premium = Gold or Platinum: the same ladder the till uses (Rs 20,000 and Rs 50,000 spent). */
export const isPremium = (grade?: string) => grade === 'platinum' || grade === 'gold';

/** Where a person's pin goes: a real coordinate, or nothing (never 0,0). */
export function hasLocation(r: { lat?: number | null; lng?: number | null }): r is { lat: number; lng: number } {
  return typeof r.lat === 'number' && typeof r.lng === 'number' && Number.isFinite(r.lat) && Number.isFinite(r.lng)
    && Math.abs(r.lat) <= 90 && Math.abs(r.lng) <= 180 && !(r.lat === 0 && r.lng === 0);
}
export const mapsLink = (lat: number, lng: number) => `https://www.google.com/maps?q=${lat},${lng}`;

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
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';       // a coordinate such as -33.86 is a number, not a formula
  let s = v == null ? '' : String(v).replace(/\r?\n/g, ' ').trim();
  if (/^[=+\-@]/.test(s) && !/^\+?[\d\s()-]+$/.test(s)) s = `'${s}`;     // a phone number may start with + or 0 and stays as written
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const HEAD = ['City', 'Restaurant', 'Name', 'Phone', 'WhatsApp', 'Address', 'Latitude', 'Longitude', 'Map link', 'Orders', 'Spent', 'Grade', 'Favourite category', 'Last order', 'Agreed on'];

/** One export row per person; the same columns in CSV, Excel and PDF so the three files can be compared. */
export function exportMatrix(rows: AudienceRow[]): Array<Array<string | number>> {
  return rows.map(r => {
    const wa = whatsappDigits(r.phone);
    const loc = hasLocation(r);
    return [
      r.city, r.restaurant, r.name ?? '', r.phone, wa ? `https://wa.me/${wa}` : '', r.address ?? '',
      loc ? r.lat : '', loc ? r.lng : '', loc ? mapsLink(r.lat, r.lng) : '',
      r.orders ?? '', r.spent ?? '', r.grade ?? '', r.fav_category ?? '',
      r.last_order_at ? r.last_order_at.slice(0, 10) : '', r.agreed_at ? r.agreed_at.slice(0, 10) : '',
    ];
  });
}

export function audienceCsv(rows: AudienceRow[]): string {
  const lines = exportMatrix(rows).map(r => r.map(csvCell).join(','));
  // The BOM makes Excel read Urdu names as UTF-8 instead of garbage.
  return '\uFEFF' + [HEAD.join(','), ...lines].join('\r\n');
}

/** A cell that would run as a formula in Excel is written as text. */
const safeCell = (v: string | number): string | number => (typeof v === 'string' && /^[=+\-@]/.test(v) && !/^\+?[\d\s()-]+$/.test(v) ? `'${v}` : v);

export async function audienceXlsxBlob(rows: AudienceRow[]): Promise<Blob> {
  const XLSX = await import('xlsx');
  const ws = XLSX.utils.aoa_to_sheet([HEAD, ...exportMatrix(rows).map(r => r.map(safeCell))]);
  ws['!cols'] = [12, 22, 22, 15, 26, 34, 10, 10, 30, 8, 10, 10, 18, 11, 11].map(wch => ({ wch }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Audience');
  const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  return new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

export async function audiencePdfBlob(rows: AudienceRow[], title = 'Marketing audience'): Promise<Blob> {
  const { default: jsPDF } = await import('jspdf');
  const autoTable = (await import('jspdf-autotable')).default;
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const w = doc.internal.pageSize.getWidth();
  doc.setFillColor(60, 9, 108); doc.rect(0, 0, w, 54, 'F');
  doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); doc.setFontSize(16);
  doc.text(`Digital Target — ${title}`, 28, 26);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10);
  doc.text(`${new Date().toLocaleDateString('en-GB')} · ${rows.length} contact${rows.length === 1 ? '' : 's'}`, 28, 42);
  // The PDF carries the columns a person reads; coordinates and links are in the CSV / Excel file.
  const cols = ['City', 'Restaurant', 'Name', 'Phone', 'Address', 'Orders', 'Spent', 'Grade', 'Favourite', 'Last order'];
  const idx = [0, 1, 2, 3, 5, 9, 10, 11, 12, 13];
  autoTable(doc, {
    startY: 66,
    head: [cols],
    body: exportMatrix(rows).map(r => idx.map(i => String(r[i] ?? ''))),
    styles: { fontSize: 8, cellPadding: 3 },
    headStyles: { fillColor: [124, 58, 237] },
    margin: { left: 28, right: 28 },
  });
  return doc.output('blob') as Blob;
}

/** wa.me wants digits with the country code: 0300-1234567 → 923001234567. */
export function whatsappDigits(phone: string): string {
  const d = String(phone || '').replace(/\D/g, '');
  if (!d) return '';
  if (d.startsWith('92') && d.length >= 12) return d;
  if (d.startsWith('0')) return '92' + d.slice(1);
  return d.length === 10 ? '92' + d : d;
}


// ---------------------------------------------------------------- v1.158.0 — what one person ordered
export interface CustomerOrderLine { name: string | null; qty: number; category: string | null }
export interface CustomerOrder { at: string; type: string; status: string | null; total: number | null; items: CustomerOrderLine[] }
export interface CustomerOrders { name: string | null; phone: string | null; address: string | null; orders: CustomerOrder[] }

/** When and what one person on the list ordered, newest first. The database refuses anyone who is not on the list. */
export async function fetchCustomerOrders(tenantId: string, phone: string, limit = 30): Promise<CustomerOrders> {
  const { data, error } = await (sb() as any).rpc('sa_customer_orders', { p_tenant: tenantId, p_phone: phone, p_limit: limit });
  if (error) explain(error);
  const d = (data ?? {}) as Record<string, unknown>;
  return {
    name: (d.name as string) ?? null, phone: (d.phone as string) ?? null, address: (d.address as string) ?? null,
    orders: arr<CustomerOrder>(d.orders).map(o => ({
      at: String(o.at ?? ''), type: String(o.type ?? ''), status: (o.status as string) ?? null,
      total: o.total === null || o.total === undefined ? null : num(o.total),
      items: arr<CustomerOrderLine>(o.items).map(i => ({ name: (i.name as string) ?? null, qty: num(i.qty), category: (i.category as string) ?? null })),
    })),
  };
}
