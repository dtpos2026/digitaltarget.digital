-- v1.158.0 — Digital Target's own customer list: every customer who orders, with what they ordered.
--
-- Decided by the platform owner: customer data stays with Digital Target only — never sold, never handed to a restaurant, a
-- competitor or a third party — and the offers are sent from DT's own messaging system, which carries its own "stop" line on every
-- message and keeps its own do-not-contact list. So the rule changes from "the customer ticked agree" to:
--   * a person is on the list when they ordered on or after platform_marketing_terms.notice_from (the day the notice went live), or
--     ticked agree at the till;
--   * their restaurant has not switched sharing OFF (it is on unless the restaurant says no);
--   * blocked, deleted and too-short numbers stay out.
-- The date is seeded as 2000-01-01, so EVERY existing customer is on the list from the first run (owner's decision: Digital Target's own list).
-- To start from a later day instead:   update public.platform_marketing_terms set notice_from = '2026-12-26';
-- Unchanged: super-admin only, every view / export / order lookup is logged, anon can run nothing.
--
-- Run AFTER 20261222100000 and 20261222110000 (the combined paste file does it in order). Re-runnable.
-- Rollback: docs/rollback/2026-12-26-v1_158_0-customer-list-notice-before.sql

create table if not exists public.platform_marketing_terms (
  id          boolean primary key default true check (id),
  notice_from timestamptz not null default '2000-01-01'
);
insert into public.platform_marketing_terms (id) values (true) on conflict (id) do nothing;
alter table public.platform_marketing_terms enable row level security;
drop policy if exists platform_marketing_terms_read on public.platform_marketing_terms;
create policy platform_marketing_terms_read on public.platform_marketing_terms for select to authenticated using (public.is_super_admin());
revoke all on public.platform_marketing_terms from public, anon;
grant select on public.platform_marketing_terms to authenticated;
grant all on public.platform_marketing_terms to service_role;

alter table public.admin_audience_log drop constraint if exists admin_audience_log_action_check;
alter table public.admin_audience_log add constraint admin_audience_log_action_check check (action in ('view', 'export', 'orders'));

drop function if exists public.sa_marketing_audience(uuid, text, integer);
drop function if exists public._sa_audience_rows(uuid, text, integer);

-- The people who may be contacted. Internal — no one can call it directly.
create or replace function public._sa_audience_rows(p_tenant uuid, p_city text, p_limit integer)
 returns table(tenant_id uuid, restaurant text, city text, name text, phone text, address text,
               lat double precision, lng double precision, location_source text,
               orders integer, spent numeric, grade text, last_order_at timestamptz,
               fav_category text, agreed_at timestamptz)
 language sql
 stable
 security definer
 set search_path to 'pg_catalog', 'public'
