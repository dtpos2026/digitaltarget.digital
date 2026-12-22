// Super Admin → Marketing audience (v1.155.0).
// The restaurants' customers, city-wise — but only the people who AGREED to receive offers, at restaurants that ALLOWED it.
// The numbers above the list are counts only; the list itself is the consented audience. Every open and every export is
// recorded on the server (admin_audience_log). A person who did not agree cannot be shown here, whatever this screen does:
// the database function never returns them.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Download, Loader2, MapPin, MessageCircle, RefreshCw, Search, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  AudienceNotInstalled, audienceCsv, fetchAudience, fetchCityCounts, logAudienceExport, totalsByCity, whatsappDigits,
  type AudienceRow, type CityCountRow,
} from '@/lib/superAdminAudience';

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function SuperAdminAudience() {
  const [counts, setCounts] = useState<CityCountRow[]>([]);
  const [audience, setAudience] = useState<AudienceRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notInstalled, setNotInstalled] = useState(false);
  const [city, setCity] = useState('');
  const [tenant, setTenant] = useState('');
  const [q, setQ] = useState('');

  const load = useCallback(async () => {
    setLoading(true); setError(null); setNotInstalled(false);
    try {
      const [c, a] = await Promise.all([fetchCityCounts(), fetchAudience()]);
      setCounts(c); setAudience(a);
    } catch (e: any) {
      if (e instanceof AudienceNotInstalled) setNotInstalled(true);
      else setError(e?.message || 'Could not load the audience');
    }
    setLoading(false);
  }, []);
  useEffect(() => { void load(); }, [load]);

  const cities = useMemo(() => totalsByCity(counts), [counts]);
  const totals = useMemo(() => ({
    customers: counts.reduce((s, r) => s + r.customers, 0),
    agreed: counts.reduce((s, r) => s + r.agreed, 0),
    reachable: audience.length,
    sharing: new Set(counts.filter(r => r.shared).map(r => r.tenant_id)).size,
    restaurants: new Set(counts.map(r => r.tenant_id)).size,
  }), [counts, audience]);

  const restaurants = useMemo(() => {
    const m = new Map<string, { id: string; name: string; cities: Set<string>; customers: number; agreed: number; shared: boolean }>();
    for (const r of counts) {
      const e = m.get(r.tenant_id) ?? { id: r.tenant_id, name: r.restaurant, cities: new Set<string>(), customers: 0, agreed: 0, shared: r.shared };
      e.cities.add(r.city); e.customers += r.customers; e.agreed += r.agreed; m.set(r.tenant_id, e);
    }
    return Array.from(m.values()).sort((a, b) => b.customers - a.customers);
  }, [counts]);

  const shown = useMemo(() => {
    const f = q.trim().toLowerCase();
    return audience.filter(r =>
      (!city || r.city.toLowerCase() === city.toLowerCase())
      && (!tenant || r.tenant_id === tenant)
      && (!f || [r.name, r.phone, r.address, r.restaurant, r.city].some(v => (v || '').toLowerCase().includes(f))));
  }, [audience, city, tenant, q]);

  const exportCsv = async () => {
    if (!shown.length) { toast.error('Nothing to export'); return; }
    download(`marketing-audience-${(city || 'all-cities').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${new Date().toISOString().slice(0, 10)}.csv`, audienceCsv(shown));
    await logAudienceExport(shown.length, { tenantId: tenant || null, city: city || null });
    toast.success(`${shown.length} contact${shown.length === 1 ? '' : 's'} exported — recorded in the access log`);
  };

  if (loading) {
    return <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground" data-audience-loading><Loader2 className="h-4 w-4 animate-spin" /> Loading the audience…</div>;
  }
  if (notInstalled) {
    return (
      <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-5 text-sm" data-audience-not-installed>
        <div className="font-bold">The database part is not installed yet</div>
        <p className="mt-1 text-muted-foreground">
          This screen reads three database functions. Run <code className="rounded bg-muted px-1">supabase/migrations/20261222100000_v1_155_0_marketing_audience.sql</code> once
          (Supabase → SQL editor), then press Refresh. Nothing else changes, and no customer data is touched.
        </p>
        <Button size="sm" variant="outline" className="mt-3" onClick={() => void load()}><RefreshCw className="mr-1 h-3.5 w-3.5" /> Refresh</Button>
      </div>
    );
  }
  if (error) {
    return (
      <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-5 text-sm" data-audience-error>
        <div className="font-bold">Could not load the audience</div>
        <p className="mt-1 text-muted-foreground">{error}</p>
        <Button size="sm" variant="outline" className="mt-3" onClick={() => void load()}><RefreshCw className="mr-1 h-3.5 w-3.5" /> Try again</Button>
      </div>
    );
  }

  return (
    <div className="space-y-4" data-audience-root>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-extrabold"><MapPin className="h-5 w-5 text-violet-600" /> Marketing audience</h2>
          <p className="mt-0.5 max-w-2xl text-xs text-muted-foreground">
            City-wise customers of the restaurants — the list shows only people who <b>agreed to receive offers</b>, at restaurants that
            <b> allowed Digital Target</b> to use them (Settings → Offers &amp; marketing). Everyone else appears as a count only.
          </p>
        </div>
        <Button size="sm" variant="outline" onClick={() => void load()}><RefreshCw className="mr-1 h-3.5 w-3.5" /> Refresh</Button>
      </div>

      <div className="grid grid-cols-2 gap-2 md:grid-cols-4" data-audience-cards>
        {[
          ['Customers', totals.customers, `${totals.restaurants} restaurant${totals.restaurants === 1 ? '' : 's'}`],
          ['Agreed to offers', totals.agreed, 'said yes at the till'],
          ['Reachable now', totals.reachable, 'agreed + restaurant allows it'],
          ['Restaurants sharing', totals.sharing, `of ${totals.restaurants}`],
        ].map(([label, value, sub]) => (
          <div key={String(label)} className="rounded-xl border bg-card p-3">
            <div className="text-[10px] font-bold uppercase text-muted-foreground">{label}</div>
            <div className="text-2xl font-extrabold tabular-nums" data-audience-card={String(label)}>{value}</div>
            <div className="text-[10px] text-muted-foreground">{sub}</div>
          </div>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-xl border bg-card" data-audience-cities>
          <div className="border-b px-3 py-2 text-sm font-bold">By city</div>
          {cities.length === 0 ? <div className="p-4 text-xs text-muted-foreground">No customers yet.</div> : (
            <table className="w-full text-xs">
              <thead className="text-left text-[10px] uppercase text-muted-foreground">
                <tr><th className="px-3 py-1.5">City</th><th className="px-2">Restaurants</th><th className="px-2 text-right">Customers</th><th className="px-2 text-right">Agreed</th><th className="px-3 text-right">Reachable</th></tr>
              </thead>
              <tbody>
                {cities.map(c => (
                  <tr key={c.city} data-audience-city={c.city}
                    className={`cursor-pointer border-t hover:bg-muted/40 ${city.toLowerCase() === c.city.toLowerCase() ? 'bg-violet-500/10 font-bold' : ''}`}
                    onClick={() => setCity(city.toLowerCase() === c.city.toLowerCase() ? '' : c.city)}>
                    <td className="px-3 py-1.5">{c.city}</td>
                    <td className="px-2">{c.restaurants} <span className="text-muted-foreground">({c.sharing} sharing)</span></td>
                    <td className="px-2 text-right tabular-nums">{c.customers}</td>
                    <td className="px-2 text-right tabular-nums">{c.agreed}</td>
                    <td className="px-3 text-right tabular-nums">{c.shared}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <section className="rounded-xl border bg-card" data-audience-restaurants>
          <div className="border-b px-3 py-2 text-sm font-bold">By restaurant</div>
          {restaurants.length === 0 ? <div className="p-4 text-xs text-muted-foreground">No restaurants yet.</div> : (
            <table className="w-full text-xs">
              <thead className="text-left text-[10px] uppercase text-muted-foreground">
                <tr><th className="px-3 py-1.5">Restaurant</th><th className="px-2 text-right">Customers</th><th className="px-2 text-right">Agreed</th><th className="px-3">Sharing</th></tr>
              </thead>
              <tbody>
                {restaurants.map(r => (
                  <tr key={r.id} data-audience-restaurant={r.id}
                    className={`cursor-pointer border-t hover:bg-muted/40 ${tenant === r.id ? 'bg-violet-500/10 font-bold' : ''}`}
                    onClick={() => setTenant(tenant === r.id ? '' : r.id)}>
                    <td className="px-3 py-1.5">{r.name || '(no name)'} <span className="text-muted-foreground">· {Array.from(r.cities).join(', ')}</span></td>
                    <td className="px-2 text-right tabular-nums">{r.customers}</td>
                    <td className="px-2 text-right tabular-nums">{r.agreed}</td>
                    <td className="px-3">{r.shared
                      ? <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">Yes</span>
                      : <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">Not yet</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>

      <section className="rounded-xl border bg-card" data-audience-list>
        <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
          <div className="mr-auto text-sm font-bold">
            Audience <span className="font-normal text-muted-foreground" data-audience-count>· {shown.length} contact{shown.length === 1 ? '' : 's'}{city && ` in ${city}`}</span>
          </div>
          {(city || tenant) && <Button size="sm" variant="ghost" onClick={() => { setCity(''); setTenant(''); }}>Clear filters</Button>}
          <div className="relative w-48">
            <Search className="absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input value={q} onChange={e => setQ(e.target.value)} placeholder="Search name, phone, address…" className="h-8 pl-7 text-xs" data-audience-search />
          </div>
          <Button size="sm" className="bg-emerald-600 text-white hover:bg-emerald-700" onClick={() => void exportCsv()} data-audience-export>
            <Download className="mr-1 h-3.5 w-3.5" /> Export CSV
          </Button>
        </div>
        {shown.length === 0 ? (
          <div className="p-6 text-center text-xs text-muted-foreground" data-audience-empty>
            {audience.length === 0
              ? 'Nobody yet. A person appears here when they tick "agreed to receive offers" at the till AND their restaurant turns on Settings → Offers & marketing.'
              : 'Nothing matches the filters.'}
          </div>
        ) : (
          <div className="max-h-[480px] overflow-auto">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-card text-left text-[10px] uppercase text-muted-foreground">
                <tr><th className="px-3 py-1.5">City</th><th className="px-2">Restaurant</th><th className="px-2">Name</th><th className="px-2">Phone</th><th className="px-2">Address</th><th className="px-3" /></tr>
              </thead>
              <tbody>
                {shown.map((r, i) => (
                  <tr key={`${r.tenant_id}:${r.phone}:${i}`} className="border-t" data-audience-row>
                    <td className="px-3 py-1.5">{r.city}</td>
                    <td className="px-2">{r.restaurant}</td>
                    <td className="px-2 font-medium">{r.name || '—'}</td>
                    <td className="px-2 tabular-nums">{r.phone}</td>
                    <td className="max-w-[240px] truncate px-2" title={r.address || ''}>{r.address || '—'}</td>
                    <td className="px-3 text-right">
                      {whatsappDigits(r.phone) && (
                        <a href={`https://wa.me/${whatsappDigits(r.phone)}`} target="_blank" rel="noreferrer" aria-label={`WhatsApp ${r.name || r.phone}`}
                          className="inline-flex items-center rounded bg-green-600 px-1.5 py-1 text-white hover:bg-green-700"><MessageCircle className="h-3 w-3" /></a>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <p className="flex items-start gap-1.5 text-[11px] text-muted-foreground" data-audience-note>
        <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
        Every time this list is opened or exported it is recorded (who, when, how many). A restaurant can switch sharing off at any time and its
        people leave this list at once; a customer who asks to stop is un-ticked at the till or erased, and is gone from here the same way.
      </p>
    </div>
  );
}
