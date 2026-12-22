// ============================================================================
// SUPABASE STORE — the data layer behind the flag
//
// Implements the same three operations store.ts already routes every cloud
// read and write through:
//
//     cloudLoadAll()          load every collection
//     cloudSaveItem(col,id,d) write one row
//     cloudDeleteItem(col,id) remove one row
//
// Because store.ts already funnels through that seam, routing these three by
// the `supabaseBackendEnabled` flag moves the whole application's data layer
// without touching the 214 individual call sites — and without changing a
// single POS workflow.
//
// Firebase remains the default. A restaurant that has not opted in sees no
// change whatsoever.
// ============================================================================

import { sb, isSupabaseConfigured } from './supabase';
import { getSyncDeviceId } from './supabaseSync';
import { getDeviceId } from './tenant';
import { authTenantId, authBranchId } from './authProvider';
import { isPublicTenantRoute, parsePublicTenantId } from './publicTenant';
import {
  ENABLE_ORDERS_DELTA_PULL, ORDERS_DELTA_OVERLAP_MS, ORDERS_FULL_RECONCILE_MS,
  ENABLE_REALTIME_DELTA_RELOAD, REALTIME_FULL_RECONCILE_MS,
} from './featureFlags';
import { deltaWindow } from './syncMerge';

import { allocateServerOrderNumber, isOrderNumberCollision, emitOrderRenumbered } from './orderNumbers';


// ---------------------------------------------------------------------------
// Collection mapping: the app's camelCase names -> Postgres tables
// ---------------------------------------------------------------------------

/**
 * ===== v1.22.0 — collections that must NOT be pushed by the generic writer =====
 *
 * Three shapes could never survive a generic upsert, and each one raised
 * "Cloud sync issue — data is saved locally and will retry" on every attempt.
 * The queue then retried forever, so the toast came back again and again while
 * nothing ever synced:
 *
 *   waiters / riders / users -> user_profiles
 *       user_profiles has no `id` column at all — its primary key is
 *       `user_id`. Every write failed with "column id does not exist".
 *       Staff are created through pos_create_user(), which hashes the
 *       password server-side; they must never come through here.
 *
 *   marketingContacts -> customers
 *       Sales leads carry restaurantName / source / linkedTenantId, none of
 *       which exist on `customers`. They belong to admin_marketing_contacts
 *       and are handled by marketingContacts.ts.
 *
 *
 * Skipping them here is correct rather than a workaround: each already has a
 * dedicated, safer path.
 */
const NOT_GENERICALLY_SYNCABLE = new Set([
  'users', 'waiters', 'riders',
  'marketingContacts',
]);

export const TABLE_FOR: Record<string, string> = {
  categories:        'categories',
  menuItems:         'menu_items',
  orders:            'orders',
  tables:            'dining_tables',
  floors:            'floors',
  kitchens:          'kitchens',
  waiters:           'user_profiles',      // waiters are staff rows
  riders:            'user_profiles',
  users:             'user_profiles',
  inventory:         'inventory_items',
  stockLogs:         'stock_logs',
  employees:         'employees',
  attendance:        'attendance',
  leaves:            'leaves',
  payslips:          'payslips',
  advances:          'advances',
  accountCategories: 'account_categories',
  transactions:      'transactions',
  parties:           'parties',
  ledger:            'ledger_entries',
  dailyCashCloses:   'day_closes',
  receivingEntries:  'receiving_entries',
  marketingContacts: 'customers',          // marketing list lives on customers
  recipes:           'recipes',
  wastages:          'wastages',
  customers:         'customers',
  branches:          'branches',
  creditPayments:    'credit_payments',
  promoCodes:        'promo_codes',
  paymentAccounts:   'payment_accounts',
  deals:             'deals',
  shifts:            'shifts',
  refunds:           'refunds',
};

/** Tables that carry branch_id and must be stamped on write. */
const BRANCH_SCOPED = new Set([
  'orders', 'dining_tables', 'floors', 'kitchens', 'inventory_items',
  'stock_logs', 'wastages', 'receiving_entries', 'credit_payments',
  'payment_accounts', 'shifts', 'refunds', 'transactions', 'day_closes',
  'attendance', 'ledger_entries', 'credit_payments',
]);

/**
 * Tables that store the whole app record in a `data` jsonb column.
 * These modules (HR, accounts, recipes, wastage, refunds, ...) carry rich,
 * evolving shapes; a document column keeps every field safe instead of
 * dropping (or rejecting) anything the schema has not caught up with.
 */
export const DOC_TABLES = new Set([
  'stock_logs', 'employees', 'attendance', 'leaves', 'payslips', 'advances',
  'account_categories', 'transactions', 'parties', 'ledger_entries', 'day_closes',
  'receiving_entries', 'recipes', 'wastages', 'credit_payments', 'refunds',
]);

/**
 * ===== Backend document store =====
 *
 * Waiters and riders are ordinary business records the restaurant edits from
 * the POS, but they have no table of their own: pushing them at user_profiles
 * always failed (no `id` column), so they were skipped and stayed device-bound
 * — a browser reset or a second till lost every waiter and rider.
 *
 * They now persist server-side in public.module_documents, keyed by kind, the
 * same durable path the other document modules already use. Staff *logins*
 * still go through the dedicated pos_set_staff_profile path; this only stores
 * the roster record.
 */
export const DOC_STORE_COLLECTIONS = new Set(['waiters', 'riders', 'purchaseOrders', 'stockTransfers', 'branchTargets', 'productionSheets', 'prepRecipes', 'productionBatches', 'stockLots', 'cakeOrders', 'rightsRules', 'rightsRequests']);

export function isDocStoreCollection(col: string): boolean {
  return DOC_STORE_COLLECTIONS.has(col);
}

/**
 * ===== v1.26.0 — tables that carry a `deleted_at` tombstone =====
 *
 * A delete must be a FACT that replicates, not an absence that has to be
 * guessed at. Eleven of these tables used to be hard-DELETEd; a second device
 * then read the collection, saw the row simply missing, and could not tell
 * "deleted elsewhere" from "my copy has not been pushed yet". The union merge
 * assumed the second, re-added the row and pushed it back up — so a delete
 * made on one till undid itself within a minute.
 *
 * With a tombstone the server says *deleted*, and every device can apply it.
 *
 * This one set now drives all three places that used to disagree: the delete
 * verb (soft vs hard), the read filter, and the tombstone-aware merge read.
 */
export const SOFT_DELETE = new Set<string>([
  'categories', 'menu_items', ...DOC_TABLES,
  // Bills keep their row (admin history) but stop loading into the POS.
  'orders', 'order_items', 'order_payments',
  // v1.26.0 — previously hard-deleted, so their deletions never replicated.
  'dining_tables', 'floors', 'kitchens', 'inventory_items', 'inventory_categories',
  'customers', 'branches', 'deals', 'promo_codes', 'payment_accounts', 'shifts',
]);

export function tableFor(col: string): string | null {
  if (NOT_GENERICALLY_SYNCABLE.has(col)) return null;
  return TABLE_FOR[col] ?? null;
}

/** Exposed for tests: is this collection handled by a dedicated path? */
export function isGenericallySyncable(col: string): boolean {
  return !NOT_GENERICALLY_SYNCABLE.has(col) && !!TABLE_FOR[col];
}


// ---------------------------------------------------------------------------
// Field mapping
//
// The app uses camelCase; Postgres uses snake_case. Rather than rename fields
// across 346 source files — which would be a rewrite, not a migration — the
// row is translated at this boundary and nowhere else.
// ---------------------------------------------------------------------------

export function toSnake(key: string): string {
  return key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
}

export function toCamel(key: string): string {
  return key.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Foreign-key columns are typed uuid in Postgres. Legacy local records can
 * carry a human label there (e.g. kitchenId: "Kitchen"), which Postgres
 * rejects with `invalid input syntax for type uuid`. Anything that is not a
 * uuid is sent as null so the row still syncs.
 */
export function uuidOrNull(v: any): string | null {
  return typeof v === 'string' && UUID_RE.test(v.trim()) ? v.trim() : null;
}

/**
 * Primary keys in Postgres are uuid, but older local records (and several
 * modules that still mint ids with Date.now()+random) carry short ids like
 * "mt26w16flh78". Sending those rejects the whole row with
 * `invalid input syntax for type uuid`. A deterministic uuid is derived from
 * the local id instead, so the same record always maps to the same cloud row
 * on every device, and the original id stays inside the document payload.
 */
export function stableUuid(localId: string): string {
  const s = String(localId);
  // 4 independent FNV-1a passes -> 128 deterministic bits.
  const words: number[] = [];
  for (let seed = 0; seed < 4; seed++) {
    let h = 0x811c9dc5 ^ (seed * 0x9e3779b9);
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    words.push(h >>> 0);
  }
  const hex = words.map(w => w.toString(16).padStart(8, '0')).join('');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    '5' + hex.slice(13, 16),
    ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16) + hex.slice(17, 20),
    hex.slice(20, 32),
  ].join('-');
}

/** The cloud primary key for a local record id. */
export function cloudId(localId: string): string {
  return uuidOrNull(localId) ?? stableUuid(localId);
}

/**
 * v1.154.0 — a customer id that belongs to ONE restaurant.
 *
 * cloudId() hashes only the local id, and a customer's local id IS the phone number — so "0300 1234567" is the same
 * primary key at every restaurant, and only the first one to save it can. The next restaurant's upsert hits another
 * tenant's row, the row-level-security policy refuses it, and the customer never reaches the cloud (the till keeps it
 * locally and shows an upload warning). Adding the restaurant to the hash gives each its own row; the unique
 * (tenant, phone) rule still keeps one row per person per restaurant.
 */
