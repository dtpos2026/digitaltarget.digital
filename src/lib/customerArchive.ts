// ============================================================
// v1.157.0 — "Archive" instead of "Delete" for a customer.
//
// A customer's name, number, address and order history are the restaurant's most valuable record, and one wrong tap on the
// bin icon used to remove the profile from every list with no way back. Archiving only HIDES the person from the working
// list: the profile, the orders, the totals, the consent and the Super Admin counts are all untouched, and one tap brings
// the person back. Deleting for good is still possible, but it is a second, separate step taken from the archive.
//
// Kept as its own small per-restaurant list (mirrored to the cloud like the blocked-customer list) rather than a flag on
// the customer row, so no customer row is changed and no column is added.
// ============================================================
export const ARCHIVE_KEY = 'dt-customer-archive';
const EVT = 'dt-customer-archive-changed';

export interface ArchiveRecord { id: string; at: string }

function read(): ArchiveRecord[] {
  try {
    const v = JSON.parse(localStorage.getItem(ARCHIVE_KEY) || '[]');
    return Array.isArray(v) ? v.filter(r => r && typeof r.id === 'string') : [];
  } catch { return []; }
}

function write(list: ArchiveRecord[]) {
  try { localStorage.setItem(ARCHIVE_KEY, JSON.stringify(list)); } catch { /* private mode */ }
  try { void import('./cloudDocs').then(m => m.mirrorList(ARCHIVE_KEY, list as unknown as any[])); } catch { /* offline */ }
  try { window.dispatchEvent(new CustomEvent(EVT)); } catch { /* no window */ }
}

export function onArchiveChange(handler: () => void): () => void {
  window.addEventListener(EVT, handler);
  window.addEventListener('storage', handler);
  return () => { window.removeEventListener(EVT, handler); window.removeEventListener('storage', handler); };
}

export function getArchivedIds(): Set<string> { return new Set(read().map(r => r.id)); }
export function isArchived(id: string): boolean { return read().some(r => r.id === id); }
export function archivedCount(): number { return read().length; }

/** Hide one customer from the working list. Returns false when there is nothing to do. */
export function archiveCustomer(id: string): boolean {
  if (!id) return false;
  const list = read();
  if (list.some(r => r.id === id)) return false;
  list.push({ id, at: new Date().toISOString() });
  write(list);
  return true;
}

/** Bring one customer back. Returns false when they were not archived. */
export function restoreArchivedCustomer(id: string): boolean {
  const list = read();
  const next = list.filter(r => r.id !== id);
  if (next.length === list.length) return false;
  write(next);
  return true;
}