as $function$
  with main_city as (
    select distinct on (b.tenant_id) b.tenant_id, nullif(btrim(b.city), '') as city
    from public.branches b
    order by b.tenant_id, b.sort_order, b.created_at
  ), allowed as (
    -- v1.158.0 — a restaurant is in unless it has switched sharing OFF (the platform terms make it the default)
    select t.id as tenant_id
    from public.tenants t
    where not exists (select 1 from public.tenant_settings s
                      where s.tenant_id = t.id and s.branch_id = '00000000-0000-0000-0000-000000000000'::uuid
                        and (s.settings ->> 'marketingShareWithDT') = 'false')
  ), terms as (
    select p.notice_from from public.platform_marketing_terms p limit 1
  ), consent as (
    select d.tenant_id, d.doc_id as k, d.data
    from public.module_documents d
    where d.kind = 'dt-marketing-consent' and d.deleted_at is null
  ), base as (
    select c.tenant_id,
           t.name::text as restaurant,
           coalesce(nullif(btrim(c.city), ''), m.city, 'Unknown')::text as city,
           nullif(btrim(c.name), '')::text as name,
           c.phone::text as phone,
           right(regexp_replace(coalesce(c.phone, ''), '\D', '', 'g'), 10) as k,
           nullif(btrim(c.address), '')::text as address,
           c.lat::double precision as lat, c.lng::double precision as lng,
           coalesce(c.total_orders, 0)::int as orders,
           coalesce(c.total_spent, 0)::numeric as spent,
           c.last_order_at,
           case when (k.data ->> 'at') ~ '^\d{4}-\d{2}-\d{2}' then (k.data ->> 'at')::timestamptz end as agreed_at
    from public.customers c
    join public.tenants t on t.id = c.tenant_id and t.is_active is not false
    join allowed a on a.tenant_id = c.tenant_id
    left join consent k on k.tenant_id = c.tenant_id
                       and k.k = right(regexp_replace(coalesce(c.phone, ''), '\D', '', 'g'), 10)
    left join main_city m on m.tenant_id = c.tenant_id
    where c.deleted_at is null
      and coalesce(c.is_blocked, false) = false
      and c.phone is not null
      and length(regexp_replace(coalesce(c.phone, ''), '\D', '', 'g')) >= 10
      -- told at the till (or agreed): a person counts from the day the notice was in force and they ordered again
      and (k.k is not null or c.last_order_at >= (select t2.notice_from from terms t2))
  ), picked as (
    select * from base b
    where (p_tenant is null or b.tenant_id = p_tenant)
      and (p_city is null or lower(b.city) = lower(p_city))
    order by b.city, b.restaurant, b.name nulls last
    limit least(greatest(coalesce(p_limit, 5000), 1), 20000)
  ), ord as (
    -- ONE pass over the orders of the people picked: where the last delivery went, and what they order most
    select o.id, o.tenant_id, o.created_at,
           right(regexp_replace(coalesce(o.data -> 'customer' ->> 'phone', ''), '\D', '', 'g'), 10) as k,
           case when (o.data -> 'customer' ->> 'lat') ~ '^-?\d+(\.\d+)?$' then (o.data -> 'customer' ->> 'lat')::double precision end as lat,
           case when (o.data -> 'customer' ->> 'lng') ~ '^-?\d+(\.\d+)?$' then (o.data -> 'customer' ->> 'lng')::double precision end as lng
    from public.orders o
    where o.deleted_at is null
      and coalesce(o.status, '') not in ('void', 'cancelled')
      and o.tenant_id in (select p.tenant_id from picked p)
  ), last_loc as (
    select distinct on (od.tenant_id, od.k) od.tenant_id, od.k, od.lat, od.lng
    from ord od
    where od.lat is not null and od.lng is not null and od.k in (select p.k from picked p)
    order by od.tenant_id, od.k, od.created_at desc
  ), cats as (
    select od.tenant_id, od.k,
           coalesce(nullif(btrim(i.category_name), ''), 'Other')::text as cat,
           sum(coalesce(i.quantity, 1))::numeric as q
    from ord od
    join public.order_items i on i.order_id = od.id and i.deleted_at is null
    where od.k in (select p.k from picked p)
    group by 1, 2, 3
  ), fav as (
    select distinct on (c.tenant_id, c.k) c.tenant_id, c.k, c.cat
    from cats c
    order by c.tenant_id, c.k, c.q desc, c.cat
  )
  select p.tenant_id, p.restaurant, p.city, p.name, p.phone, p.address,
         coalesce(p.lat, ll.lat) as lat, coalesce(p.lng, ll.lng) as lng,
         case when p.lat is not null and p.lng is not null then 'profile'
              when ll.lat is not null then 'last order' else null end as location_source,
         p.orders, p.spent,
         case when p.spent >= 50000 then 'platinum' when p.spent >= 20000 then 'gold' when p.spent >= 5000 then 'silver' else 'regular' end as grade,
         p.last_order_at, f.cat as fav_category, p.agreed_at
  from picked p
  left join last_loc ll on ll.tenant_id = p.tenant_id and ll.k = p.k
  left join fav f on f.tenant_id = p.tenant_id and f.k = p.k
  order by p.city, p.restaurant, p.name nulls last
$function$;
revoke all on function public._sa_audience_rows(uuid, text, integer) from public, anon, authenticated;

create or replace function public.sa_marketing_audience(p_tenant uuid default null, p_city text default null, p_limit integer default 5000)
 returns table(tenant_id uuid, restaurant text, city text, name text, phone text, address text,
               lat double precision, lng double precision, location_source text,
               orders integer, spent numeric, grade text, last_order_at timestamptz,
               fav_category text, agreed_at timestamptz)
 language plpgsql
 security definer
 set search_path to 'pg_catalog', 'public'