export function restaurantScopedId(tenantId: string, localId: string): string {
  return stableUuid(`${tenantId}:${localId}`);
}

/** Customers (by "tenant:localId") that the cloud refused under the shared id and now travel under the scoped one. */
const scopedCustomerIds = new Set<string>();

/** Did the database refuse this write because the row belongs to someone else (row-level security)? */
export function isRowOwnedElsewhere(error: any): boolean {
  return error?.code === '42501' || /row-level security|violates row-level/i.test(error?.message || '');
}

/**
 * The cloud value for a FOREIGN KEY column.
 *
 * ===== v1.25.19 — this used to be uuidOrNull(), and that silently broke =====
 * ===== every relationship in an existing restaurant.                    =====
 *
 * A record's own id already goes through cloudId(), so a category with the
 * legacy id "cat-deals" lands in Postgres under a derived uuid. But its menu
 * items sent category_id through uuidOrNull(), which returns NULL for anything
 * that is not already a uuid — so all 172 menu items arrived with NO CATEGORY.
 *
 * Nothing errored. The rows saved. The links did not. Then the next cloud load
 * overwrote the local copy that still had them, and the menu "disappeared on
 * refresh" — which is precisely the symptom that was reported.
 *
 * Because cloudId() is deterministic, "cat-deals" maps to the same uuid whether
 * it arrives as a category's own id or as a menu item's category_id, so the
 * relationship survives the move without any data migration.
 *
 * Empty / missing stays null: a row with no category should have no category.
 */
export function cloudFk(v: any): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (!s) return null;
  return cloudId(s);
}


/**
 * Real Postgres columns for the tables written through the generic path.
 * Anything else the app carries stays local — the row still syncs instead of
 * being rejected wholesale by PostgREST.
 */
export const ALLOWED_COLUMNS: Record<string, Set<string>> = {
  dining_tables: new Set(['id', 'tenant_id', 'branch_id', 'floor_id', 'name', 'seats', 'shape',
    'status', 'current_order_id', 'seated_at', 'seated_guests', 'pos_x', 'pos_y', 'updated_at']),
  floors: new Set(['id', 'tenant_id', 'branch_id', 'name', 'sort_order']),
  kitchens: new Set(['id', 'tenant_id', 'branch_id', 'name', 'printer_role', 'is_active', 'updated_at']),
  customers: new Set(['id', 'tenant_id', 'name', 'phone', 'address', 'city', 'lat', 'lng',
    'loyalty_points', 'credit_balance', 'total_orders', 'total_spent', 'last_order_at',
    'is_blocked', 'created_at', 'updated_at',
    // v1.27.0 — the POS may edit these; they are ordinary CRM fields.
    'email', 'date_of_birth', 'gender',
    // NOT in this list, deliberately:
    //   pin_hash          the customer's own app PIN. It is set by
    //                     public_customer_signup() inside Postgres and no
    //                     client has any business overwriting it. It used to
    //                     be here, when the customer "PIN" was a localStorage
    //                     hash and meant nothing.
    //   pin_attempts, pin_locked_until   the brute-force lockout. A client
    //                     that could write these could clear its own lockout.
    // v1.25.19 — these were being silently dropped. `addresses` is the
    // customer's saved delivery addresses; a delivery POS losing those is
    // not a cosmetic loss.
    'addresses', 'area', 'province', 'full_address', 'grade', 'avg_order_value',
    'order_frequency_days', 'first_order_at', 'favorite_item_id', 'favorite_item_name',
    'last_rider_id', 'preferred_branch_id', 'location_label', 'location_captured_at']),
  branches: new Set(['id', 'tenant_id', 'name', 'address', 'phone', 'city', 'lat', 'lng',
    'service_radius_km', 'is_active', 'sort_order', 'created_at', 'updated_at',
    'branch_code', 'email', 'registration_number', 'tax_number', 'invoice_prefix', 'invoice_footer']),

  payment_accounts: new Set(['id', 'tenant_id', 'branch_id', 'name', 'type', 'account_number',
    'is_active', 'sort_order']),
  deals: new Set(['id', 'tenant_id', 'name', 'price', 'items', 'image_path', 'is_active', 'updated_at', 'created_at']),
  promo_codes: new Set(['id', 'tenant_id', 'code', 'discount_type', 'discount_value',
    'max_uses', 'used_count', 'valid_from', 'valid_until', 'is_active',
    // The app tracks usageCount -> usage_count while the table had used_count.
    // Different names, so redemption counts never synced and a max-uses limit
    // could not be enforced across devices. A DB trigger keeps the pair in step.
    'usage_count', 'created_at',
    // v1.113.0 — the conditions a code carries
    'min_order_amount', 'accounts_only', 'notes', 'show_on_website']),
  shifts: new Set(['id', 'tenant_id', 'branch_id', 'device_id', 'opened_by', 'opened_by_name',
    'opened_at', 'starting_cash', 'closed_by', 'closed_by_name', 'closed_at', 'ending_cash',
    'expected_cash', 'variance', 'status']),
  inventory_categories: new Set(['id', 'tenant_id', 'name', 'sort_order']),
};

/**
 * v1.26.0 — every allow-listed table gained `updated_at` / `deleted_at`.
 * Leaving them out of the allow-list meant rowToDb() dropped them, so a
 * tombstone written locally could never be pushed.
 */
for (const cols of Object.values(ALLOWED_COLUMNS)) {
  cols.add('updated_at');
  cols.add('deleted_at');
}


/**
 * Columns that exist in Postgres for a given table. Anything the app carries
 * that has no column is preserved in `extra` (jsonb) rather than dropped —
 * silently losing a field is how "the note disappeared" bugs happen.
 */
