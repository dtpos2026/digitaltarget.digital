import { useMemo } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Badge } from '@/components/ui/badge';
import { MapPin, Phone, Star } from 'lucide-react';
import { money } from '@/lib/currency';
import type { CustomerProfile } from '@/lib/types';
import { getCustomerHistory, getCustomerUsualItem } from '@/lib/store';
import { gradeColor, computeGrade } from '@/lib/customers';
import { primaryAddress } from '@/lib/customerAddress';
import { formatTimeOfDay } from '@/lib/timeFormat';

const dayOf = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
};

/**
 * v1.154.0 — what this customer has ordered, at the till.
 *
 * Opened from the strip under the customer fields once a number is recognised: who they are, how much they have spent,
 * the dish they order most ("the usual?") and their last bills, one line each with the items. Live bills plus the ones
 * Day Close has archived, so a customer from last month still has a history.
 */
export default function CustomerHistoryDialog({ customer, open, onOpenChange }: {
  customer: CustomerProfile | null; open: boolean; onOpenChange: (o: boolean) => void;
}) {
  const rows = useMemo(() => (open && customer ? getCustomerHistory(customer.phone || customer.id, 15) : []), [open, customer]);
  const usual = useMemo(() => (open && customer ? getCustomerUsualItem(customer.phone || customer.id) : undefined), [open, customer]);
  if (!customer) return null;
  const grade = customer.grade || computeGrade(customer.totalSpent || 0);
  const address = primaryAddress(customer);
  const avg = customer.totalOrders ? Math.round((customer.totalSpent || 0) / customer.totalOrders) : 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg" data-customer-history>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <span className="truncate">{customer.name || 'Customer'}</span>
            <Badge className={`text-[9px] uppercase ${gradeColor(grade)}`}>{grade}</Badge>
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-1 text-xs text-muted-foreground">
          <div className="flex items-center gap-1.5"><Phone className="h-3 w-3" /> <span dir="ltr">{customer.phone}</span></div>
          {address && <div className="flex items-start gap-1.5"><MapPin className="mt-0.5 h-3 w-3 shrink-0" /> <span>{address}</span></div>}
        </div>

        <div className="grid grid-cols-3 gap-2 text-center">
          <Stat label="Orders" value={String(customer.totalOrders || 0)} />
          <Stat label="Spent" value={money(customer.totalSpent || 0)} />
          <Stat label="Average bill" value={avg ? money(avg) : '—'} />
        </div>

        {usual && (
          <div className="flex items-center gap-1.5 rounded-md bg-muted/60 px-3 py-2 text-xs" data-customer-usual>
            <Star className="h-3.5 w-3.5 text-amber-500" /> Usually orders <strong>{usual}</strong>
          </div>
        )}

        <div className="max-h-[42vh] overflow-y-auto rounded-md border">
          {rows.length === 0 ? (
            <div className="p-6 text-center text-xs text-muted-foreground" data-customer-history-empty>
              No bills for this number yet. They will show here as soon as the first one is paid.
            </div>
          ) : rows.map(r => (
            <div key={r.id} data-customer-history-row className="border-b px-3 py-2 last:border-0">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold">#{r.number} <span className="font-normal capitalize text-muted-foreground">· {r.type.replace('-', ' ')}</span></span>
                <span className="tabular-nums font-semibold">{money(r.total)}</span>
              </div>
              <div className="mt-0.5 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                <span className="truncate">{r.items || `${r.itemCount} items`}</span>
                <span className="shrink-0 tabular-nums">{dayOf(r.at)} · {formatTimeOfDay(r.at)}{r.counted ? '' : ` · ${r.status}`}</span>
              </div>
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border px-2 py-2">
      <div className="text-[10px] uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="mt-0.5 truncate text-sm font-bold tabular-nums">{value}</div>
    </div>
  );
}
