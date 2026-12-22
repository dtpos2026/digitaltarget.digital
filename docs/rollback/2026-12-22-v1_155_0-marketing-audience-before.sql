-- Rollback for 20261222100000_v1_155_0_marketing_audience.sql (v1.155.0).
-- Everything that migration added is new, so the rollback only removes it. No existing table, column or policy was changed.
-- (The audit log goes with it — export it first if you want to keep the record of who looked at what.)
drop function if exists public.sa_marketing_audience(uuid, text, integer);
drop function if exists public.sa_audience_log_export(uuid, text, integer);
drop function if exists public.sa_customer_city_counts();
drop function if exists public._sa_audience_rows(uuid, text, integer);
drop table if exists public.admin_audience_log;