export function rowToDb(col: string, data: Record<string, any>): Record<string, any> {
  if (col === 'orders') {
    // The orders table intentionally keeps the complete POS document in
    // `data`. Its typed columns are only the sync/query index. Sending every
    // app field as a top-level column caused PostgREST to reject fields such
    // as items, subtotal and paid_at, so paid bills never reached the cloud.
    return {
      branch_id: cloudFk(data.branchId),
      device_id: registeredDeviceFk(data.deviceId),
      order_number: Number.isFinite(Number(data.orderNumber)) ? Number(data.orderNumber) : null,
      status: data.status || 'running',
      total: Number(data.grandTotal) || 0,
      // ===== v1.26.3 — the two writers used to fill different columns =====
      // This path wrote `total` and left grand_total/subtotal/discount/tax at
      // 0. public_place_order (the customer website) did the exact opposite.
      // So every reader that picked one source — the order tracker, and any
      // report querying the typed columns rather than the document — showed 0
      // for half the orders in the table, depending only on where the order
      // came from. The typed columns exist to be a queryable index OF the
      // document, so they are now written from it.
      subtotal: Number(data.subtotal) || 0,
      discount: Number(data.discount) || 0,
      tax: Number(data.tax) || 0,
      grand_total: Number(data.grandTotal) || 0,
      order_type: data.orderType || null,
      source: data.source || 'pos',
      table_label: data.tableName || data.tableLabel || null,
      // ===== v1.28.1 — the payment was never indexed =====
      // Same defect as the v1.26.3 totals above, one field family later. The
      // document has carried paymentMethod/amountPaid/paidAt since the POS
      // shipped, but none of it reached its columns, so every one of the
      // restaurant's paid bills read as payment_method NULL and amount_paid
      // 0.00 in the database. The till was right — it reads the document —
      // while anything querying the table for a cash/card breakdown or a
      // reconciliation total saw nothing at all.
      payment_method: data.paymentMethod || null,
      payment_account_id: cloudFk(data.paymentAccountId),
      payment_account_name: data.paymentAccountName || null,
      amount_paid: Number(data.amountPaid) || 0,
      cash_received: data.cashReceived == null ? null : Number(data.cashReceived) || 0,
      change_returned: data.changeReturned == null ? null : Number(data.changeReturned) || 0,
      paid_at: data.paidAt ? new Date(data.paidAt).toISOString() : null,
      data: { ...data, id: data.id },
      client_seq: Number(data._updatedAt || data.clientSeq || Date.now()),
      deleted_at: data.deletedAt ? new Date(data.deletedAt).toISOString() : null,
      // v1.27.1 — Close Day sets this instead of deleting. The row stays in
      // full; only the operational screens stop reading it.
      archived_at: data.archivedAt ? new Date(data.archivedAt).toISOString() : null,
    };
  }
  if (col === 'categories') {
    return {
      name: data.name,
      icon: data.icon || null,
      image_path: data.image || null,
      sort_order: Number(data.sortOrder) || 0,
      is_active: data.deleted !== true,
      deleted_at: data.deletedAt ? new Date(data.deletedAt).toISOString() : null,
    };
  }
  if (col === 'menuItems') {
    return {
      name: data.name,
      category_id: cloudFk(data.categoryId),
      kitchen_id: cloudFk(data.kitchenId),
      inventory_item_id: cloudFk(data.inventoryItemId),
      barcode: data.barcode || null,
      sku: data.sku || null,
      pricing_type: data.pricingType || 'fixed',
      price: Number(data.price) || 0,
      rate_per_kg: Number(data.ratePerKg) || 0,
      stock_per_unit: data.stockPerUnit == null ? null : Number(data.stockPerUnit),
      image_path: data.image || null,
      sub_category: data.subCategory || null,
      flavor_group: data.flavorGroup || null,
      flavors: Array.isArray(data.flavors) ? data.flavors : [],
      description: typeof data.description === 'string' && data.description.trim() ? data.description.trim() : null,
      add_on_groups: Array.isArray(data.addOnGroups) ? data.addOnGroups : [],
      size_variants: Array.isArray(data.sizeVariants) ? data.sizeVariants : [],
      inch_variants: Array.isArray(data.inchVariants) ? data.inchVariants : [],
      is_token_item: data.isTokenItem === true,
      sort_order: Number(data.sortOrder) || 0,
      is_active: data.isActive !== false && data.deleted !== true,
      deleted_at: data.deletedAt ? new Date(data.deletedAt).toISOString() : null,
    };
  }
  if (col === 'inventory') {
    return {
      name: data.name,
      branch_id: cloudFk(data.branchId),
      category_id: cloudFk(data.categoryId),
      sku: data.sku || null,
      base_unit: data.baseUnit || data.unit || 'unit',
      unit: data.unit || data.baseUnit || 'unit',
      quantity: Number(data.quantity) || 0,
      cost_price: Number(data.costPrice) || 0,
      avg_cost_price: data.avgCostPrice == null ? null : Number(data.avgCostPrice),
      sale_price: Number(data.salePrice) || 0,
      low_stock_threshold: Number(data.lowStockThreshold) || 0,
      conversions: data.conversions && typeof data.conversions === 'object' ? data.conversions : {},
      image_path: data.image || null,
      is_active: data.isActive !== false,
    };
  }
  if (col === 'shifts') {
    // ===== v1.26.0 — a shift used to arrive at the cloud as a shell =====
    // ALLOWED_COLUMNS.shifts lists the fifteen columns the table has, and
    // rowToDb drops everything else. The app's Shift carries staffName,
    // staffEmail, payIns, payOuts, actualEndingCash and notes — NONE of which
    // are columns. So every cash pay-in and pay-out, the counted closing cash,
    // and the name of whoever ran the till were silently discarded at this
    // boundary. On a second device the shift existed but was empty, and the
    // cash-drawer report could not be reconstructed.
    //
    // The typed columns stay (the one-open-shift unique index and the reports
    // read them); the full record now rides alongside in `data`, the same way
    // an order does.
    const typed = allowListedRow('shifts', data);
    typed.data = { ...data, id: data.id };
    return typed;
  }
  if (col === 'promoCodes') {
    // ===== v1.113.0 — a promo code's conditions never reached the cloud =====
    // The app says discountType 'pkr', usageLimit, startDate, endDate and minOrderAmount; the table says discount_type
    // 'fixed', max_uses, valid_from, valid_until — and had no column for the minimum order. The allow-list dropped every
    // name that did not match, so a code arrived without its limit, its dates and its minimum, and a flat-amount code
    // ('pkr') was refused by the table's own check. (No restaurant had a code in the cloud: the table was empty.)
    const typed = allowListedRow('promo_codes', data);
    typed.discount_type = data.discountType === 'percent' ? 'percent' : 'fixed';
    typed.max_uses = Number(data.usageLimit) > 0 ? Math.floor(Number(data.usageLimit)) : null;
    typed.valid_from = data.startDate ? new Date(data.startDate).toISOString() : null;
    typed.valid_until = data.endDate ? new Date(data.endDate).toISOString() : null;
    typed.min_order_amount = Number(data.minOrderAmount) > 0 ? Number(data.minOrderAmount) : null;
    typed.accounts_only = data.accountsOnly === true;
    typed.show_on_website = data.showOnWebsite === true;
    typed.notes = data.notes ? String(data.notes) : null;
    typed.deleted_at = data.deletedAt ? new Date(data.deletedAt).toISOString() : null;
    return typed;
  }
  const table = TABLE_FOR[col];
  if (table && DOC_TABLES.has(table)) {
    return {
      branch_id: cloudFk(data.branchId),
      data: { ...data, id: data.id },
      deleted_at: data.deletedAt ? new Date(data.deletedAt).toISOString() : null,
    };
  }
  return allowListedRow(table, data);
}


/**
 * The device id the SERVER knows, for the columns that are foreign keys to it.
 *
 * ===== v1.49.0 — every shift the restaurant ever opened was rejected =====
 *
 * There are two different device ids in this app and they are not
 * interchangeable:
 *
 *   getDeviceId()      a uuid this browser minted for itself and keeps in
 *                      localStorage. It is the HARDWARE id — what the machine
 *                      calls itself.
 *   getSyncDeviceId()  the primary key of the row register_device() created in
 *                      public.devices. It is what devices.id actually is.
 *
 * openShift() stamps the first one, and shifts.device_id is a foreign key to
 * the second, so every shift push came back
 *
 *     insert or update on table "shifts" violates foreign key constraint
 *     "shifts_device_id_fkey"
 *
 * On the live database this had a perfect record: 6 devices registered,
 * 0 shifts. Not one shift, open or close, had ever reached the cloud — the
 * whole cash-drawer trail existed only on the till that made it, while the
 * screen said "1 change could not be uploaded (shifts)".
 *
 * Returns null when this device has not registered yet. That is deliberate:
 * the constraint is ON DELETE SET NULL, so the column is optional by design,
 * and a shift without a device pointer is a complete, auditable shift. Losing
 * the entire cash record to preserve a pointer that cannot resolve is the
 * wrong way round.
 */
function registeredDeviceFk(v: any): string | null {
  const raw = v === null || v === undefined ? '' : String(v).trim();
  const syncId = getSyncDeviceIdSafe();

  // Already the server's own id: keep it.
  if (raw && syncId && raw === syncId) return raw;

  // The record was made on THIS machine — its local id is ours — so this
  // device's registered row is the right one to point at.
  if (raw && raw === localDeviceIdSafe()) return syncId;

  // Anything else is another device's local id, arriving on a record that
  // machine created. We cannot resolve someone else's hardware id to their
  // row from here, and guessing OUR row would silently reattribute their
  // shift or their sale to this till. Null says "not known", which the column
  // is designed for.
  return raw ? null : syncId;
}

/**
 * This machine's own local id, through tenant.ts's own accessor.
 *
 * Not a second copy of the key: two places disagreeing about what a device id
 * means is the bug this whole function exists to fix.
 */
function localDeviceIdSafe(): string {
  try { return getDeviceId() || ''; } catch { return ''; }
}

/**
 * The registered id, read through the sync module's own accessor.
 *
 * Deliberately NOT a second copy of the localStorage key: this bug existed
 * because two places disagreed about what "the device id" means, and a
 * duplicated key is how that happens again.
 */
function getSyncDeviceIdSafe(): string | null {
  try { return getSyncDeviceId(); } catch { return null; }
}

/**
 * v1.108.0 — columns that are NOT NULL and have a database default, per table (read from the live schema).
 *
 * FOUND in the live logs: "null value in column "loyalty_points" of relation "customers" violates not-null constraint".
 * A customer record whose points were never set (or came back as null) sent `loyalty_points: null`, which is not "use the
 * default" but "store nothing" — refused as a permanent error, so the customer never reached the cloud. For these columns
 * a null means "not known": the key is left out, so an insert takes the database default and an update keeps what the
 * cloud already holds.
 */
export const NOT_NULL_WITH_DEFAULT: Record<string, ReadonlySet<string>> = {
  branches: new Set(['is_active', 'sort_order', 'created_at', 'updated_at']),
  customers: new Set(['loyalty_points', 'credit_balance', 'is_blocked', 'total_orders', 'total_spent', 'created_at', 'updated_at', 'addresses']),
  deals: new Set(['items', 'is_active', 'updated_at', 'created_at']),
  dining_tables: new Set(['seats', 'status', 'updated_at']),
  floors: new Set(['sort_order', 'updated_at']),
  inventory_categories: new Set(['sort_order', 'updated_at']),
  kitchens: new Set(['is_active', 'updated_at']),
  payment_accounts: new Set(['is_active', 'sort_order', 'updated_at']),
  promo_codes: new Set(['used_count', 'is_active', 'usage_count', 'created_at', 'updated_at', 'accounts_only', 'show_on_website']),
  shifts: new Set(['opened_at', 'starting_cash', 'status', 'updated_at']),
};

/**
 * v1.108.0 — rows for ONE bulk upsert must all carry the same keys.
 *
 * PostgREST builds the column list from every key in the array and fills a missing key with NULL, so one customer without
 * `loyalty_points` next to one with it made the whole chunk fail the NOT NULL rule — and, worse, on rows that DO exist
 * it would overwrite a column the row never mentioned. Rows are therefore grouped by their exact key set; a group's
 * absent columns are simply not in its statement, so an update leaves them alone and an insert uses the default.
 */
export function groupRowsByKeys<T extends Record<string, unknown>>(rows: ReadonlyArray<T>): T[][] {
  const groups = new Map<string, T[]>();
  for (const r of rows) {
    const sig = Object.keys(r).sort().join('\u0001');
    const g = groups.get(sig);
    if (g) g.push(r); else groups.set(sig, [r]);
  }
  return [...groups.values()];
}

