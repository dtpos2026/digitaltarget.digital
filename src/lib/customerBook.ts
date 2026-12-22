// ============================================================
// CUSTOMER BOOK (v1.154.0) — a person is found by their phone number.
//
// The owner's words: "the customer is saved by the number — type the number and everything fills in, with the history of
// what they ordered". These are the pure rules for that; the store, the till and the cloud merge all use them, so the
// same number typed three different ways ("0300-1234567", "+92 300 1234567", "923001234567") is ONE person everywhere.
//
//   • phoneTail()      the part of a number that identifies the person — its last 10 digits.
//   • samePhone()      two spellings of one number.
//   • phoneMatches()   does what the cashier has typed so far belong to this number (a prefix, in any spelling).
//   • findByPhone()    the one profile for a number (if two exist by mistake, the one with the most orders).
//   • historyFor()     what a person ordered, newest first, one line each.
//   • isPlaceholderName() "Walk-in", "Unnamed"… — names that mean "we do not know yet" and may be replaced.
// Nothing here touches storage.
// ============================================================
import type { Order } from './types';

const digitsOf = (s?: string | null) => (s || '').replace(/\D/g, '');

/** The last 10 digits (or all of them, if there are fewer): the same whichever way the number was written. */
export function phoneTail(phone?: string | null): string {
  const d = digitsOf(phone);
  return d.length > 10 ? d.slice(-10) : d;
}

/** A number is only an identity when it is long enough to be one (a 4-digit "extension" is not a customer). */
export const MIN_PHONE_DIGITS = 7;

export function samePhone(a?: string | null, b?: string | null): boolean {
  const x = phoneTail(a); const y = phoneTail(b);
  return x.length >= MIN_PHONE_DIGITS && x === y;
}

/** The number without its country code or trunk zero: "0300 123" -> "300123", "+92 300 123" -> "300123". */
function national(digits: string): string {
  let d = digits;
  if (d.startsWith('0092')) d = d.slice(4);
  else if (d.startsWith('92') && d.length > 10) d = d.slice(2);
  return d.replace(/^0+/, '');
}

/** Does what has been typed so far (any spelling, even half a number) belong to this phone? */
export function phoneMatches(stored: string | null | undefined, typed: string): boolean {
  const raw = digitsOf(typed);
  // Half a number typed WITH its country code ("92300123") has not reached the length where national() can tell, so the
  // code is also tried off.
  const tries = new Set<string>([national(raw)]);
  if (raw.startsWith('0092')) tries.add(national(raw.slice(4)));
  else if (raw.startsWith('92')) tries.add(national(raw.slice(2)));
  const s = national(digitsOf(stored));
  if (!s) return false;
  for (const t of tries) if (t.length >= 3 && s.includes(t)) return true;
  return false;
}

export interface PersonLike { id?: string; phone?: string | null; totalOrders?: number }

/** The profile for a number. Two profiles for one number should not exist, but if they do the busier one is the person. */
export function findByPhone<T extends PersonLike>(customers: readonly T[], phone?: string | null): T | undefined {
  if (!phone || phoneTail(phone).length < MIN_PHONE_DIGITS) return undefined;
  let best: T | undefined;
  for (const c of customers) {
    if (!samePhone(c.phone, phone) && !samePhone(c.id, phone)) continue;
    if (!best || (c.totalOrders || 0) > (best.totalOrders || 0)) best = c;
  }
  return best;
}

const PLACEHOLDER = new Set(['', 'walk-in', 'walk in', 'walkin', 'unnamed', 'customer', 'guest', 'na', 'n/a', '-']);
export function isPlaceholderName(name?: string | null): boolean {
  return PLACEHOLDER.has((name || '').trim().toLowerCase());
}

// ---------------------------------------------------------------- history

export interface HistoryRow {
  id: string;
  number: number | string;
  at: string;          // ISO
  type: string;        // dine-in / takeaway / delivery …
  status: string;
  items: string;       // "2 × Zinger, 1 × Fries"
  itemCount: number;
  total: number;
  counted: boolean;    // paid / credit_received — the ones that make up "orders" and "spent"
}

export function itemsLine(o: Pick<Order, 'items'>, max = 70): string {
  const parts = (o.items || []).map(i => `${i.quantity || 1} × ${i.name}`);
  const line = parts.join(', ');
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

/** Everything this number ordered, newest first. `orders` may mix live and archived rows; a bill is listed once. */
export function historyFor(orders: readonly Order[], phone: string, limit = 15): HistoryRow[] {
  if (phoneTail(phone).length < MIN_PHONE_DIGITS) return [];
  const seen = new Set<string>();
  const rows: HistoryRow[] = [];
  for (const o of orders) {
    if (!o || seen.has(o.id)) continue;
    if (!samePhone(o.customer?.phone, phone) && !samePhone(o.creditCustomerPhone, phone)) continue;
    seen.add(o.id);
    rows.push({
      id: o.id,
      number: o.orderNumber ?? '',
      at: o.createdAt,           // when they ordered — not when a credit bill was settled
      type: o.orderType || '',
      status: o.status,
      items: itemsLine(o),
      itemCount: (o.items || []).reduce((n, i) => n + (i.quantity || 1), 0),
      total: o.grandTotal || 0,
      counted: o.status === 'paid' || o.status === 'credit_received',
    });
  }
  rows.sort((a, b) => (b.at || '').localeCompare(a.at || ''));
  return rows.slice(0, limit);
}

/** The dish this person orders most, from their history — what a cashier says first: "the usual?" */
export function usualItem(orders: readonly Order[], phone: string): string | undefined {
  const tally = new Map<string, number>();
  for (const o of orders) {
    if (!(o.status === 'paid' || o.status === 'credit_received')) continue;
    if (!samePhone(o.customer?.phone, phone) && !samePhone(o.creditCustomerPhone, phone)) continue;
    for (const i of o.items || []) tally.set(i.name, (tally.get(i.name) || 0) + (i.quantity || 1));
  }
  let best: string | undefined; let n = 0;
  for (const [name, q] of tally) if (q > n) { best = name; n = q; }
  return best;
}
