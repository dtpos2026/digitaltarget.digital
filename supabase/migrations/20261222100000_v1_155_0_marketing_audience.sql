-- v1.155.0 — a consent-based marketing audience for the Super Admin.
--
-- REQUESTED: the Super Admin should see the restaurants' customers city-wise, with name, number and address, to use for
-- Digital Target's marketing. The software's own privacy policy tells every customer their details are kept apart per
-- restaurant and never sold, so this is built as an OPT-IN, enforced HERE (not on the screen):
--
--   1. the CUSTOMER agreed to receive offers — a record in module_documents, kind 'dt-marketing-consent', doc_id = the last
--      ten digits of the number (written by the till, lib/marketingConsent);
--   2. the RESTAURANT allowed it — tenant_settings.settings.marketingShareWithDT = true (Settings → Offers & marketing);
--   3. the restaurant is active, and the customer is not deleted or blocked.
--
-- sa_customer_city_counts()  counts only — restaurants, customers and how many agreed, per city. No name, no number.
-- sa_marketing_audience()    the people who satisfy 1-3, city-wise. Every call is recorded in admin_audience_log.
-- sa_audience_log_export()   records that a list was exported (the file itself is built in the browser).
--
-- Additive only: one new table, three functions, one internal helper. No existing row, column or policy is touched.
-- Rollback: docs/rollback/2026-12-22-v1_155_0-marketing-audience-before.sql

create table if not exists public.admin_audience_log (
  id            uuid primary key default gen_random_uuid(),
  at            timestamptz not null default now(),
  admin_user    uuid default auth.uid(),
  action        text not null check (action in ('view', 'export')),
  tenant_id     uuid,
  city          text,
  rows_returned integer not null default 0
);
alter table public.admin_audience_log enable row level security;
drop policy if exists admin_audience_log_read on public.admin_audience_log;
create policy admin_audience_log_read on public.admin_audience_log for select to authenticated using (public.is_super_admin());
revoke all on public.admin_audience_log from public, anon;
grant select on public.admin_audience_log to authenticated;
grant all on public.admin_audience_log to service_role;

-- Re-runnable: v1.156.0 (20261222110000) replaces these two with a richer return type, and Postgres will not CREATE OR REPLACE a
-- function over one whose return type has since changed — so a second run starts from a clean slate.
drop function if exists public.sa_marketing_audience(uuid, text, integer);
drop function if exists public._sa_audience_rows(uuid, text, integer);

-- The people who may be contacted: both yeses, active restaurant, not deleted, not blocked. Internal — no one can call it.
create or replace function public._sa_audience_rows(p_tenant uuid, p_city text, p_limit integer)
 returns table(tenant_id uuid, restaurant text, city text, name text, phone text, address text, agreed_at timestamptz)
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
    select s.tenant_id
    from public.tenant_settings s
    where s.branch_id = '00000000-0000-0000-0000-000000000000'::uuid
      and (s.settings ->> 'marketingShareWithDT') = 'true'
  ), consent as (
    select d.tenant_id, d.doc_id as k, d.data
    from public.module_documents d
    where d.kind = 'dt-marketing-consent' and d.deleted_at is null
  ), people as (
    select c.tenant_id,
           t.name::text as restaurant,
           coalesce(nullif(btrim(c.city), ''), m.city, 'Unknown')::text as city,
           nullif(btrim(c.name), '')::text as name,
           c.phone::text as phone,
           nullif(btrim(c.address), '')::text as address,
           case when (k.data ->> 'at') ~ '^\d{4}-\d{2}-\d{2}' then (k.data ->> 'at')::timestamptz end as agreed_at
    from public.customers c
    join public.tenants t on t.id = c.tenant_id and t.is_active is not false
    join allowed a on a.tenant_id = c.tenant_id
    join consent k on k.tenant_id = c.tenant_id
                  and k.k = right(regexp_replace(coalesce(c.phone, ''), '\D', '', 'g'), 10)
    left join main_city m on m.tenant_id = c.tenant_id
    where c.deleted_at is null
      and coalesce(c.is_blocked, false) = false
      and c.phone is not null
  )
  select p.tenant_id, p.restaurant, p.city, p.name, p.phone, p.address, p.agreed_at
  from people p
  where (p_tenant is null or p.tenant_id = p_tenant)
    and (p_city is null or lower(p.city) = lower(p_city))
  order by p.city, p.restaurant, p.name nulls last
  limit least(greatest(coalesce(p_limit, 5000), 1), 20000)
$function$;
revoke all on function public._sa_audience_rows(uuid, text, integer) from public, anon, authenticated;

create or replace function public.sa_marketing_audience(p_tenant uuid default null, p_city text default null, p_limit integer default 5000)
 returns table(tenant_id uuid, restaurant text, city text, name text, phone text, address text, agreed_at timestamptz)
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

create or replace function public.sa_audience_log_export(p_tenant uuid default null, p_city text default null, p_rows integer default 0)
 returns void
 language plpgsql
 security definer
 set search_path to 'pg_catalog', 'public'
as $function$
begin
  if not public.is_super_admin() then
    raise exception 'super admin only' using errcode = '42501';
  end if;
  insert into public.admin_audience_log (action, tenant_id, city, rows_returned)
  values ('export', p_tenant, p_city, greatest(coalesce(p_rows, 0), 0));
end $function$;

-- Counts only: no name, no number, no address. Every restaurant, shared or not, so the Super Admin can see where the market is
-- and which restaurants have not joined yet.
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
    select s.tenant_id, ((s.settings ->> 'marketingShareWithDT') = 'true') as on_
    from public.tenant_settings s
    where s.branch_id = '00000000-0000-0000-0000-000000000000'::uuid
  ), consent as (
    select d.tenant_id, d.doc_id as k
    from public.module_documents d
    where d.kind = 'dt-marketing-consent' and d.deleted_at is null
  ), per_customer as (
    select c.tenant_id,
           t.name::text as restaurant,
           coalesce(nullif(btrim(c.city), ''), m.city, 'Unknown')::text as city,
           (k.k is not null) as agreed
    from public.customers c
    join public.tenants t on t.id = c.tenant_id
    left join main_city m on m.tenant_id = c.tenant_id
    left join consent k on k.tenant_id = c.tenant_id
                       and k.k = right(regexp_replace(coalesce(c.phone, ''), '\D', '', 'g'), 10)
    where c.deleted_at is null
  )
  select p.tenant_id, p.restaurant, p.city, count(*)::int, (count(*) filter (where p.agreed))::int, coalesce(sh.on_, false)
  from per_customer p
  left join shared sh on sh.tenant_id = p.tenant_id
  group by p.tenant_id, p.restaurant, p.city, sh.on_
  order by count(*) desc, p.restaurant, p.city;
end $function$;

revoke all on function public.sa_marketing_audience(uuid, text, integer) from public, anon;
revoke all on function public.sa_audience_log_export(uuid, text, integer) from public, anon;
revoke all on function public.sa_customer_city_counts() from public, anon;
grant execute on function public.sa_marketing_audience(uuid, text, integer) to authenticated, service_role;
grant execute on function public.sa_audience_log_export(uuid, text, integer) to authenticated, service_role;
grant execute on function public.sa_customer_city_counts() to authenticated, service_role;