/** Map an app record onto the real columns of `table`, dropping the rest. */
function allowListedRow(table: string | undefined, data: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  const allowed = table ? ALLOWED_COLUMNS[table] : undefined;
  for (const [k, v] of Object.entries(data ?? {})) {
    if (v === undefined) continue;
    if (k.startsWith('_')) continue;            // local-only bookkeeping
    const column = toSnake(k);
    if (v === null && table && NOT_NULL_WITH_DEFAULT[table]?.has(column)) continue;   // "not known", never "store nothing"

    // Columns the table does not have (e.g. dining_tables.sessions) must never
    // be sent: PostgREST rejects the whole row with
    // "Could not find the 'x' column ... in the schema cache" and the op
    // retries forever.
    if (allowed && !allowed.has(column)) continue;
    // uuid FK columns must never receive a raw legacy id — Postgres rejects
    // the whole row with `invalid input syntax for type uuid`. Previously
    // these were nulled, which saved the row but DESTROYED the relationship.
    // cloudFk() derives the same uuid the referenced record itself will use,
    // so the link survives instead.
    if (k !== 'id' && /Id$/.test(k) && typeof v === 'string' && !UUID_RE.test(v.trim())) {
      out[column] = cloudFk(v);
      continue;
    }
    // A record's own id is the cloud primary key.
    if (k === 'id') { out[column] = cloudId(String(v)); continue; }
    // device_id is a foreign key to devices.id, which is NOT the id this
    // machine calls itself. See registeredDeviceFk().
    if (column === 'device_id') { out[column] = registeredDeviceFk(v); continue; }
    out[column] = v;
  }
  return out;
}


/** The plain column-to-camelCase mapping, with no document overlay. */
function columnsFromDb(row: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(row ?? {})) {
    if (v === null) continue;
    if (k === 'data') continue;               // handled by the document overlay
    out[toCamel(k)] = v;
  }
  // store.ts sorts and merges on _updatedAt; derive it from updated_at so the
  // existing conflict logic keeps working unchanged.
  if (row.updated_at) out._updatedAt = new Date(row.updated_at).getTime();
  if ('image_path' in row) {
    out.image = row.image_path ?? undefined;
    delete out.imagePath;
  }
  if ('deleted_at' in row) {
    out.deleted = Boolean(row.deleted_at);
    out.deletedAt = row.deleted_at ? new Date(row.deleted_at).getTime() : undefined;
  }
  return out;
}

export function rowFromDb(row: Record<string, any>, table?: string): Record<string, any> {
  if (row && row.data && typeof row.data === 'object' && !Array.isArray(row.data)) {
    const payload = { ...row.data } as Record<string, any>;
    payload.id = payload.id || row.id;
    if (row.branch_id) payload.branchId = row.branch_id;
    payload.createdAt = payload.createdAt || row.created_at || new Date().toISOString();
    payload._updatedAt = row.updated_at ? new Date(row.updated_at).getTime() : Number(payload._updatedAt || 0);
    if (row.deleted_at) { payload.deleted = true; payload.deletedAt = new Date(row.deleted_at).getTime(); }
    if (table && DOC_TABLES.has(table)) return payload;
    // ===== v1.26.0 — a table can have BOTH typed columns and a document =====
    // `shifts` keeps its typed columns (the one-open-shift unique index and the
    // reports read them) AND the full record, because the allow-list was
    // dropping the staff name, both cash-movement lists, the counted closing
    // cash and the notes — everything a shift is actually for. The columns are
    // the index; the document is the record.
    if (table && table !== 'orders') return { ...columnsFromDb(row), ...payload };
    payload.orderNumber = row.order_number ?? payload.orderNumber;
    payload.status = row.status || payload.status || 'running';
    // ===== v1.52.0 — the line that emptied every Order Taker bill =====
    //
    // REPORTED, repeatedly: "Order Taker se order aata hai, punch bhi hota
    // hai, lekin POS software mein amount 0 hota hai."
    //
    // This was it:
    //
    //     payload.grandTotal = Number(row.total ?? payload.grandTotal) || 0;
    //
    // `total` is the LEGACY column. portal_upsert_order — the Order Taker's
    // write path — stores the document and does not fill it, so it sits at 0.
    // And `0 ?? x` is 0: nullish coalescing falls through on null/undefined,
    // never on zero. So the column's 0 won, the document's 590 was discarded,
    // and the next save on that device wrote the 0 back INTO the document.
    // One pull was enough to destroy the figure permanently.
    //
    // The fingerprint is still in the data: order #1042 has grandTotal 0 and
    // netOfTax 590, and netOfTax is grandTotal minus tax. Nothing overlays
    // netOfTax, so it kept the number grandTotal lost.
    //
    // The document is the RECORD; the columns are an index of it. So the
    // document wins, and the columns are only a fallback for rows that have no
    // document — a customer-website order no till has synced back yet.
    // `??` is still correct here: a genuine zero in the document (a cancelled
    // or comped bill) must stay zero, and only null/undefined falls through.
    payload.grandTotal =
      Number(payload.grandTotal ?? row.grand_total ?? row.total) || 0;
    payload.items = Array.isArray(payload.items) ? payload.items : [];
    payload.payments = Array.isArray(payload.payments) ? payload.payments : [];
    payload.archivedAt = row.archived_at ? new Date(row.archived_at).getTime() : undefined;
    return payload;
  }
  const out = columnsFromDb(row);
  if (table === 'promo_codes') {
    // v1.113.0 — the table's names back into the app's (see rowToDb): fixed -> pkr, max_uses -> usageLimit, valid_from / valid_until -> dates
    out.discountType = row.discount_type === 'percent' ? 'percent' : 'pkr';
    out.discountValue = Number(row.discount_value) || 0;
    out.usageLimit = row.max_uses != null ? Number(row.max_uses) : undefined;
    out.usageCount = Number(row.usage_count ?? row.used_count) || 0;
    out.startDate = row.valid_from ? String(row.valid_from).slice(0, 10) : undefined;
    out.endDate = row.valid_until ? String(row.valid_until).slice(0, 10) : undefined;
    out.minOrderAmount = row.min_order_amount != null ? Number(row.min_order_amount) : undefined;
    out.accountsOnly = row.accounts_only === true;
    out.showOnWebsite = row.show_on_website === true;
    out.notes = row.notes ?? undefined;
    out.isActive = row.is_active !== false;
    return out;
  }
  // Defensive defaults for legacy/partially migrated order rows. UI modules
  // can safely render them while newer writes repair their full payload.
  if ('order_number' in row || 'total' in row) {
    out.items = Array.isArray(out.items) ? out.items : [];
    out.payments = Array.isArray(out.payments) ? out.payments : [];
    out.grandTotal = Number(out.grandTotal ?? out.total) || 0;
    out.createdAt = out.createdAt || row.created_at || new Date().toISOString();
  }
  return out;
}

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

export function supabaseReady(): boolean {
  return isSupabaseConfigured() && !!authTenantId();
}

/**
 * Tenant used for READS.
 *
 * A customer who scans a table QR is not signed in, so authTenantId() is null.
 * On the public tenant routes (#/order/:tenantId, #/track/:tenantId, ...) the
 * restaurant is in the URL, and RLS exposes only the public rows (active menu,
 * categories, deals, branches) to anon. Writes still require a real session.
 */
function readTenantId(): string | null {
  const t = authTenantId();
  if (t) return t;
  try {
    if (typeof window === 'undefined') return null;
    if (!isPublicTenantRoute()) return null;
    return parsePublicTenantId();
  } catch { return null; }
}

// ----- Document-store helpers (module_documents) ---------------------------

async function docStoreLoad(kind: string, includeDeleted = false): Promise<any[]> {
  const tenantId = readTenantId();
  if (!tenantId) return [];
  let request = sb()
    .from('module_documents')
    .select('doc_id, data, updated_at, deleted_at')
    .eq('tenant_id', tenantId)
    .eq('kind', kind);
  if (!includeDeleted) request = request.is('deleted_at', null);
  const { data, error } = await request;
  if (error) {
    console.error(`[supabase] load ${kind} (module_documents) failed`, error.message);
    throw error;
  }
  return (data ?? []).map((r: any) => ({
    ...(r.data && typeof r.data === 'object' ? r.data : {}),
    id: (r.data?.id as string) || r.doc_id,
    _updatedAt: r.updated_at ? new Date(r.updated_at).getTime() : Date.now(),
    ...(r.deleted_at ? { deleted: true, deletedAt: new Date(r.deleted_at).getTime() } : {}),
  }));
}

async function docStoreSave(kind: string, id: string, data: any): Promise<void> {
  const tenantId = authTenantId();
  if (!tenantId) throw new Error('Restaurant identity is not ready; cloud save will retry');
  const { error } = await sb().from('module_documents').upsert({
    tenant_id: tenantId,
    branch_id: authBranchId() || null,
    kind,
    doc_id: String(id),
    data: { ...(data || {}), id },
    deleted_at: null,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'tenant_id,kind,doc_id' });
  if (error) {
    console.error(`[supabase] save ${kind}/${id} failed`, error.message);
    throw error;
  }
}

async function docStoreDelete(kind: string, ids: string[]): Promise<string[]> {
  const tenantId = authTenantId();
  const unique = Array.from(new Set(ids.filter(Boolean).map(String)));
  if (!unique.length) return [];
  if (!tenantId) throw new Error('Restaurant identity is not ready; cloud delete will retry');
  const { error } = await sb().from('module_documents')
    .update({ deleted_at: new Date().toISOString() })
    .eq('tenant_id', tenantId).eq('kind', kind).in('doc_id', unique);
  if (error) {
    console.error(`[supabase] delete ${kind} failed`, error.message);
    throw error;
  }
  return unique;
}