as $function$
#variable_conflict use_column
declare n integer;
begin
  if not public.is_super_admin() then
    raise exception 'super admin only' using errcode = '42501';
  end if;
  select count(*)::int into n from public._sa_audience_rows(p_tenant, p_city, p_limit);
  insert into public.admin_audience_log (action, tenant_id, city, rows_returned) values ('view', p_tenant, p_city, n);
  return query select * from public._sa_audience_rows(p_tenant, p_city, p_limit);
end $function$;
revoke all on function public.sa_marketing_audience(uuid, text, integer) from public, anon;
grant execute on function public.sa_marketing_audience(uuid, text, integer) to authenticated, service_role;

-- Aggregates only: nothing in it identifies a person. Every restaurant counts, shared or not, so the Super Admin can see the
-- whole market; the density grid hides any ~1 km cell with fewer than 3 customers.
create or replace function public.sa_customer_insights(p_tenant uuid default null, p_city text default null)
 returns jsonb
 language plpgsql
 stable
 security definer
 set search_path to 'pg_catalog', 'public'
as $function$
#variable_conflict use_column
declare result jsonb;
begin
  if not public.is_super_admin() then
    raise exception 'super admin only' using errcode = '42501';
  end if;

  with main_city as (
    select distinct on (b.tenant_id) b.tenant_id, nullif(btrim(b.city), '') as city
    from public.branches b
    order by b.tenant_id, b.sort_order, b.created_at
  ), allowed as (
    -- v1.158.0 — a restaurant is in unless it has switched sharing OFF (the platform terms make it the default)
    select t.id as tenant_id
    from public.tenants t
    where not exists (select 1 from public.tenant_settings s
                      where s.tenant_id = t.id and s.branch_id = '00000000-0000-0000-0000-000000000000'::uuid
                        and (s.settings ->> 'marketingShareWithDT') = 'false')
  ), terms as (
    select p.notice_from from public.platform_marketing_terms p limit 1
  ), consent as (
    select d.tenant_id, d.doc_id as k
    from public.module_documents d
    where d.kind = 'dt-marketing-consent' and d.deleted_at is null
  ), cust as (
    select c.tenant_id, t.name::text as restaurant,
           coalesce(nullif(btrim(c.city), ''), m.city, 'Unknown')::text as city,
           right(regexp_replace(coalesce(c.phone, ''), '\D', '', 'g'), 10) as k,
           coalesce(c.total_orders, 0)::int as orders, coalesce(c.total_spent, 0)::numeric as spent,
           c.lat::double precision as lat, c.lng::double precision as lng,
           (length(regexp_replace(coalesce(c.phone, ''), '\D', '', 'g')) >= 10
            and (kc.k is not null or c.last_order_at >= (select t2.notice_from from terms t2))) as agreed,
           (a.tenant_id is not null) as shared
    from public.customers c
    join public.tenants t on t.id = c.tenant_id
    left join main_city m on m.tenant_id = c.tenant_id
    left join allowed a on a.tenant_id = c.tenant_id
    left join consent kc on kc.tenant_id = c.tenant_id
                        and kc.k = right(regexp_replace(coalesce(c.phone, ''), '\D', '', 'g'), 10)
    where c.deleted_at is null
      and (p_tenant is null or c.tenant_id = p_tenant)
  ), cust_f as (
    select * from cust x where p_city is null or lower(x.city) = lower(p_city)
  ), by_city as (
    select x.city, count(distinct x.tenant_id)::int as restaurants, count(*)::int as customers,
           (count(*) filter (where x.orders >= 2))::int as repeat,
           (count(*) filter (where x.spent >= 20000))::int as premium,
           coalesce(sum(x.orders), 0)::int as orders, coalesce(sum(x.spent), 0)::numeric as spent,
           (count(*) filter (where x.lat is not null and x.lng is not null))::int as located,
           (count(*) filter (where x.agreed))::int as agreed,
           (count(*) filter (where x.agreed and x.shared))::int as reachable
    from cust_f x group by x.city
  ), by_rest as (
    select x.tenant_id, x.restaurant, bool_or(x.shared) as shared, count(*)::int as customers,
           (count(*) filter (where x.orders >= 2))::int as repeat,
           (count(*) filter (where x.spent >= 20000))::int as premium,
           coalesce(sum(x.orders), 0)::int as orders, coalesce(sum(x.spent), 0)::numeric as spent,
           (count(*) filter (where x.agreed))::int as agreed,
           (count(*) filter (where x.agreed and x.shared))::int as reachable,
           (array_agg(x.city order by x.city))[1] as city
    from cust_f x group by x.tenant_id, x.restaurant
  ), freq as (
    select case when x.orders <= 0 then '0' when x.orders = 1 then '1' when x.orders <= 4 then '2-4'
                when x.orders <= 9 then '5-9' else '10+' end as bucket, count(*)::int as customers
    from cust_f x group by 1
  ), cust_city as (
    select distinct on (x.tenant_id, x.k) x.tenant_id, x.k, x.city from cust x where x.k <> ''
  ), ord as (
    select o.id, o.tenant_id,
           right(regexp_replace(coalesce(o.data -> 'customer' ->> 'phone', ''), '\D', '', 'g'), 10) as k
    from public.orders o
    where o.deleted_at is null and coalesce(o.status, '') not in ('void', 'cancelled')
      and (p_tenant is null or o.tenant_id = p_tenant)
  ), ord_city as (
    select od.id, coalesce(cc.city, m.city, 'Unknown') as city
    from ord od
    left join cust_city cc on cc.tenant_id = od.tenant_id and cc.k = od.k
    left join main_city m on m.tenant_id = od.tenant_id
  ), cats as (
    select coalesce(nullif(btrim(i.category_name), ''), 'Other')::text as category,
           sum(coalesce(i.quantity, 1))::numeric as qty, count(distinct oc.id)::int as orders
    from ord_city oc
    join public.order_items i on i.order_id = oc.id and i.deleted_at is null
    where p_city is null or lower(oc.city) = lower(p_city)
    group by 1
    order by 2 desc
    limit 30
  ), cells as (
    select x.tenant_id, x.city, round(x.lat::numeric, 2)::double precision as lat, round(x.lng::numeric, 2)::double precision as lng,
           count(*)::int as customers, coalesce(sum(x.orders), 0)::int as orders, coalesce(sum(x.spent), 0)::numeric as spent
    from cust_f x
    where x.lat between -90 and 90 and x.lng between -180 and 180 and not (x.lat = 0 and x.lng = 0)
    group by 1, 2, 3, 4
    having count(*) >= 3
    order by 5 desc
    limit 2000
  ), pins as (
    select b.tenant_id, t.name::text as restaurant, b.name::text as branch,
           coalesce(nullif(btrim(b.city), ''), 'Unknown')::text as city, b.lat::double precision as lat, b.lng::double precision as lng
    from public.branches b
    join public.tenants t on t.id = b.tenant_id
    where b.lat is not null and b.lng is not null and b.is_active is not false
      and (p_tenant is null or b.tenant_id = p_tenant)
      and (p_city is null or lower(coalesce(nullif(btrim(b.city), ''), 'Unknown')) = lower(p_city))
  )
  select jsonb_build_object(
    'by_city',       coalesce((select jsonb_agg(to_jsonb(x) order by x.customers desc, x.city) from by_city x), '[]'::jsonb),
    'by_restaurant', coalesce((select jsonb_agg(to_jsonb(x) order by x.customers desc, x.restaurant) from by_rest x), '[]'::jsonb),
    'frequency',     coalesce((select jsonb_agg(to_jsonb(x) order by x.bucket) from freq x), '[]'::jsonb),
    'categories',    coalesce((select jsonb_agg(to_jsonb(x) order by x.qty desc) from cats x), '[]'::jsonb),
    'cells',         coalesce((select jsonb_agg(to_jsonb(x) order by x.customers desc) from cells x), '[]'::jsonb),
    'pins',          coalesce((select jsonb_agg(to_jsonb(x)) from pins x), '[]'::jsonb)
  ) into result;
  return result;
