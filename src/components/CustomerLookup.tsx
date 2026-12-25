import { useEffect, useMemo, useRef, useState } from 'react';
import { History, UserCheck, UserPlus } from 'lucide-react';
import CustomerAutocomplete from '@/components/CustomerAutocomplete';
import CustomerHistoryDialog from '@/components/CustomerHistoryDialog';
import { findCustomerByPhone, onDataChange } from '@/lib/store';
import { phoneTail, MIN_PHONE_DIGITS } from '@/lib/customerBook';
import { money } from '@/lib/currency';
import { CONSENT_QUESTION, CUSTOMER_NOTICE, consentKey, hasConsent, onConsentChange, setConsent } from '@/lib/marketingConsent';
import type { CustomerProfile } from '@/lib/types';

/**
 * v1.154.0 — the customer fields on the bill: a person is found by their NUMBER.
 *
 * "Type the number and everything fills in, with what they ordered before" — that was how the old online software
 * worked, and the cart's two plain boxes did none of it (only the delivery pop-up suggested anyone). Now:
 *   • either box suggests customers as you type — a number in ANY spelling (0300…, +92 300…, 300…);
 *   • a complete number that belongs to a saved customer fills the name and address by itself (only boxes that are still
 *     empty — a name the cashier already typed is never overwritten), and a strip shows who it is, how many orders and
 *     how much, with a History button;
 *   • a complete number nobody has used says so — "New customer, saved with this bill" — so the cashier knows it will be kept.
 */
export default function CustomerLookup({ name, phone, onName, onPhone, onPick }: {
  name: string; phone: string;
  onName: (v: string) => void; onPhone: (v: string) => void;
  /** 'fill' = fill only what is empty (a number was recognised); 'replace' = the cashier chose this person from the list. */
  onPick: (c: CustomerProfile, mode: 'fill' | 'replace') => void;
}) {
  const [tick, setTick] = useState(0);
  const [showHistory, setShowHistory] = useState(false);
  useEffect(() => onDataChange(c => { if (c === 'customers' || c === '*') setTick(t => t + 1); }), []);
  useEffect(() => onConsentChange(() => setTick(t => t + 1)), []);

  const complete = phoneTail(phone).length >= 10;
  const known = useMemo(() => (phoneTail(phone).length >= MIN_PHONE_DIGITS ? findCustomerByPhone(phone) : undefined), [phone, tick]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fill once per recognised number — typing over a filled box afterwards must not be undone on the next keystroke.
  const filledFor = useRef('');
  useEffect(() => {
    if (!known) { filledFor.current = ''; return; }
    const key = `${known.id}|${phoneTail(phone)}`;
    if (filledFor.current === key) return;
    filledFor.current = key;
    onPick(known, 'fill');
  }, [known, phone]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (c: CustomerProfile) => { filledFor.current = `${c.id}|${phoneTail(c.phone)}`; onPick(c, 'replace'); };

  return (
    <div className="space-y-1" data-pos-customer-lookup>
      <div className="flex gap-1.5">
        <div data-pos-cust className="relative flex-1">
          <CustomerAutocomplete compact mode="name" value={name} onChange={onName} onSelect={pick} placeholder="Customer Name" />
        </div>
        <div data-pos-cust className="relative flex-1">
          <CustomerAutocomplete compact mode="phone" value={phone} onChange={onPhone} onSelect={pick} placeholder="Phone" />
        </div>
      </div>

      {known ? (
        <div data-customer-strip="known" className="flex items-center gap-2 rounded-md bg-emerald-500/10 px-2 py-1 text-[10px] text-emerald-800 dark:text-emerald-300">
          <UserCheck className="h-3 w-3 shrink-0" />
          <span className="min-w-0 flex-1 truncate">
            <strong>{known.name || 'Customer'}</strong> · {known.totalOrders || 0} order{(known.totalOrders || 0) === 1 ? '' : 's'}
            {(known.totalSpent || 0) > 0 && <> · {money(known.totalSpent || 0)}</>}
            {known.lastOrderAt && <> · last {new Date(known.lastOrderAt).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })}</>}
          </span>
          <button type="button" data-customer-history-open onClick={() => setShowHistory(true)}
            className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-bold hover:bg-emerald-500/20">
            <History className="h-3 w-3" /> History
          </button>
        </div>
      ) : complete ? (
        <div data-customer-strip="new" className="flex items-center gap-1.5 rounded-md bg-sky-500/10 px-2 py-1 text-[10px] text-sky-800 dark:text-sky-300">
          <UserPlus className="h-3 w-3 shrink-0" /> New customer — saved with this bill, and filled in automatically next time.
        </div>
      ) : null}

      {/* v1.155.0 — the one question the cashier asks. Ticked = this number agreed to receive offers; unticked = withdrawn.
          Nothing is shared with anyone unless the restaurant ALSO allows it in Settings (lib/marketingConsent). */}
      {complete && consentKey(phone) && (
        <label data-customer-consent className="flex cursor-pointer items-center gap-1.5 px-0.5 text-[10px] text-muted-foreground">
          <input
            type="checkbox" data-customer-consent-box className="h-3 w-3 accent-primary"
            checked={hasConsent(phone)}
            onChange={e => setConsent(phone, e.target.checked, { name: name || known?.name, city: known?.city, source: 'pos' })}
          />
          {CONSENT_QUESTION}
        </label>
      )}
      {/* v1.158.0 — the notice that makes "told at the till" true: shown whenever a full number is entered. */}
      {complete && consentKey(phone) && (
        <p data-customer-notice className="px-0.5 text-[10px] leading-snug text-muted-foreground">
          {CUSTOMER_NOTICE}
        </p>
      )}

      <CustomerHistoryDialog customer={known ?? null} open={showHistory && !!known} onOpenChange={setShowHistory} />
    </div>
  );
}
