// ============================================================
// v1.155.0 — who has AGREED to receive offers, and whether the restaurant lets Digital Target use that list.
//
// Two separate yeses, both required, both checked again by the database before anything reaches the Super Admin:
//   1. the CUSTOMER agreed ("send me offers") — one record per phone number, kept here and mirrored to the cloud;
//   2. the RESTAURANT turned on Settings → "Let Digital Target send offers to my customers" (settings.marketingShareWithDT).
// A customer who never agreed is never in the list, whatever the restaurant chose. Withdrawing is one tick; erasing a
// customer withdraws it too.
//
// The record lives in the same per-restaurant document store as the blocked-customer list (module_documents), so it needs
// no new column on `customers` and a till on an older build cannot break customer sync by sending a column the table lacks.
// ============================================================
import { getSettings } from './store';

export const CONSENT_KEY = 'dt-marketing-consent';
const EVT = 'dt-marketing-consent-changed';

export interface ConsentRecord {
  /** The last ten digits of the number — the same whichever way it was written. */
  id: string;
  phone: string;
  name?: string;
  city?: string;
  /** When they agreed (ISO). */
  at: string;
  by?: string;
  source: 'pos' | 'crm';
}

/** The key a number is stored under; '' when it is too short to be a mobile number (nobody can be contacted on it). */
export function consentKey(phone?: string | null): string {
  const d = String(phone ?? '').replace(/\D/g, '');
  if (d.length < 10) return '';
  return d.slice(-10);
}

function readList(): ConsentRecord[] {
  try {
    const v = JSON.parse(localStorage.getItem(CONSENT_KEY) || '[]');
    return Array.isArray(v) ? v.filter(r => r && typeof r.id === 'string') : [];
  } catch { return []; }
}

function writeList(list: ConsentRecord[]) {
  try { localStorage.setItem(CONSENT_KEY, JSON.stringify(list)); } catch { /* private mode */ }
  try { void import('./cloudDocs').then(m => m.mirrorList(CONSENT_KEY, list as unknown as any[])); } catch { /* offline */ }
  try { window.dispatchEvent(new CustomEvent(EVT)); } catch { /* no window */ }
}

export function onConsentChange(handler: () => void): () => void {
  window.addEventListener(EVT, handler);
  window.addEventListener('storage', handler);
  return () => { window.removeEventListener(EVT, handler); window.removeEventListener('storage', handler); };
}

export function getConsentList(): ConsentRecord[] { return readList(); }
export function consentCount(): number { return readList().length; }

export function hasConsent(phone?: string | null): boolean {
  const k = consentKey(phone);
  return !!k && readList().some(r => r.id === k);
}

/**
 * Record or withdraw one customer's agreement. Returns false (and changes nothing) when the number is too short to be a
 * person, or when nothing would change.
 */
export function setConsent(
  phone: string, agreed: boolean,
  who: { name?: string; city?: string; by?: string; source?: 'pos' | 'crm' } = {},
): boolean {
  const k = consentKey(phone);
  if (!k) return false;
  const list = readList();
  const i = list.findIndex(r => r.id === k);
  if (!agreed) {
    if (i < 0) return false;
    list.splice(i, 1);
    writeList(list);
    return true;
  }
  const rec: ConsentRecord = {
    id: k, phone: String(phone).trim(), name: who.name?.trim() || list[i]?.name, city: who.city?.trim() || list[i]?.city,
    at: list[i]?.at || new Date().toISOString(), by: who.by ?? list[i]?.by, source: who.source ?? list[i]?.source ?? 'pos',
  };
  if (i >= 0) {
    const same = list[i].phone === rec.phone && list[i].name === rec.name && list[i].city === rec.city;
    if (same) return false;
    list[i] = rec;
  } else list.push(rec);
  writeList(list);
  return true;
}

/** Restaurant-level switch. Off unless the owner turned it on. */
export function marketingShareEnabled(): boolean {
  try { return (getSettings() as { marketingShareWithDT?: boolean }).marketingShareWithDT === true; } catch { return false; }
}

/** Plain words for the till, so the cashier asks the same question every time. */
export const CONSENT_QUESTION = 'Customer agreed to receive offers (WhatsApp / SMS)';

/** v1.158.0 — the line shown at the till and on the privacy page: what happens to a number, and how to stop. */
export const CUSTOMER_NOTICE = 'Digital Target keeps this number and may send offers by WhatsApp / SMS. Never sold or shared with others; every offer has a “stop” line.';
