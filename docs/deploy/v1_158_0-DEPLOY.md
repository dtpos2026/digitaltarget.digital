# v1.158.0 — deploy

1. Website: `npm install`, then `npm run deploy` (builds, checks the worker, then `wrangler pages deploy dist`).
2. Database (ONCE, after step 1 is live): Supabase → SQL Editor → paste the whole of
   `docs/deploy/2026-12-26-v1_158_0-apply-in-sql-editor.sql` → Run. It can be run again safely.
   The last two result tables should show 5 functions with `anon_can_run = false`, then the notice date.
   - Every existing customer is on the list from the first run (the date is seeded as 2000-01-01).
3. Open Super Admin → Customers. The ShoppingBag button on a row shows what and when that person ordered.

Undo: `docs/rollback/2026-12-26-v1_158_0-customer-list-notice-before.sql`.

Not part of this release: no messaging or unsubscribe system — Digital Target's own separate system sends offers and handles "stop".
