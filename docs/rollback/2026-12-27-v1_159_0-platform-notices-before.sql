-- ROLLBACK for v1.159.0: removes the notice board table (and the notices in it). Nothing else is touched.
drop table if exists public.platform_notices;
