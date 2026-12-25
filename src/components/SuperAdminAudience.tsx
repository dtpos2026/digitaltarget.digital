// Super Admin → Customers (v1.156.0; first built as "Marketing audience" in v1.155.0).
// Every restaurant's customers, city-wise, on a map: counts for everyone, and the full details — name, number, WhatsApp,
// address, location, orders, grade, favourite category — for the people who AGREED to receive offers at restaurants that
// ALLOWED it (both checked again by the database; nothing on this screen can widen it). Export to CSV / Excel / PDF.
// The density circles and the web lines are aggregates: a circle is ≥ 3 customers in about a square kilometre, never one home.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Download, FileSpreadsheet, FileText, Loader2, LocateFixed, MapPin, MessageCircle, RefreshCw, Search, Share2, ShieldCheck, ShoppingBag, Star, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { timeCycle } from '@/lib/timeFormat';
import { Input } from '@/components/ui/input';
import LeafletMap, { type MapCircle, type MapMarker, type MapPolyline } from '@/components/LeafletMap';
import {
  AudienceNotInstalled, audienceCsv, audiencePdfBlob, audienceXlsxBlob, fetchAudience, fetchCityCounts, fetchCustomerOrders, fetchInsights,
  frequencyBuckets, hasLocation, insightsFromCounts, isPremium, logAudienceExport, mapsLink, whatsappDigits,
  type AudienceRow, type CustomerOrders, type Insights,
} from '@/lib/superAdminAudience';

