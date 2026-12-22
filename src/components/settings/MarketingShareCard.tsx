// Settings → General → Offers & marketing (v1.155.0).
// One switch, off until the owner turns it on: "Let Digital Target send offers to my customers". It never shares the whole
// customer list — only the people who ticked "agreed to receive offers" at the till, and each of them can be withdrawn.
// The page autosaves like every other setting; the switch changes `settings.marketingShareWithDT` and when it changed.
import { useEffect, useState } from 'react';
import { Megaphone } from 'lucide-react';
import { consentCount, onConsentChange } from '@/lib/marketingConsent';
import type { RestaurantSettings } from '@/lib/types';

export default function MarketingShareCard({ settings, setSettings }: {
  settings: RestaurantSettings; setSettings: (s: RestaurantSettings) => void;
}) {
  const [agreed, setAgreed] = useState(() => consentCount());
  useEffect(() => onConsentChange(() => setAgreed(consentCount())), []);
  const on = settings.marketingShareWithDT === true;
  const toggle = () => setSettings({ ...settings, marketingShareWithDT: !on, marketingShareChangedAt: new Date().toISOString() });

  return (
    <div className="rounded-lg border p-3 space-y-2" data-testid="marketing-share-card">
      <div className="flex items-start justify-between gap-3">
        <label className="text-xs font-bold flex items-center gap-1.5"><Megaphone className="h-3.5 w-3.5" /> Offers &amp; marketing</label>
        <button
          type="button" role="switch" aria-checked={on} aria-label="Let Digital Target send offers to my customers" data-marketing-share-switch
          onClick={toggle}
          className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${on ? 'bg-primary' : 'bg-muted-foreground/30'}`}
        >
          <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${on ? 'left-[18px]' : 'left-0.5'}`} />
        </button>
      </div>
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        <b>Let Digital Target send offers and run campaigns for my restaurant.</b> Only the customers who agreed to receive offers
        (the tick under the phone number on the bill) can ever be shared — never the rest of your customer list.
        {' '}It is <b>{on ? 'ON' : 'OFF'}</b>.
        {' '}<span data-marketing-agreed-count>{agreed}</span> customer{agreed === 1 ? ' has' : 's have'} agreed so far.
      </p>
      <p className="text-[11px] text-muted-foreground">
        Turn it off at any time and they leave Digital Target's list at once. A customer who asks to stop is un-ticked on the bill,
        or erased under Privacy below.
        {settings.marketingShareChangedAt && <> Last changed {new Date(settings.marketingShareChangedAt).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}.</>}
      </p>
    </div>
  );
}