end $function$;
revoke all on function public.sa_customer_insights(uuid, text) from public, anon;
grant execute on function public.sa_customer_insights(uuid, text) to authenticated, service_role;

-- Counts per city / restaurant (the fallback the screen uses when the insights function is missing)
create or replace function public.sa_customer_city_counts()
 returns table(tenant_id uuid, restaurant text, city text, customers integer, agreed integer, shared boolean)
 language plpgsql
 stable
 security definer
 set search_path to 'pg_catalog', 'public'
as $function$
#variable_conflict use_column
begin
  if not public.is_super_admin() then
    raise exception 'super admin only' using errcode = '42501';
  end if;
  return query
  with main_city as (
    select distinct on (b.tenant_id) b.tenant_id, nullif(btrim(b.city), '') as city
    from public.branches b
    order by b.tenant_id, b.sort_order, b.created_at
  ), shared as (
    select s.tenant_id, (coalesce(s.settings ->> 'marketingShareWithDT', '') <> 'false') as on_
    from public.tenant_settings s
    where s.branch_id = '00000000-0000-0000-0000-000000000000'::uuid
  ), consent as (
    select d.tenant_id, d.doc_id as k
    from public.module_documents d
    where d.kind = 'dt-marketing-consent' and d.deleted_at is null
  ), terms as (
    select p.notice_from from public.platform_marketing_terms p limit 1
  ), per_customer as (
    select c.tenant_id,
           t.name::text as restaurant,
           coalesce(nullif(btrim(c.city), ''), m.city, 'Unknown')::text as city,
           (length(regexp_replace(coalesce(c.phone, ''), '\D', '', 'g')) >= 10
            and (k.k is not null or c.last_order_at >= (select t2.notice_from from terms t2))) as agreed
    from public.customers c
    join public.tenants t on t.id = c.tenant_id
    left join main_city m on m.tenant_id = c.tenant_id
    left join consent k on k.tenant_id = c.tenant_id
                       and k.k = right(regexp_replace(coalesce(c.phone, ''), '\D', '', 'g'), 10)
    where c.deleted_at is null
  )
  select p.tenant_id, p.restaurant, p.city, count(*)::int, (count(*) filter (where p.agreed))::int, coalesce(sh.on_, true)
  from per_customer p
  left join shared sh on sh.tenant_id = p.tenant_id
  group by p.tenant_id, p.restaurant, p.city, sh.on_
  order by count(*) desc, p.restaurant, p.city;