/**
 * Load one collection.
 *
 * RLS already restricts rows to this tenant and (for branch-scoped tables)
 * this branch, so no client-side filter is needed — and could not be trusted
 * anyway. The tenant filter below is belt-and-braces, not the control.
 */
export interface LoadOptions {
  /**
   * Return tombstoned rows too, flagged `deleted: true`.
   *
   * The merge path needs them. It compares the cloud against the local cache
   * and must be able to distinguish "deleted on another device" (drop it)
   * from "not in the cloud at all" (keep it — it may be an unsynced write).
   * Filtering tombstones out of the read collapses those two into one and is
   * exactly why deletions used to resurrect themselves.
   *
   * The plain UI read path leaves this off and never sees a deleted row.
   */
  includeDeleted?: boolean;
  /**
   * v1.27.1 — load bills from days that have been closed.
   *
   * Off by default: a till must not carry a year of history in memory, which
   * is the reason Day Close used to delete them outright. The Admin sales and
   * audit reports turn it on when they need the history.
   */
  includeArchived?: boolean;
}

export async function sbLoadCollection(col: string, opts: LoadOptions = {}): Promise<any[]> {
  if (isDocStoreCollection(col)) return docStoreLoad(col, opts.includeDeleted);
  const table = tableFor(col);
  const tenantId = readTenantId();

  if (!table || !tenantId) return [];


  let request = sb().from(table).select('*').eq('tenant_id', tenantId);
  // Day Close soft-deletes bills so the admin keeps the history on the
  // server, but a closed day must never load back into the till.
  if (SOFT_DELETE.has(table) && !opts.includeDeleted) request = request.is('deleted_at', null);
  // A closed day stays on the server in full, but must not load back into the
  // till — that is the whole point of closing it.
  if (table === 'orders' && !opts.includeArchived) request = request.is('archived_at', null);
  const { data, error } = await request;
  if (error) {
    console.error(`[supabase] load ${col} (${table}) failed`, error.message);
    // Throw rather than return []: an empty array here would look like a
    // legitimately empty collection and could overwrite good local data.
    // That exact confusion caused the "employee records disappeared" incident.
    throw error;
  }
  return (data ?? []).map((r: any) => rowFromDb(r, table));
}

// ---------------------------------------------------------------------------
// v1.65.0 — the orders DELTA read
//
// `sbLoadCollection('orders')` re-downloads every live order on every call.
// Measured on a real restaurant: 352 rows, 1,765 kB, and thirteen screens ask
// for it — four of them on an 8–15 second timer. The rows that actually
// changed between two of those calls are almost always zero.
//
// This is the same query with one extra condition. Deliberately NOT the
// `pull_orders_delta` RPC, for two reasons worth writing down:
//
//   1. That RPC returns `to_jsonb(o)` with no `deleted_at` / `archived_at`
//      filter, so it would load closed days and deleted bills straight back
//      into the till — the exact behaviour Day Close exists to prevent.
//   2. It is branch-scoped (`p_branch`), so it would hide the online orders
//      that landed at another branch. v1.55.0 was about that being wrong.
//
// Going through PostgREST keeps the tenant filter, the RLS policy, the two
// soft-delete filters and `rowFromDb()` byte-for-byte identical to the full
// read. The only difference is how many rows come back.
// ---------------------------------------------------------------------------

// Both keys use the `pos-` prefix on purpose: sessionIsolation.ts wipes every
// `pos-*` key when the browser switches restaurant, so a cursor can never
// outlive the rows it accounts for.
const ORDERS_CURSOR_PREFIX = 'pos-orders-delta-cursor::';
const ORDERS_FULL_AT_PREFIX = 'pos-orders-full-read-at::';

/**
 * The cursor is keyed BY TENANT. One browser can sign into a second
 * restaurant, and one restaurant's newest timestamp says nothing about
 * another's — a shared cursor would silently skip the new tenant's orders.
 */
function ordersCursorKey(tenantId: string): string {
  return ORDERS_CURSOR_PREFIX + tenantId;
}

function readOrdersCursorMs(tenantId: string): number {
  try {
    const raw = localStorage.getItem(ordersCursorKey(tenantId));
    if (!raw) return 0;
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? ms : 0;
  } catch { return 0; }
}

function writeOrdersCursorMs(tenantId: string, ms: number): void {
  try {
    localStorage.setItem(ordersCursorKey(tenantId), new Date(ms).toISOString());
  } catch { /* private mode / quota — the next read is simply a full one */ }
}

function readOrdersFullAtMs(tenantId: string): number {
  try {
    const raw = localStorage.getItem(ORDERS_FULL_AT_PREFIX + tenantId);
    const ms = Number(raw || 0);
    return Number.isFinite(ms) ? ms : 0;
  } catch { return 0; }
}

function writeOrdersFullAtMs(tenantId: string, ms: number): void {
  try { localStorage.setItem(ORDERS_FULL_AT_PREFIX + tenantId, String(ms)); }
  catch { /* ignore */ }
}

/**
 * Forget the cursor, so the next read is a full one.
 *
 * Called when the local order cache is thrown away (sign-out, switching
 * restaurant, a repair) — a cursor without the rows it accounts for would
 * leave the screen permanently empty.
 */
export function resetOrdersDeltaCursor(tenantId?: string | null): void {
  const t = tenantId ?? readTenantId();
  if (!t) return;
  try {
    localStorage.removeItem(ordersCursorKey(t));
    localStorage.removeItem(ORDERS_FULL_AT_PREFIX + t);
  } catch { /* ignore */ }
}

export interface OrdersDeltaRead {
  /** Rows, already through `rowFromDb` — identical shape to sbLoadCollection. */
  rows: any[];
  /** TRUE when this read returned the whole collection, not a delta. */
  full: boolean;
}

/**
 * Read the orders that changed since the last read.
 *
 * Returns a FULL collection — and says so — when there is no usable cursor,
 * when the caller forces it, or when the reconcile interval has elapsed. A
 * caller that merges the rows in must only trust `rows` to be complete when
 * `full` is true.
 */
export async function sbLoadOrdersDelta(
  opts: { force?: boolean; includeArchived?: boolean } = {},
): Promise<OrdersDeltaRead> {
  const table = 'orders';
  const tenantId = readTenantId();
  if (!tenantId) return { rows: [], full: false };

  const cursorMs = ENABLE_ORDERS_DELTA_PULL ? readOrdersCursorMs(tenantId) : 0;
  const lastFullMs = readOrdersFullAtMs(tenantId);
  const now = Date.now();
  const reconcileDue =
    ORDERS_FULL_RECONCILE_MS > 0 && now - lastFullMs >= ORDERS_FULL_RECONCILE_MS;
  // An archived read is a different result set from the one the cursor was
  // built against, so it never rides on the cursor.
  const full = !!opts.force || !!opts.includeArchived || cursorMs <= 0 || reconcileDue;

  let request = sb().from(table).select('*').eq('tenant_id', tenantId)
    .is('deleted_at', null);
  if (!opts.includeArchived) request = request.is('archived_at', null);
  if (!full) {
    const sinceMs = Math.max(0, cursorMs - ORDERS_DELTA_OVERLAP_MS);
    request = request.gte('updated_at', new Date(sinceMs).toISOString());
  }

  const { data, error } = await request;
  if (error) {
    console.error(`[supabase] load orders delta failed`, error.message);
    // Throw, never return []: an empty array reads as "this restaurant has no
    // orders" and would wipe good local rows. Same rule as sbLoadCollection.
    throw error;
  }

  const raw = (data ?? []) as any[];
  // Advance the cursor from the rows themselves, never from the local clock:
  // the device clock and the database clock are not the same clock.
  let newestMs = 0;
  for (const r of raw) {
    const ms = Date.parse(r?.updated_at || '');
    if (Number.isFinite(ms) && ms > newestMs) newestMs = ms;
  }
  if (!opts.includeArchived) {
    if (newestMs > cursorMs) writeOrdersCursorMs(tenantId, newestMs);
    if (full) writeOrdersFullAtMs(tenantId, now);
  }

  return { rows: raw.map((r: any) => rowFromDb(r, table)), full };
}

// ---------------------------------------------------------------------------
// v1.77.0 — the REALTIME reload reads what changed
//
// A realtime event used to trigger sbLoadCollection(col, {includeDeleted: true}): the whole collection, tombstones
// and all, on every device. This is the same query with one extra condition, `updated_at >= cursor - overlap`.
//
// The cursor is kept PER COLLECTION, not per table: `customers` and `marketingContacts` read the same table, and a
// shared cursor would let the first one advance it past rows the second has not yet merged. It is also separate from
// the orders cursor above, which belongs to refreshOrdersFromCloud() — that function merges its rows on its own
// schedule, so sharing a cursor would let either path step over rows the other still needs.
//
// Every table on this path has `updated_at` set by a BEFORE UPDATE trigger on every write, soft-deletes included, so a
// tombstone is a row with a new `updated_at` like any other change. (Verified against the live schema on 2026-11-01.)
// ---------------------------------------------------------------------------
const RT_CURSOR_PREFIX = 'pos-rt-delta-cursor::';
const RT_FULL_AT_PREFIX = 'pos-rt-delta-full-at::';
const rtCursorKey = (tenantId: string, col: string) => `${RT_CURSOR_PREFIX}${tenantId}::${col}`;
const rtFullAtKey = (tenantId: string, col: string) => `${RT_FULL_AT_PREFIX}${tenantId}::${col}`;

