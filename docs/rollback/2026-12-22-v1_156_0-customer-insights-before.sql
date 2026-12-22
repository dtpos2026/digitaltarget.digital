-- Rollback for 20261222110000_v1_156_0_customer_insights.sql (v1.156.0).
-- Removes the insights function and puts the v1.155.0 audience functions back exactly as that release defined them
-- (re-run the two function blocks of 20261222100000_v1_155_0_marketing_audience.sql after this, or leave them dropped).
drop function if exists public.sa_customer_insights(uuid, text);
drop function if exists public.sa_marketing_audience(uuid, text, integer);
drop function if exists public._sa_audience_rows(uuid, text, integer);