end $function$;
revoke all on function public.sa_customer_city_counts() from public, anon;
grant execute on function public.sa_customer_city_counts() to authenticated, service_role;


-- What ONE person on the list ordered: when, what, how much — only for someone _sa_audience_rows would return.
create or replace function public.sa_customer_orders(p_tenant uuid, p_phone text, p_limit integer default 30)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'pg_catalog', 'public'
as $function$
#variable_conflict use_column
declare
  k text := right(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), 10);
  who record;
  result jsonb;
begin
  if not public.is_super_admin() then
    raise exception 'super admin only' using errcode = '42501';
  end if;
  if p_tenant is null or length(k) < 10 then
    return jsonb_build_object('orders', '[]'::jsonb);
  end if;
  select r.name, r.phone, r.address into who
  from public._sa_audience_rows(p_tenant, null, 20000) r
  where right(regexp_replace(coalesce(r.phone, ''), '\D', '', 'g'), 10) = k
  limit 1;
  if not found then
    raise exception 'this person is not on the contact list' using errcode = '42501';
  end if;
  select jsonb_build_object('name', who.name, 'phone', who.phone, 'address', who.address,
                            'orders', coalesce(jsonb_agg(to_jsonb(x) order by x.at desc), '[]'::jsonb))
    into result
  from (
    select o.created_at as at,
           coalesce(o.data ->> 'orderType', '') as type,
           o.status,
           case when (o.data ->> 'total') ~ '^-?\d+(\.\d+)?$' then (o.data ->> 'total')::numeric end as total,
           (select coalesce(jsonb_agg(jsonb_build_object('name', i.name, 'qty', i.quantity, 'category', i.category_name) order by i.line_no), '[]'::jsonb)
              from public.order_items i where i.order_id = o.id and i.deleted_at is null) as items
    from public.orders o
    where o.tenant_id = p_tenant and o.deleted_at is null
      and coalesce(o.status, '') not in ('void', 'cancelled')
      and right(regexp_replace(coalesce(o.data -> 'customer' ->> 'phone', ''), '\D', '', 'g'), 10) = k
    order by o.created_at desc
    limit greatest(least(coalesce(p_limit, 30), 200), 1)
  ) x;
  insert into public.admin_audience_log (action, tenant_id, rows_returned) values ('orders', p_tenant, 1);
  return result;
end $function$;
revoke all on function public.sa_customer_orders(uuid, text, integer) from public, anon;
grant execute on function public.sa_customer_orders(uuid, text, integer) to authenticated, service_role;