const GRADE_PIN: Record<string, MapMarker['color']> = { platinum: 'gold', gold: 'orange', silver: 'gray', regular: 'blue' };
const GRADE_BADGE: Record<string, string> = {
  platinum: 'bg-violet-500/15 text-violet-700', gold: 'bg-amber-500/15 text-amber-700', silver: 'bg-slate-500/15 text-slate-600', regular: 'bg-muted text-muted-foreground',
};
const rs = (n: number) => `Rs ${Math.round(n).toLocaleString('en-US')}`;
const esc = (s: string) => (s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const personId = (r: AudienceRow) => `p:${r.tenant_id}:${r.phone}`;

function download(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function SuperAdminAudience() {
  const [all, setAll] = useState<Insights | null>(null);            // the whole market — keeps the city / restaurant tables stable while filtering
  const [view, setView] = useState<Insights | null>(null);          // the same, for the chosen city / restaurant
  const [audience, setAudience] = useState<AudienceRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notInstalled, setNotInstalled] = useState(false);
  const [mapMissing, setMapMissing] = useState(false);              // migration 1 applied, migration 2 not yet
  const [city, setCity] = useState('');
  const [tenant, setTenant] = useState('');
  const [q, setQ] = useState('');
  const [premiumOnly, setPremiumOnly] = useState(false);
  const [category, setCategory] = useState('');
  // v1.158.0 — only people who ordered since this day, and the orders of the one person opened
  const [since, setSince] = useState('');
  const [ordersOf, setOrdersOf] = useState<AudienceRow | null>(null);
  const [orderData, setOrderData] = useState<CustomerOrders | null>(null);
  const [orderBusy, setOrderBusy] = useState(false);
  const [orderError, setOrderError] = useState('');
  const [web, setWeb] = useState(true);
  const [focus, setFocus] = useState<{ id: string; nonce: number } | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError(null); setNotInstalled(false); setMapMissing(false);
    try {
      const [ins, aud] = await Promise.allSettled([fetchInsights(), fetchAudience()]);
      if (aud.status === 'rejected') throw aud.reason;
      setAudience(aud.value);
      if (ins.status === 'fulfilled') { setAll(ins.value); setView(ins.value); }
      else if (ins.reason instanceof AudienceNotInstalled) {
        // the v1.155 functions exist but the v1.156 insights do not: show the counts they can give, and say what is missing
        const base = insightsFromCounts(await fetchCityCounts());
        setAll(base); setView(base); setMapMissing(true);
      } else throw ins.reason;
    } catch (e: any) {
      if (e instanceof AudienceNotInstalled) setNotInstalled(true);
      else setError(e?.message || 'Could not load the customers');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  // a chosen city / restaurant re-asks the database, so the map, categories and frequency follow it
  useEffect(() => {
    if (!all || mapMissing) return;
    if (!city && !tenant) { setView(all); return; }
    let live = true;
    fetchInsights({ city: city || null, tenantId: tenant || null })
      .then(v => { if (live) setView(v); })
      .catch(e => { if (live) toast.error(e?.message || 'Could not filter'); });
    return () => { live = false; };
  }, [city, tenant, all, mapMissing]);

  const cities = all?.by_city ?? [];
  const restaurants = all?.by_restaurant ?? [];
  const cardsOf = view ?? all;
  const totals = useMemo(() => {
    const rows = cardsOf?.by_city ?? [];
    const sum = (k: 'customers' | 'agreed' | 'reachable' | 'premium' | 'repeat') => rows.reduce((s, r) => s + r[k], 0);
    return { customers: sum('customers'), agreed: sum('agreed'), reachable: sum('reachable'), premium: sum('premium'), repeat: sum('repeat'), sharing: (cardsOf?.by_restaurant ?? []).filter(r => r.shared).length, restaurants: (cardsOf?.by_restaurant ?? []).length };
  }, [cardsOf]);

  const categories = useMemo(() => Array.from(new Set(audience.map(r => r.fav_category).filter(Boolean) as string[])).sort(), [audience]);

  const shown = useMemo(() => {
    const f = q.trim().toLowerCase();
    return audience.filter(r =>
      (!city || r.city.toLowerCase() === city.toLowerCase())
      && (!tenant || r.tenant_id === tenant)
      && (!premiumOnly || isPremium(r.grade))
      && (!category || r.fav_category === category)
      && (!since || (!!r.last_order_at && r.last_order_at.slice(0, 10) >= since))
      && (!f || [r.name, r.phone, r.address, r.restaurant, r.city, r.fav_category].some(v => (v || '').toLowerCase().includes(f))));
  }, [audience, city, tenant, q, premiumOnly, category, since]);

  // ---- the map ----
  const pinOf = useMemo(() => {
    const m = new Map<string, { lat: number; lng: number }>();
    for (const p of view?.pins ?? []) if (!m.has(p.tenant_id)) m.set(p.tenant_id, { lat: p.lat, lng: p.lng });
    return m;
  }, [view]);

  const markers: MapMarker[] = useMemo(() => {
    const out: MapMarker[] = (view?.pins ?? []).map((p, i) => {
      const r = restaurants.find(x => x.tenant_id === p.tenant_id);
      return {
        id: `r:${p.tenant_id}:${i}`, lat: p.lat, lng: p.lng, title: p.restaurant, color: 'red' as const,
        popupHtml: `<div style="font-family:system-ui;min-width:190px"><div style="font-weight:800;color:#dc2626">🏪 ${esc(p.restaurant)}</div>
          <div style="font-size:11px;color:#64748b">${esc(p.branch)} · ${esc(p.city)}</div>
          ${r ? `<div style="font-size:11px;margin-top:4px"><b>${r.customers}</b> customers · <b>${r.agreed}</b> can be contacted · <b>${r.orders}</b> orders · ${rs(r.spent)}</div>` : ''}</div>`,
      };
    });
    for (const r of shown) {
      if (!hasLocation(r)) continue;
      const wa = whatsappDigits(r.phone);
      out.push({
        id: personId(r), lat: r.lat, lng: r.lng, title: r.name || r.phone, color: GRADE_PIN[r.grade || 'regular'] || 'blue',
        popupHtml: `<div style="font-family:system-ui;min-width:220px"><div style="font-weight:700;font-size:14px">${esc(r.name || 'Customer')}${isPremium(r.grade) ? ' ⭐' : ''}</div>
          <div style="font-size:11px;color:#64748b">${esc(r.phone)} · ${esc(r.restaurant)}, ${esc(r.city)}</div>
          <div style="font-size:11px;margin:3px 0">${esc(r.address || '')}</div>
          <div style="font-size:11px"><b>${r.orders ?? 0}</b> orders · <b>${rs(r.spent ?? 0)}</b> · ${esc(r.grade || 'regular')}${r.fav_category ? ` · likes <b>${esc(r.fav_category)}</b>` : ''}</div>
          <div style="font-size:11px;margin-top:4px">${wa ? `<a href="https://wa.me/${wa}" target="_blank" rel="noreferrer">WhatsApp</a> · ` : ''}<a href="${mapsLink(r.lat, r.lng)}" target="_blank" rel="noreferrer">Open in Google Maps</a></div></div>`,
      });
    }
    return out;
  }, [view, shown, restaurants]);

  const circles: MapCircle[] = useMemo(() => (view?.cells ?? []).filter(c => !category).map((c, i) => ({
    id: `c${i}`, lat: c.lat, lng: c.lng, radiusM: Math.min(900, 250 + 60 * Math.sqrt(c.customers)),
    color: '#7c3aed', fillColor: '#7c3aed', fillOpacity: Math.min(0.5, 0.12 + c.customers / 200), weight: 1,
    popupHtml: `<div style="font-family:system-ui"><b>${c.customers} customers</b> in this area<br/><span style="font-size:11px;color:#64748b">${c.orders} orders · ${rs(c.spent)} · ${esc(c.city)}</span></div>`,
  })), [view, category]);

  const lines: MapPolyline[] = useMemo(() => {
    if (!web) return [];
    const out: MapPolyline[] = [];
    for (const c of view?.cells ?? []) {
      const from = pinOf.get(c.tenant_id); if (!from || category) continue;
      out.push({ id: `wc${out.length}`, points: [[from.lat, from.lng], [c.lat, c.lng]], color: '#7c3aed', weight: Math.min(4, 1 + c.customers / 25), opacity: 0.4 });
    }
    for (const r of shown) {
      if (!hasLocation(r)) continue;
      const from = pinOf.get(r.tenant_id); if (!from) continue;
      out.push({ id: `wp${out.length}`, points: [[from.lat, from.lng], [r.lat, r.lng]], color: isPremium(r.grade) ? '#d97706' : '#2563eb', weight: isPremium(r.grade) ? 2 : 1, opacity: 0.45 });
    }
    return out.slice(0, 1500);
  }, [web, view, shown, pinOf, category]);

  const locate = (r: AudienceRow) => {
    if (!hasLocation(r)) { toast.info(`${r.name || r.phone} has no location saved yet — it is saved when a delivery order is placed with one.`); return; }
    setFocus({ id: personId(r), nonce: Date.now() });
    document.querySelector('[data-audience-map]')?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  };

  const openOrders = async (r: AudienceRow) => {
    setOrdersOf(r); setOrderData(null); setOrderError(''); setOrderBusy(true);
    try { setOrderData(await fetchCustomerOrders(r.tenant_id, r.phone)); }
    catch (e: any) { setOrderError(e?.message || 'Could not load the orders'); }
    finally { setOrderBusy(false); }
  };

  const stamp = () => `${(city || 'all-cities').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${new Date().toISOString().slice(0, 10)}`;
  const exportAs = async (kind: 'csv' | 'xlsx' | 'pdf') => {
    if (!shown.length) { toast.error('Nothing to export'); return; }
    try {
      const blob = kind === 'csv' ? new Blob([audienceCsv(shown)], { type: 'text/csv;charset=utf-8' })
        : kind === 'xlsx' ? await audienceXlsxBlob(shown) : await audiencePdfBlob(shown, city ? `Marketing audience — ${city}` : 'Marketing audience');
      download(`marketing-audience-${stamp()}.${kind}`, blob);
      await logAudienceExport(shown.length, { tenantId: tenant || null, city: city || null });
      toast.success(`${shown.length} contact${shown.length === 1 ? '' : 's'} exported as ${kind.toUpperCase()} — recorded in the access log`);
    } catch (e: any) { toast.error(e?.message || 'Export failed'); }
  };

  if (loading) {
    return <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground" data-audience-loading><Loader2 className="h-4 w-4 animate-spin" /> Loading the customers…</div>;
  }
  if (notInstalled) {
    return (
      <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-5 text-sm" data-audience-not-installed>
        <div className="font-bold">The database part is not installed yet</div>
        <p className="mt-1 text-muted-foreground">
          Run these three files once, in this order (Supabase → SQL editor), then press Refresh:
        </p>
        <ol className="mt-1 list-decimal pl-5 text-muted-foreground">
          <li><code className="rounded bg-muted px-1">supabase/migrations/20261222100000_v1_155_0_marketing_audience.sql</code></li>
          <li><code className="rounded bg-muted px-1">supabase/migrations/20261222110000_v1_156_0_customer_insights.sql</code></li>
          <li><code className="rounded bg-muted px-1">supabase/migrations/20261226100000_v1_158_0_customer_list_notice.sql</code></li>
        </ol>
        <p className="mt-1 text-muted-foreground">Nothing else changes and no customer data is touched.</p>
        <Button size="sm" variant="outline" className="mt-3" onClick={() => void load()}><RefreshCw className="mr-1 h-3.5 w-3.5" /> Refresh</Button>
      </div>
    );
  }
  if (error) {
    return (
      <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-5 text-sm" data-audience-error>
        <div className="font-bold">Could not load the customers</div>
        <p className="mt-1 text-muted-foreground">{error}</p>
        <Button size="sm" variant="outline" className="mt-3" onClick={() => void load()}><RefreshCw className="mr-1 h-3.5 w-3.5" /> Try again</Button>
      </div>
    );
  }

  const freq = frequencyBuckets(view?.frequency ?? []);
  const maxFreq = Math.max(1, ...freq.map(f => f.customers));
  const cats = view?.categories ?? [];
  const maxCat = Math.max(1, ...cats.map(c => c.qty));

  return (
    <div className="space-y-4" data-audience-root>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-extrabold"><MapPin className="h-5 w-5 text-violet-600" /> Customers</h2>
          <p className="mt-0.5 max-w-3xl text-xs text-muted-foreground">
            Every restaurant's customers, city-wise. Counts, the map areas and the charts cover <b>all</b> customers without naming anyone. Names, numbers,
            addresses and locations are shown only for people who <b>agreed to receive offers</b> at restaurants that <b>allowed Digital Target</b> to use them
            (Settings → Offers &amp; marketing).
          </p>
        </div>
        <Button size="sm" variant="outline" onClick={() => void load()}><RefreshCw className="mr-1 h-3.5 w-3.5" /> Refresh</Button>
      </div>

      {mapMissing && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs" data-audience-map-missing>
          The map, categories and order counts need one more database file: <code className="rounded bg-muted px-1">20261222110000_v1_156_0_customer_insights.sql</code>. Counts below are what the first file gives.
        </div>
      )}

      <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6" data-audience-cards>
        {[
          ['Customers', totals.customers, `${totals.restaurants} restaurant${totals.restaurants === 1 ? '' : 's'}`],
          ['Repeat customers', totals.repeat, '2 or more orders'],
          ['Premium', totals.premium, 'spent Rs 20,000 or more'],
          ['Can be contacted', totals.agreed, 'ordered since the notice, or agreed'],
          ['Reachable now', totals.reachable, 'can be contacted + restaurant allows it'],
          ['Restaurants sharing', totals.sharing, `of ${totals.restaurants}`],
        ].map(([label, value, sub]) => (
          <div key={String(label)} className="rounded-xl border bg-card p-3">
            <div className="text-[10px] font-bold uppercase text-muted-foreground">{label}</div>
            <div className="text-2xl font-extrabold tabular-nums" data-audience-card={String(label)}>{value}</div>
            <div className="text-[10px] text-muted-foreground">{sub}</div>
          </div>
        ))}
      </div>

      <div className="grid gap-4 xl:grid-cols-[1fr_380px]">
        <section className="rounded-xl border bg-card p-2" data-audience-map>
          <div className="flex flex-wrap items-center gap-2 px-1 pb-2">
            <div className="mr-auto text-sm font-bold">Customer map{city && ` · ${city}`}{tenant && restaurants.find(r => r.tenant_id === tenant) ? ` · ${restaurants.find(r => r.tenant_id === tenant)!.restaurant}` : ''}</div>
            <Button size="sm" variant={web ? 'default' : 'outline'} className="h-8 gap-1" aria-pressed={web} data-audience-web-toggle onClick={() => setWeb(v => !v)}>
              <Share2 className="h-3.5 w-3.5" /> Customer web
            </Button>
            {(city || tenant) && <Button size="sm" variant="ghost" className="h-8" onClick={() => { setCity(''); setTenant(''); }}>Clear filters</Button>}
          </div>
          <LeafletMap markers={markers} circles={circles} polylines={lines} focus={focus} height={520} zoom={5} />
          <p className="px-1 pt-2 text-[10px] text-muted-foreground" data-audience-map-note>
            🏪 restaurants · purple circles = areas with 3 or more customers (counts only) · pins = people on the list (gold / orange = premium) · lines connect each restaurant to its customers.
            {(view?.cells.length ?? 0) === 0 && markers.length === 0 && ' Nothing to draw yet: customers appear here once their orders carry a delivery location.'}
          </p>
        </section>

        <div className="space-y-4">
          <section className="rounded-xl border bg-card" data-audience-cities>
            <div className="border-b px-3 py-2 text-sm font-bold">By city</div>
            {cities.length === 0 ? <div className="p-4 text-xs text-muted-foreground">No customers yet.</div> : (
              <div className="max-h-[220px] overflow-auto">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-card text-left text-[10px] uppercase text-muted-foreground">
                    <tr><th className="px-3 py-1.5">City</th><th className="px-2 text-right">Customers</th><th className="px-2 text-right">Repeat</th><th className="px-2 text-right">Premium</th><th className="px-3 text-right">Agreed</th></tr>
                  </thead>
                  <tbody>
                    {cities.map(c => (
                      <tr key={c.city} data-audience-city={c.city}
                        className={`cursor-pointer border-t hover:bg-muted/40 ${city.toLowerCase() === c.city.toLowerCase() ? 'bg-violet-500/10 font-bold' : ''}`}
                        onClick={() => setCity(city.toLowerCase() === c.city.toLowerCase() ? '' : c.city)}>
                        <td className="px-3 py-1.5">{c.city} <span className="text-muted-foreground">({c.restaurants})</span></td>
                        <td className="px-2 text-right tabular-nums">{c.customers}</td>
                        <td className="px-2 text-right tabular-nums">{c.repeat}</td>
                        <td className="px-2 text-right tabular-nums">{c.premium}</td>
                        <td className="px-3 text-right tabular-nums">{c.agreed}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="rounded-xl border bg-card" data-audience-restaurants>
            <div className="border-b px-3 py-2 text-sm font-bold">By restaurant <span className="font-normal text-muted-foreground">· click one for its map</span></div>
            {restaurants.length === 0 ? <div className="p-4 text-xs text-muted-foreground">No restaurants yet.</div> : (
              <div className="max-h-[220px] overflow-auto">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-card text-left text-[10px] uppercase text-muted-foreground">
                    <tr><th className="px-3 py-1.5">Restaurant</th><th className="px-2 text-right">Customers</th><th className="px-2 text-right">Orders</th><th className="px-3">Sharing</th></tr>
                  </thead>
                  <tbody>
                    {restaurants.map(r => (
                      <tr key={r.tenant_id} data-audience-restaurant={r.tenant_id}
                        className={`cursor-pointer border-t hover:bg-muted/40 ${tenant === r.tenant_id ? 'bg-violet-500/10 font-bold' : ''}`}
                        onClick={() => setTenant(tenant === r.tenant_id ? '' : r.tenant_id)}>
                        <td className="px-3 py-1.5">{r.restaurant || '(no name)'} <span className="text-muted-foreground">· {r.city}</span></td>
                        <td className="px-2 text-right tabular-nums">{r.customers}</td>
                        <td className="px-2 text-right tabular-nums">{r.orders}</td>
                        <td className="px-3">{r.shared
                          ? <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">Yes</span>
                          : <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">Not yet</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      </div>

      {!mapMissing && (
        <div className="grid gap-4 md:grid-cols-2">
          <section className="rounded-xl border bg-card p-3" data-audience-frequency>
            <div className="mb-2 text-sm font-bold">How often customers order</div>
            <div className="space-y-1.5">
              {freq.map(f => (
                <div key={f.bucket} className="flex items-center gap-2 text-xs" data-audience-bucket={f.bucket}>
                  <div className="w-14 shrink-0 text-muted-foreground">{f.bucket === '0' ? 'No order' : f.bucket === '1' ? '1 order' : `${f.bucket} orders`}</div>
                  <div className="h-3 flex-1 rounded bg-muted"><div className="h-3 rounded bg-violet-500" style={{ width: `${(f.customers / maxFreq) * 100}%` }} /></div>
                  <div className="w-12 text-right tabular-nums">{f.customers}</div>
                </div>
              ))}
            </div>
          </section>
          <section className="rounded-xl border bg-card p-3" data-audience-categories>
            <div className="mb-2 text-sm font-bold">What they order <span className="font-normal text-muted-foreground">· by category{city ? ` in ${city}` : ''}</span></div>
            {cats.length === 0 ? <div className="text-xs text-muted-foreground">No orders with categories yet.</div> : (
              <div className="space-y-1.5">
                {cats.slice(0, 10).map(c => (
                  <div key={c.category} className="flex items-center gap-2 text-xs" data-audience-category={c.category}>
                    <div className="w-24 shrink-0 truncate" title={c.category}>{c.category}</div>
                    <div className="h-3 flex-1 rounded bg-muted"><div className="h-3 rounded bg-emerald-500" style={{ width: `${(c.qty / maxCat) * 100}%` }} /></div>
                    <div className="w-16 text-right tabular-nums">{Math.round(c.qty)}</div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      <section className="rounded-xl border bg-card" data-audience-list>
        <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
          <div className="mr-auto text-sm font-bold">
            Customers <span className="font-normal text-muted-foreground" data-audience-count>· {shown.length} contact{shown.length === 1 ? '' : 's'}{city && ` in ${city}`}</span>
          </div>
          <label className="flex cursor-pointer items-center gap-1 text-xs"><input type="checkbox" checked={premiumOnly} onChange={e => setPremiumOnly(e.target.checked)} data-audience-premium /> <Star className="h-3 w-3 text-amber-500" /> Premium only</label>
          <select value={category} onChange={e => setCategory(e.target.value)} className="h-8 rounded-md border bg-background px-2 text-xs" aria-label="Favourite category" data-audience-category-filter>
            <option value="">All categories</option>
            {categories.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
          <label className="flex items-center gap-1 text-xs text-muted-foreground">Ordered since
            <input type="date" value={since} onChange={e => setSince(e.target.value)} className="h-8 rounded-md border bg-background px-1.5 text-xs text-foreground" data-audience-since />
          </label>
          <div className="relative w-44">
            <Search className="absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input value={q} onChange={e => setQ(e.target.value)} placeholder="Search name, phone, address…" className="h-8 pl-7 text-xs" data-audience-search />
          </div>
          <Button size="sm" className="bg-emerald-600 text-white hover:bg-emerald-700" onClick={() => void exportAs('xlsx')} data-audience-export-xlsx><FileSpreadsheet className="mr-1 h-3.5 w-3.5" /> Excel</Button>
          <Button size="sm" variant="outline" onClick={() => void exportAs('csv')} data-audience-export><Download className="mr-1 h-3.5 w-3.5" /> CSV</Button>
          <Button size="sm" variant="outline" onClick={() => void exportAs('pdf')} data-audience-export-pdf title="The PDF shows Latin text; use Excel or CSV for Urdu names"><FileText className="mr-1 h-3.5 w-3.5" /> PDF</Button>
        </div>
        {shown.length === 0 ? (
          <div className="p-6 text-center text-xs text-muted-foreground" data-audience-empty>
            {audience.length === 0
              ? 'Nobody yet. A customer appears here when they order after the notice went live (or tick "agreed" at the till) and their restaurant has not switched sharing off.'
              : 'Nothing matches the filters.'}
          </div>
        ) : (
          <div className="max-h-[520px] overflow-auto">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-card text-left text-[10px] uppercase text-muted-foreground">
                <tr><th className="px-3 py-1.5">City</th><th className="px-2">Restaurant</th><th className="px-2">Name</th><th className="px-2">Phone</th><th className="px-2">Address</th><th className="px-2 text-right">Orders</th><th className="px-2">Grade</th><th className="px-2">Likes</th><th className="px-3" /></tr>
              </thead>
              <tbody>
                {shown.map((r, i) => (
                  <tr key={`${r.tenant_id}:${r.phone}:${i}`} className="border-t" data-audience-row>
                    <td className="px-3 py-1.5">{r.city}</td>
                    <td className="px-2">{r.restaurant}</td>
                    <td className="px-2 font-medium">{r.name || '—'}</td>
                    <td className="px-2 tabular-nums">{r.phone}</td>
                    <td className="max-w-[220px] truncate px-2" title={r.address || ''}>{r.address || '—'}</td>
                    <td className="px-2 text-right tabular-nums">{r.orders ?? '—'}{r.spent != null && <div className="text-[10px] text-muted-foreground">{rs(r.spent)}</div>}</td>
                    <td className="px-2">{r.grade ? <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${GRADE_BADGE[r.grade] || GRADE_BADGE.regular}`}>{r.grade}</span> : '—'}</td>
                    <td className="px-2">{r.fav_category || '—'}</td>
                    <td className="whitespace-nowrap px-3 text-right">
                      <button type="button" onClick={() => void openOrders(r)} data-audience-orders aria-label={`What ${r.name || r.phone} ordered`} title="What and when they ordered"
                        className="mr-1 inline-flex items-center rounded bg-sky-600 px-1.5 py-1 text-white hover:bg-sky-700"><ShoppingBag className="h-3 w-3" /></button>
                      <button type="button" onClick={() => locate(r)} data-audience-locate aria-label={`Show ${r.name || r.phone} on the map`}
                        className={`mr-1 inline-flex items-center rounded px-1.5 py-1 ${hasLocation(r) ? 'bg-violet-600 text-white hover:bg-violet-700' : 'bg-muted text-muted-foreground'}`}><LocateFixed className="h-3 w-3" /></button>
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

      {ordersOf && (
        <section className="rounded-xl border bg-card" data-audience-orders-panel>
          <div className="flex items-center gap-2 border-b px-3 py-2">
            <ShoppingBag className="h-4 w-4 text-sky-600" />
            <div className="mr-auto text-sm font-bold">{ordersOf.name || ordersOf.phone} <span className="font-normal text-muted-foreground">· {ordersOf.phone} · {ordersOf.restaurant}</span></div>
            <button type="button" onClick={() => { setOrdersOf(null); setOrderData(null); }} aria-label="Close" data-audience-orders-close className="rounded p-1 hover:bg-muted"><X className="h-4 w-4" /></button>
          </div>
          {ordersOf.address && <div className="border-b px-3 py-1.5 text-xs text-muted-foreground">{ordersOf.address}</div>}
          {orderBusy ? (
            <div className="flex items-center gap-2 p-4 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading their orders…</div>
          ) : orderError ? (
            <div className="p-4 text-xs text-red-600" data-audience-orders-error>{orderError}</div>
          ) : !orderData || orderData.orders.length === 0 ? (
            <div className="p-4 text-xs text-muted-foreground" data-audience-orders-empty>No orders found for this number.</div>
          ) : (
            <div className="max-h-[360px] overflow-auto">
              {orderData.orders.map((o, i) => (
                <div key={`${o.at}:${i}`} className="border-t px-3 py-2 text-xs first:border-t-0" data-audience-order>
                  <div className="flex flex-wrap items-center gap-x-3">
                    <b>{o.at ? `${new Date(o.at).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })} ${new Date(o.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', ...timeCycle() })}` : '—'}</b>
                    {o.type && <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] uppercase">{o.type}</span>}
                    {o.status && <span className="text-muted-foreground">{o.status}</span>}
                    {o.total != null && <span className="ml-auto tabular-nums font-semibold">{rs(o.total)}</span>}
                  </div>
                  <div className="mt-0.5 text-muted-foreground">
                    {o.items.length ? o.items.map(it => `${it.qty} × ${it.name || 'item'}${it.category ? ` (${it.category})` : ''}`).join(' · ') : 'No item lines saved'}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      <p className="flex items-start gap-1.5 text-[11px] text-muted-foreground" data-audience-note>
        <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
        Every time the list is opened or exported, or one person's orders are looked at, it is recorded (who, when, how many). The data stays with Digital Target:
        it is not sold or given to any restaurant or third party. A restaurant can switch sharing off at any time and its people leave this list at once; a customer who asks to be
        erased is erased and is gone from here the same way. Offers go out from Digital Target's own messaging system, which carries its own "stop" line.
      </p>
    </div>
  );
}