function readNum(key: string): number {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return 0;
    const ms = /^\d+$/.test(raw) ? Number(raw) : Date.parse(raw);
    return Number.isFinite(ms) ? ms : 0;
  } catch { return 0; }
}

/** Forget the realtime cursors, so the next realtime read of each collection is a full one. */
export function resetRealtimeDeltaCursors(tenantId?: string | null): void {
  const t = tenantId ?? readTenantId();
  if (!t) return;
  try {
    const dead: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && (k.startsWith(`${RT_CURSOR_PREFIX}${t}::`) || k.startsWith(`${RT_FULL_AT_PREFIX}${t}::`))) dead.push(k);
    }
    for (const k of dead) localStorage.removeItem(k);
  } catch { /* ignore */ }
}

export interface CollectionDeltaRead {
  /** Rows through rowFromDb, tombstones included (flagged `deleted`), exactly as sbLoadCollection({includeDeleted}). */
  rows: any[];
  /** TRUE when this is the whole collection; FALSE when it is only what changed. */
  full: boolean;
}

/**
 * The realtime counterpart of sbLoadCollection(col, {includeDeleted: true}).
 * Falls back to exactly that (a full read) when the flag is off, the collection is not a plain table, or there is no
 * usable cursor. Throws on error, never returns [] for a failure — same rule as the other readers.
 */
export async function sbLoadCollectionDelta(col: string, opts: { force?: boolean } = {}): Promise<CollectionDeltaRead> {
  const table = isDocStoreCollection(col) ? null : tableFor(col);
  const tenantId = readTenantId();
  if (!ENABLE_REALTIME_DELTA_RELOAD || !table || !tenantId) {
    return { rows: await sbLoadCollection(col, { includeDeleted: true }), full: true };
  }

  const win = deltaWindow({
    cursorMs: readNum(rtCursorKey(tenantId, col)),
    lastFullMs: readNum(rtFullAtKey(tenantId, col)),
    nowMs: Date.now(),
    force: opts.force,
    overlapMs: ORDERS_DELTA_OVERLAP_MS,
    reconcileMs: REALTIME_FULL_RECONCILE_MS,
  });

  let request = sb().from(table).select('*').eq('tenant_id', tenantId);
  if (table === 'orders') request = request.is('archived_at', null);
  if (!win.full && win.sinceIso) request = request.gte('updated_at', win.sinceIso);
  const { data, error } = await request;
  if (error) {
    console.error(`[supabase] realtime delta ${col} (${table}) failed`, error.message);
    throw error;
  }

  const raw = (data ?? []) as any[];
  // Advance from the rows themselves, never from the local clock: the device clock and the database clock differ.
  let newestMs = 0;
  for (const r of raw) {
    const ms = Date.parse(r?.updated_at || '');
    if (Number.isFinite(ms) && ms > newestMs) newestMs = ms;
  }
  try {
    const prev = readNum(rtCursorKey(tenantId, col));
    if (newestMs > prev) localStorage.setItem(rtCursorKey(tenantId, col), String(newestMs));
    if (win.full) localStorage.setItem(rtFullAtKey(tenantId, col), String(Date.now()));
  } catch { /* private mode / quota — the next read is simply a full one */ }

  return { rows: raw.map((r: any) => rowFromDb(r, table)), full: win.full };
}

/**
 * Load many collections in parallel. Returns a partial AppData shape: a
 * collection whose read FAILED is absent from the result, never present and
 * empty. The caller must treat an absent key as "unknown, keep what you have"
 * — an empty array here would look like a legitimately empty collection and
 * overwrite good local data.
 */
/**
 * v1.55.2 — is this device signed in ONLY as a portal app (rider / order taker)?
 *
 * REPORTED: "rider web order taker mean all portal py refresh ky data show ni
 * krty" — on the Rider, Order Taker and web portals a refresh does not bring
 * the data back.
 *
 * A portal device holds an opaque portal token, not a Supabase auth session,
 * so every ordinary read goes as `anon`. RLS on dining_tables, user_profiles,
 * module_documents and the rest is written for `authenticated`, and a policy
 * that matches nothing does NOT raise an error — PostgREST returns 200 with an
 * empty array. So sbLoadCollection() reported a clean, successful read of an
 * empty collection, and cloudLoadAll() marked it LOADED.
 *
 * Two consequences, both measured rather than assumed:
 *
 *  1. THE REFRESH NEVER REFRESHED. Every collection came back empty, so the
 *     store's background refresh contributed nothing on a portal device — the
 *     screen showed whatever the page's own bootstrap call had cached, and
 *     RiderAppPage only ever adopted `orders` and `tables`. The roster, the
 *     menu and the floors were frozen at whatever they were the first time.
 *
 *  2. THE SYNC QUEUE FILLED WITH WRITES THAT CAN NEVER SUCCEED. mergeCollection
 *     does not drop a row the cloud has not seen — correctly — it keeps it and
 *     RE-QUEUES it for upload. With every collection reading back empty, every
 *     local row was re-queued on every single refresh, and a portal device is
 *     refused by RLS on all of them. That is the endless "Cloud sync issue".
 *
 * A portal device already has exactly one authoritative read path —
 * portal_bootstrap, a SECURITY DEFINER function that resolves the token to one
 * restaurant. So the ordinary anon reads are not merely useless here, and the
 * honest answer for every collection is "unknown", which the caller already
 * knows how to keep.
 *
 * Guarded on BOTH halves: a browser that has a real Supabase session (an owner
 * who tried the rider portal in the same browser) still loads normally.
 */
export async function isPortalOnlyDevice(): Promise<boolean> {
  try {
    const { hasPortalSession } = await import('./portalData');
    if (!hasPortalSession()) return false;
    const { initSupabaseAuth, currentUser } = await import('./supabase');
    await initSupabaseAuth();
    return currentUser() === null;
  } catch {
    return false;
  }
}

export async function sbLoadAll(
  cols: readonly string[], opts: LoadOptions = {},
): Promise<Record<string, any[]>> {
  const out: Record<string, any[]> = {};
  // Every key left absent: "unknown, keep what you have". See above — an anon
  // read on a portal device answers 200/empty for everything RLS guards.
  if (await isPortalOnlyDevice()) return out;
  await Promise.all(cols.map(async (col) => {
    try { out[col] = await sbLoadCollection(col, opts); }
    catch { /* leave the key absent so the caller keeps its local copy */ }
  }));
  return out;
}

/**
 * Tables whose UNIQUE constraint is a business identity rather than a
 * surrogate id. Two devices can legitimately produce the same one.
 */
const NATURAL_KEY: Record<string, string[]> = {
  customers:   ['tenant_id', 'phone'],
  promo_codes: ['tenant_id', 'code'],
};

function isUniqueViolation(error: any): boolean {
  return error?.code === '23505'
    || /duplicate key value violates unique constraint/i.test(error?.message || '');
}

/**
 * Resolve a unique-constraint rejection by merging into the row that already
 * holds the key. Returns true when the write has been completed.
 */
async function mergeOnNaturalKey(
  table: string, row: Record<string, any>, error: any,
): Promise<boolean> {
  const key = NATURAL_KEY[table];
  if (!key || !isUniqueViolation(error)) return false;
  // Every key column must actually carry a value — merging on a NULL would
  // target an arbitrary row.
  if (key.some(k => row[k] === null || row[k] === undefined || row[k] === '')) return false;

  // The surviving row keeps its own primary key; ours would violate it.
  const patch = { ...row };
  delete patch.id;

  const { error: mergeError } = await sb()
    .from(table).upsert(patch, { onConflict: key.join(',') });
  if (mergeError) {
    console.error(`[supabase] natural-key merge on ${table} failed`, mergeError.message);
    return false;
  }
  console.warn(
    `[supabase] ${table}: a row with the same ${key.slice(1).join('+')} already existed ` +
    '(created on another device) — merged into it instead of creating a duplicate',
  );
  return true;
}

/** Write one row. Upsert on id, so a retry is idempotent. */

/** Is this device signed in as a portal app (rider / order taker)? */
async function hasPortalSessionSafe(): Promise<boolean> {
  try {
    const { hasPortalSession } = await import('./portalData');
    return hasPortalSession();
  } catch {
    return false;
  }
}

/**
 * Save an order through the portal RPC when this device is a portal session.
 *
 * Returns false when there is no portal token, so the ordinary path runs for a
 * POS till — which HAS a Supabase session and must keep using it.
 */
async function portalSaveOrder(id: string, data: any): Promise<boolean> {
  let token = '';
  try {
    const { getPortalToken } = await import('./portalData');
    token = getPortalToken();
  } catch { return false; }
  if (!token) return false;

  const { data: res, error } = await sb().rpc('portal_upsert_order' as never, {
    p_token: token,
    p_order: { ...data, id },
  } as never);
  if (error) throw error;

  const r = (res ?? {}) as { ok?: boolean; reason?: string; order_number?: number };
  if (r.ok !== true) {
    // Never silent: a refusal names itself so it can be fixed, and an expired
    // session is not mistaken for a network blip.
    //
    // v1.54.0 — in PLAIN language. It used to surface as
    // "portal_upsert_order refused: no_session" on a rider's phone, which
    // tells the person holding it nothing they can act on. The reason is the
    // same; the wording is now something a rider can do something about.
    const WHY: Record<string, string> = {
      no_session: 'Your session has expired — sign in again.',
      wrong_role: 'This account is not allowed to save orders.',
      not_yours:  'That order belongs to another restaurant.',
      bad_order:  'This order could not be read. Please try again.',
      no_id:      'This order has no id yet — reopen it and try again.',
    };
    throw new Error(WHY[r.reason ?? ''] ?? `The restaurant server refused this save (${r.reason ?? 'unknown'}).`);
  }
  return true;
}

