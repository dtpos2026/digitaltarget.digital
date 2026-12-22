# Deploying v1.156.0 (customers map + marketing audience)

Nothing here is applied for you: the Supabase connection in the build session was refused for every call, and no Cloudflare
credential exists there. Two steps, about ten minutes.

## 1. Database — one paste (needed for the Super Admin "Customers" tab)
1. Supabase → project `drpzxzpvkpqfxcjbwypo` → **SQL Editor** → New query.
2. Paste the whole of `docs/deploy/2026-12-22-v1_156_0-apply-in-sql-editor.sql` → **Run**.
3. The last result must list **4 functions, each with `anon_can_run = false`**. If it does, the database part is done.
   Nothing existing is changed (one new table, four new functions); running it twice is harmless.

## 2. Website — publish
The repository's default branch is `claude/hybrid-pos-sync-audit-o8ixc8`, which already holds v1.156.0 (tests, type-check, build and
worker smoke all passed). Publish from Lovable as before (or `npm run deploy` from a checkout). Settings → About must show **1.156.0**.

## 3. Check it (5 minutes)
| Where | Do | Expect |
|---|---|---|
| POS bill | type a complete phone number (e.g. 0300-1234567) | a small tick "Customer agreed to receive offers", **not** ticked |
| Settings → General | find **Offers & marketing** | switch is **OFF**; shows how many customers agreed |
| Settings | switch it ON, wait a second | stays ON after a reload |
| Customer Map | click a customer in the list | the map goes to their pin and opens it (no pin: a message says so) |
| Customer Map | press **Customer web** | thin lines from the branch to each customer |
| Super Admin → **Customers** | open it | cards + city / restaurant tables; the person you ticked appears only after the restaurant's switch is ON |
| Super Admin → Customers | **Excel / CSV / PDF** | a file downloads; the export is recorded in `admin_audience_log` |

If the Customers tab says "database part is not installed yet", step 1 was not run (or failed): paste it again.

## 4. Undo
Database: run `docs/rollback/2026-12-22-v1_156_0-customer-insights-before.sql`, then `docs/rollback/2026-12-22-v1_155_0-marketing-audience-before.sql`.
Website: Cloudflare → Workers & Pages → dt-pos → Deployments → the last good one → Rollback. The new tab simply shows its "not installed" message.
