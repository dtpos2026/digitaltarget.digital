-- v1.159.0 — Notice board: a line of text that scrolls along the top of every restaurant's software.
--
-- Written by the platform owner in Super Admin → Notices (a greeting, an offer, a warning, anything), shown to ALL restaurants or to ONE.
-- A restaurant can only READ the notices meant for it that are active and in their dates; only a super admin can write, change or delete.
-- Adds one table; changes nothing else. Re-runnable. Rollback: docs/rollback/2026-12-27-v1_159_0-platform-notices-before.sql

create table if not exists public.platform_notices (
  id          uuid primary key default gen_random_uuid(),
  message     text not null check (length(btrim(message)) between 1 and 400),
  bold        boolean not null default true,
  tone        text not null default 'info' check (tone in ('info', 'good', 'offer', 'warn')),
  tenant_id   uuid references public.tenants(id) on delete cascade,   -- null = every restaurant
  active      boolean not null default true,
  starts_at   timestamptz not null default now(),
  ends_at     timestamptz,
  created_at  timestamptz not null default now()
);
create index if not exists platform_notices_active_idx on public.platform_notices (active, tenant_id);

alter table public.platform_notices enable row level security;

drop policy if exists platform_notices_admin on public.platform_notices;
create policy platform_notices_admin on public.platform_notices
  for all to authenticated using (public.is_super_admin()) with check (public.is_super_admin());

drop policy if exists platform_notices_read on public.platform_notices;
create policy platform_notices_read on public.platform_notices
  for select to authenticated
  using (active
         and starts_at <= now()
         and (ends_at is null or ends_at > now())
         and (tenant_id is null or tenant_id = public.auth_tenant_id()));

revoke all on public.platform_notices from public, anon;
grant select, insert, update, delete on public.platform_notices to authenticated;
grant all on public.platform_notices to service_role;