export async function sbSaveItem(col: string, id: string, data: any): Promise<void> {
  // ===== v1.42.0 — a portal session cannot write to a table =====
  //
  // REPORTED on the Order Taker screen: "1 change could not be uploaded
  // (orders). They are saved on this device."
  //
  // The Order Taker portal embeds the POS screen, so its bills come through
  // here like any other. But that app holds a portal token and has no Supabase
  // session, so the upsert below is refused on insert and — worse — matches
  // ZERO ROWS on update while reporting success. Proven on the live database:
  //
  //     set role anon; update orders ... ->  no error, rows affected = 0
  //
  // portal_upsert_order resolves the restaurant from the token and, crucially,
  // mints the order NUMBER itself. A device that numbers its own bills is how
  // two tills end up on one number, so the value the app sends is ignored.
  if (col === 'orders') {
    const viaPortal = await portalSaveOrder(id, data);
    if (viaPortal) return;
  }

  // ===== v1.44.0 — nothing else may take the anon path =====
  //
  // Orders have a portal RPC. Anything ELSE a portal app tries to write —
  // a customer, a table, a rider record — still goes at the table as `anon`,
  // where an update silently matches zero rows. Rather than let that look like
  // a success, it fails HERE with a name. The deferred queue keeps the row on
  // the device and the operator is told, which is what "data loss na ho"
  // actually requires.
  if (await hasPortalSessionSafe()) {
    throw new Error(
      `This app cannot save "${col}" to the cloud yet — it is kept on this `
      + 'device. Ask the restaurant to do it from the POS.',
    );
  }

  if (isDocStoreCollection(col)) return docStoreSave(col, id, data);
  const table = tableFor(col);

  const tenantId = authTenantId();
  if (!table) return;
  if (!tenantId) throw new Error('Restaurant identity is not ready; cloud save will retry');

  const row = rowToDb(col, data);
  row.id = cloudId(id);
  if (row.data && typeof row.data === 'object') (row.data as any).id = id;
  row.tenant_id = tenantId;
  if (BRANCH_SCOPED.has(table) && !row.branch_id) {
    const b = authBranchId();
    if (b) row.branch_id = b;
  }

  // v1.154.0 — a customer's cloud id is derived from the PHONE alone, so the same number at two restaurants is the same
  // primary key. The second restaurant's save is refused (the row is not its own). Once that is known for a customer,
  // go straight to the restaurant-scoped id instead of failing first every time.
  if (table === 'customers' && scopedCustomerIds.has(`${tenantId}:${id}`)) {
    row.id = restaurantScopedId(tenantId, id);
  }
  let { error } = await sb().from(table).upsert(row, { onConflict: 'id' });
  if (error && table === 'customers' && isRowOwnedElsewhere(error)) {
    scopedCustomerIds.add(`${tenantId}:${id}`);
    row.id = restaurantScopedId(tenantId, id);
    ({ error } = await sb().from(table).upsert(row, { onConflict: 'id' }));
    if (!error) return;
  }
  if (error) {
    // ===== v1.26.0 — two devices, one natural key =====
    // Some tables carry a UNIQUE constraint besides the primary key:
    // customers(tenant, phone), promo_codes(tenant, code). Two tills that
    // each create "the same" customer offline mint DIFFERENT local ids, so
    // the id-keyed upsert tries to INSERT a second row and Postgres rejects
    // it with 23505.
    //
    // That rejection used to be terminal in slow motion: the op retried six
    // times, then went to the dead-letter queue, and the record never reached
    // the cloud at all. The operator saw a customer on one till and nowhere
    // else, with no error.
    //
    // Re-aiming the upsert at the natural key merges into the row that is
    // already there instead of fighting it. One record, both devices, nothing
    // dropped — which is what the constraint was expressing in the first place.
    const merged = await mergeOnNaturalKey(table, row, error);
    if (merged) return;

    // ===== Two tills, one number =====
    // A bill created offline carries a number minted by its own device. If
    // another till already used it, the per-branch unique index rejects this
    // write. Losing the bill is not an option and keeping the clash is not
    // either, so the server hands out a fresh number and the local copy is
    // corrected to match — no gap, no duplicate, no lost revenue.
    if (table === 'orders' && isOrderNumberCollision(error)) {
      // v1.114.0 — the fresh number must come from the sequence of the branch the bill carries, not the account's own branch
      const fresh = await allocateServerOrderNumber(typeof row.branch_id === 'string' ? row.branch_id : null);
      if (fresh) {
        const old = Number(row.order_number) || undefined;
        row.order_number = fresh;
        if (row.data && typeof row.data === 'object') {
          (row.data as any).orderNumber = fresh;
        }
        const retry = await sb().from(table).upsert(row, { onConflict: 'id' });
        if (retry.error) {
          console.error(`[supabase] save ${col}/${id} failed after renumber`, retry.error.message);
          throw retry.error;
        }
        emitOrderRenumbered(id, fresh, old);
        return;
      }
    }
    console.error(`[supabase] save ${col}/${id} failed`, error.message);
    throw error;
  }
}



/**
 * ===== v1.28.2 — many rows, one round trip =====
 *
 * The deferred queue used to upload one record per HTTP request, serially. A
 * restaurant coming back from an outage with 1300+ pending records therefore
 * needed 1300+ sequential round trips; at a realistic 150ms each that is over
 * three minutes of "Syncing…" with the flush lock held, and long enough that
 * operators reported it as a hang and reloaded — which put the whole backlog
 * back at the start.
 *
 * PostgREST accepts an array in one upsert, so a chunk of up to 100 rows costs
 * ONE request. Ordering still matters (parents before children), so chunks are
 * built by the caller within a single collection.
 *
 * FAILURE HANDLING: a rejected chunk says nothing about WHICH row was bad, and
 * the per-row recovery paths in sbSaveItem (natural-key merge, order-number
 * renumbering) cannot run on a batch. So a failed chunk is retried row by row
 * through sbSaveItem. One poisoned record then costs one extra pass instead of
 * failing the other 99.
 *
 * @returns the ids that reached the server, and the ones that did not with
 *          their error — never a thrown exception for a partial failure.
 */
export async function sbSaveMany(
  col: string, items: ReadonlyArray<{ id: string; data: any }>,
): Promise<{ saved: string[]; failed: Array<{ id: string; error: string }> }> {
  const saved: string[] = [];
  const failed: Array<{ id: string; error: string }> = [];
  if (items.length === 0) return { saved, failed };

  // ===== v1.44.0 — a portal session must not batch-write =====
  //
  // The batch below is a plain upsert. On a portal session that is refused on
  // INSERT — recoverable, because the fallback path handles it — but on UPDATE
  // it matches ZERO ROWS AND RETURNS NO ERROR, so every item would be reported
  // as saved and the change would be gone. That is the data loss this whole
  // class of bug causes, and a batch loses a hundred rows at a time.
  //
  // One at a time through sbSaveItem, which knows about portal_upsert_order and
  // raises when the server refuses. Slower for a portal, correct for a portal;
  // a POS till has a real session and keeps the fast path.
  let portalSession = false;
  try {
    const { hasPortalSession } = await import('./portalData');
    portalSession = hasPortalSession();
  } catch { /* not available: treat as an ordinary session */ }

  // Document-store collections and settings have their own write paths.
  const table = (isDocStoreCollection(col) || portalSession) ? null : tableFor(col);
  if (!table) {
    for (const it of items) {
      try { await sbSaveItem(col, it.id, it.data); saved.push(it.id); }
      catch (e: any) { failed.push({ id: it.id, error: e?.message || String(e) }); }
    }
    return { saved, failed };
  }

  const tenantId = authTenantId();
  if (!tenantId) throw new Error('Restaurant identity is not ready; cloud save will retry');
  const branch = BRANCH_SCOPED.has(table) ? authBranchId() : null;

  const mapped: any[] = [];
  for (const it of items) {
    try {
      const row = rowToDb(col, it.data);
      row.id = cloudId(it.id);
      if (row.data && typeof row.data === 'object') (row.data as any).id = it.id;
      row.tenant_id = tenantId;
      if (branch && !row.branch_id) row.branch_id = branch;
      mapped.push(row);
    } catch (e: any) {
      // A row that cannot even be mapped must not sink the chunk.
      failed.push({ id: it.id, error: e?.message || String(e) });
    }
  }
  if (mapped.length === 0) return { saved, failed };

  // One statement per key set (see groupRowsByKeys); every group must go through for the batch to count as saved.
  let error: { message: string } | null = null;
  for (const rows of groupRowsByKeys(mapped)) {
    const r = await sb().from(table).upsert(rows, { onConflict: 'id' });
    if (r.error) { error = r.error; break; }
  }
  if (!error) {
    for (const it of items) if (!failed.some(f => f.id === it.id)) saved.push(it.id);
    return { saved, failed };
  }

  // The batch was rejected as a whole. Fall back to the single-row path, which
  // knows how to recover from a natural-key clash or a duplicate order number.
  for (const it of items) {
    if (failed.some(f => f.id === it.id)) continue;
    try { await sbSaveItem(col, it.id, it.data); saved.push(it.id); }
    catch (e: any) { failed.push({ id: it.id, error: e?.message || String(e) }); }
  }
  return { saved, failed };
}


export async function sbDeleteItem(col: string, id: string): Promise<void> {
  if (isDocStoreCollection(col)) { await docStoreDelete(col, [id]); return; }
  const table = tableFor(col);

  const tenantId = authTenantId();
  if (!table) return;
  if (!tenantId) throw new Error('Restaurant identity is not ready; cloud delete will retry');

  const q = sb().from(table);
  const { error } = SOFT_DELETE.has(table)
    ? await q.update({ deleted_at: new Date().toISOString() }).eq('id', cloudId(id)).eq('tenant_id', tenantId)
    : await q.delete().eq('id', cloudId(id)).eq('tenant_id', tenantId);

  if (error) {
    console.error(`[supabase] delete ${col}/${id} failed`, error.message);
    throw error;
  }
}

/**
 * Day Close — clear many rows of one collection on the SERVER in a few
 * round-trips instead of one request per record. Rows that carry history
 * (bills, module documents) are soft-deleted so an admin can still read the
 * closed day; everything else is removed outright.
 *
 * Returns the ids the server confirmed, so the caller only clears locally
 * what really went, and nothing can sync back down afterwards.
 */
/**
 * Mark bills as belonging to a day that has been closed.
 *
 * This is Day Close's write, and it is deliberately NOT a delete. The row keeps
 * every column — items, payments, totals, paidAt — and simply stops loading
 * into the till. Deleting instead is what left the only copy of a restaurant's
 * takings in one browser's localStorage.
 *
 * @returns the ids the SERVER confirmed. A caller must not clear anything
 *          locally for an id that is not in this list, or the next sync brings
 *          it straight back.
 */
export async function sbArchiveMany(col: string, ids: string[]): Promise<string[]> {
  const table = tableFor(col);
  const tenantId = authTenantId();
  const unique = Array.from(new Set(ids.filter(Boolean)));
  if (!table || !unique.length) return [];
  if (!tenantId) throw new Error('Restaurant identity is not ready; archive will retry');

  const stamp = new Date().toISOString();
  const done: string[] = [];
  const CHUNK = 100;
  for (let i = 0; i < unique.length; i += CHUNK) {
    const slice = unique.slice(i, i + CHUNK);
    const { error } = await sb().from(table)
      .update({ archived_at: stamp })
      .in('id', slice.map(cloudId))
      .eq('tenant_id', tenantId)
      // Never re-stamp a day that was already closed: the original close date
      // is the one the audit report groups by.
      .is('archived_at', null);
    if (error) {
      console.error(`[supabase] archive ${col} failed`, error.message);
      throw error;
    }
    done.push(...slice);
  }
  return done;
}

export async function sbDeleteMany(col: string, ids: string[]): Promise<string[]> {
  if (isDocStoreCollection(col)) return docStoreDelete(col, ids);
  const table = tableFor(col);

  const tenantId = authTenantId();
  const unique = Array.from(new Set(ids.filter(Boolean)));
  if (!table || !unique.length) return [];
  if (!tenantId) throw new Error('Restaurant identity is not ready; cloud delete will retry');

  const done: string[] = [];
  const CHUNK = 100;
  for (let i = 0; i < unique.length; i += CHUNK) {
    const slice = unique.slice(i, i + CHUNK);
    const cloudIds = slice.map(cloudId);
    const q = sb().from(table);
    const { error } = SOFT_DELETE.has(table)
      ? await q.update({ deleted_at: new Date().toISOString() }).in('id', cloudIds).eq('tenant_id', tenantId)
      : await q.delete().in('id', cloudIds).eq('tenant_id', tenantId);
    if (error) {
      console.error(`[supabase] bulk delete ${col} failed`, error.message);
      throw error;
    }
    done.push(...slice);
  }
  return done;
}

/** Day Close — restart bill numbering on the server for this restaurant. */
export async function sbResetOrderCounter(startAt = 0): Promise<void> {
  const tenantId = authTenantId();
  if (!tenantId) throw new Error('Restaurant identity is not ready');
  const { error } = await sb().rpc('reset_order_counter' as any, {
    p_branch: authBranchId() || null,
    p_start: Math.max(0, Math.floor(startAt) || 0),
  });
  if (error) {
    console.error('[supabase] reset order counter failed', error.message);
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Settings — one jsonb row per tenant, replacing meta/settings
// ---------------------------------------------------------------------------

const ALL_BRANCHES = '00000000-0000-0000-0000-000000000000';

/**
 * ===== v1.26.0 — settings carry their server timestamp =====
 *
 * Settings were the one collection with NO version of any kind, so the merge
 * had nothing to compare and the cloud copy simply overwrote the local one on
 * every refresh. A branding change made while offline was therefore discarded
 * the moment the connection came back — the operator watched their restaurant
 * name and logo revert, with no error anywhere.
 *
 * `updated_at` already exists on the row and a trigger advances it. Returning
 * it as `_updatedAt` lets settings use the same last-write-wins rule as every
 * other collection.
 */
export async function sbLoadSettings(): Promise<Record<string, any> | null> {
  const tenantId = readTenantId();
  if (!tenantId) return null;
  const { data, error } = await sb()
    .from('tenant_settings').select('settings, updated_at')
    .eq('tenant_id', tenantId).eq('branch_id', ALL_BRANCHES).maybeSingle();
  if (error) { console.error('[supabase] load settings failed', error.message); return null; }
  const settings = (data?.settings as Record<string, any>) ?? null;
  if (!settings) return null;
  return {
    ...settings,
    _updatedAt: data?.updated_at ? new Date(data.updated_at as string).getTime() : 0,
  };
}

export async function sbSaveSettings(s: Record<string, any>): Promise<void> {
  const tenantId = authTenantId();
  if (!tenantId) throw new Error('Restaurant identity is not ready; settings were not uploaded');
  // `_updatedAt` is a local merge stamp, not restaurant data — never store it.
  // The column is the authority; keeping a copy inside the jsonb would let a
  // stale device's clock decide the winner.
  const payload = { ...s };
  delete (payload as any)._updatedAt;
  const { error } = await sb().from('tenant_settings')
    .upsert({
      tenant_id: tenantId, branch_id: ALL_BRANCHES, settings: payload,
      // touch_updated_at only fires on UPDATE; stamp it so a first INSERT is
      // not left looking older than every subsequent edit.
      updated_at: new Date().toISOString(),
    }, { onConflict: 'tenant_id,branch_id' });
  if (error) { console.error('[supabase] save settings failed', error.message); throw error; }

  // Keep the platform's restaurant master record aligned with the owner-facing
  // profile. Super Admin and owner portals read this name from `tenants`.
  //
  // ===== v1.25.16 — this must NOT throw =====
  // The settings upsert above has ALREADY SUCCEEDED by this point. Throwing
  // here made the caller in store.ts treat the whole save as failed, so the UI
  // rolled back and the operator saw their restaurant name, logo and tagline
  // vanish on refresh — even though the branding was sitting in the database
  // the entire time.
  //
  // update_own_tenant_name is also the more fragile of the two calls: it
  // requires the caller to be the owner of the tenant, so a Super Admin
  // editing a restaurant's branding fails it by design while having every
  // right to save the settings.
  //
  // The master name is a convenience mirror. A stale mirror is a small
  // problem; discarding the operator's branding is a large one.
  const restaurantName = typeof payload.name === 'string' ? payload.name.trim() : '';
  if (restaurantName) {
    const { error: tenantError } = await sb().rpc('update_own_tenant_name', {
      p_name: restaurantName,
    });
    if (tenantError) {
      console.warn(
        '[supabase] settings saved, but the tenants.name mirror was not updated:',
        tenantError.message,
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Storage — images
// ---------------------------------------------------------------------------

export type ImageKind = 'menu' | 'branding' | 'employee' | 'support';

const BUCKET_FOR: Record<ImageKind, string> = {
  menu: 'menu-images',
  branding: 'branding',
  employee: 'employee-docs',
  support: 'support-attachments',
};

/** Upload and return the URL. Private buckets get a signed, short-lived URL. */
export async function sbUploadImage(
  kind: ImageKind, file: File | Blob, fileName?: string,
): Promise<string> {
  const tenantId = authTenantId();
  if (!tenantId) throw new Error('no tenant — cannot upload');

  const bucket = BUCKET_FOR[kind];
  const name = fileName || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  // The storage policies match on this tenant prefix.
  const path = `${tenantId}/${kind}/${name}`;

  const { error } = await sb().storage.from(bucket).upload(path, file, { upsert: true });
  if (error) throw error;

  if (kind === 'menu' || kind === 'branding') {
    // These two buckets are public, and the URL is persisted on the record and
    // replicated to every device — so it must never expire. A signed URL with
    // a one-year lifetime would break every menu photo and logo at once, a
    // year after upload. See storage.ts for the same reasoning.
    const pub = sb().storage.from(bucket).getPublicUrl(path);
    if (!pub?.data?.publicUrl) throw new Error(`could not build a public URL for ${bucket}`);
    return pub.data.publicUrl;
  }
  // Employee CNIC photos and support attachments must never be publicly
  // addressable — signed, one hour.
  const { data, error: sErr } = await sb().storage.from(bucket).createSignedUrl(path, 3600);
  if (sErr) throw sErr;
  return data.signedUrl;
}

export async function sbDeleteImage(kind: ImageKind, path: string): Promise<void> {
  const { error } = await sb().storage.from(BUCKET_FOR[kind]).remove([path]);
  if (error) throw error;
}
