// Screenshots for the user guide: a FICTIONAL demo restaurant ("Demo Restaurant") on the stand-in backend (scripts/synctest/mock-supabase.mjs).
// No real restaurant, customer or token is involved.   Run:  node scripts/user-guide/shoot.mjs
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const APP = 'http://127.0.0.1:5199';
const MOCK = 'http://127.0.0.1:54321';
const T = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const BRANCH = 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const OUT = join(root, 'docs', 'user-guide', 'shots');
import { mkdirSync } from 'node:fs'; mkdirSync(OUT, { recursive: true });
const kids = [];
process.on('exit', () => kids.forEach(c => { try { process.kill(-c.pid, 'SIGKILL'); } catch {} }));
function start(cmd, args, ready, ms, env) {
  const c = spawn(cmd, args, { cwd: root, stdio: ['ignore', 'pipe', 'inherit'], detached: true, env: { ...process.env, ...(env ?? {}) } });
  kids.push(c);
  return new Promise((res, rej) => { const t = setTimeout(() => rej(new Error(cmd + ' did not start')), ms); c.stdout.on('data', d => { if (ready.test(String(d))) { clearTimeout(t); res(); } }); });
}
await Promise.all([
  start(process.execPath, [join(root, 'scripts/synctest/mock-supabase.mjs')], /mock-supabase on/, 10000),
  start('npx', ['vite', '--port', '5199', '--host', '127.0.0.1', '--strictPort'], /ready in|Local:/, 120000, { VITE_SUPABASE_URL: MOCK }),
]);

const seed = (page) => page.addInitScript(({ T, BRANCH }) => {
  const exp = Math.floor(Date.now() / 1000) + 36000;
  const b64 = (o) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const app_metadata = { tenant_id: T, branch_id: BRANCH, role: 'admin', all_branches: true };
  const jwt = [b64({ alg: 'HS256', typ: 'JWT' }), b64({ sub: 'u1', exp, aud: 'authenticated', role: 'authenticated', app_metadata }), 'sig'].join('.');
  localStorage.setItem('dtpos-auth', JSON.stringify({ access_token: jwt, refresh_token: 'r', token_type: 'bearer', expires_in: 36000, expires_at: exp,
    user: { id: 'u1', aud: 'authenticated', role: 'authenticated', email: 'owner@demo.test', app_metadata, user_metadata: {}, created_at: new Date().toISOString() } }));
  localStorage.setItem('pos-tenant-id', T); localStorage.setItem('pos-user-id', 'u1'); localStorage.setItem('pos-user-role', 'admin');
  localStorage.setItem('dtpos-auth-backend', 'supabase');
  localStorage.setItem('pos-location-decided', '1');
  localStorage.setItem('pos-tenant-plan', 'premium');
  localStorage.setItem('dtpos-ui-theme', 'dt-refined');   // the new design-package look (DT Refined)
  localStorage.setItem('dt_pos_current_user', JSON.stringify({ id: 'u1', name: 'Owner', username: 'owner', role: 'admin' }));
  localStorage.setItem('dt_pos_current_branch', JSON.stringify({ id: BRANCH, name: 'Main Branch' }));
  const now = Date.now(); const iso = (ms) => new Date(ms).toISOString(); const hr = 3600e3; const day = 24 * hr;
  const cats = [['c1', 'Pizza', '🍕'], ['c2', 'Burgers', '🍔'], ['c3', 'Wraps & Rolls', '🌯'], ['c4', 'Sides', '🍟'], ['c5', 'Drinks', '🥤'], ['c6', 'Desserts', '🍰']]
    .map(([id, name, icon], i) => ({ id, name, icon, sortOrder: i }));
  const itemsDef = [
    ['Fajita Pizza', 'c1', 1450], ['Tikka Pizza', 'c1', 1550], ['Cheese Lover Pizza', 'c1', 1350], ['Pepperoni Pizza', 'c1', 1650],
    ['Zinger Burger', 'c2', 650], ['Beef Smash Burger', 'c2', 790], ['Chicken Grill Burger', 'c2', 590], ['Double Patty Burger', 'c2', 890],
    ['Chicken Wrap', 'c3', 450], ['Seekh Kabab Roll', 'c3', 420], ['Paratha Roll', 'c3', 380],
    ['French Fries', 'c4', 250], ['Loaded Fries', 'c4', 450], ['Garlic Bread', 'c4', 320], ['Chicken Wings', 'c4', 520],
    ['Cola 500ml', 'c5', 120], ['Mint Margarita', 'c5', 260], ['Fresh Lime', 'c5', 180], ['Cold Coffee', 'c5', 340],
    ['Chocolate Brownie', 'c6', 380], ['Ice Cream Sundae', 'c6', 320],
  ];
  const menu = itemsDef.map(([name, categoryId, price], i) => ({ id: `m${i + 1}`, name, categoryId, pricingType: 'fixed', price, ratePerKg: 0, isActive: true, sortOrder: i }));
  const floors = [{ id: 'f1', name: 'Ground Floor', sortOrder: 0 }, { id: 'f2', name: 'Family Hall', sortOrder: 1 }];
  const tables = [];
  for (let i = 1; i <= 10; i++) tables.push({ id: `t${i}`, name: `${i}`, seats: i % 3 ? 4 : 6, status: i === 2 || i === 5 ? 'occupied' : i === 7 ? 'reserved' : 'free', floorId: i <= 6 ? 'f1' : 'f2',
    x: 40 + ((i - 1) % 5) * 150, y: 40 + Math.floor((i - 1) / 5) * 140, shape: i % 2 ? 'round' : 'square' });
  const names = ['Ahmed Khan', 'Sara Malik', 'Bilal Raza', 'Hina Tariq', 'Usman Ali', 'Ayesha Noor', 'Hamza Sheikh', 'Zainab Iqbal', 'Faisal Mehmood', 'Mariam Butt'];
  const customers = names.map((name, i) => ({ id: `0300${1000000 + i * 7919}`, name, phone: `0300-${1000000 + i * 7919}`, addresses: [`House ${10 + i}, Block ${String.fromCharCode(65 + (i % 5))}, Model Town`],
    totalOrders: 3 + i * 2, totalSpent: 4000 + i * 3500, firstOrderAt: iso(now - 90 * day), lastOrderAt: iso(now - i * day), createdAt: iso(now - 90 * day), city: 'Lahore' }));
  const orders = []; let n = 1000;
  const types = ['dining', 'takeaway', 'delivery']; const pay = ['cash', 'card', 'cash', 'cash'];
  for (let d = 0; d < 14; d++) {
    const perDay = 8 + ((d * 5) % 7);
    for (let k = 0; k < perDay; k++) {
      const at = now - d * day - (k * 1.3 + 1) * hr * (d === 0 ? 0.35 : 0.9);
      const a = menu[(d * 3 + k * 2) % menu.length], b = menu[(d + k * 5 + 3) % menu.length];
      const qa = 1 + (k % 2), qb = 1 + ((k + d) % 3);
      const items = [{ id: `i${n}a`, menuItemId: a.id, name: a.name, pricingType: 'fixed', price: a.price, quantity: qa, lineTotal: a.price * qa, note: '' },
                     { id: `i${n}b`, menuItemId: b.id, name: b.name, pricingType: 'fixed', price: b.price, quantity: qb, lineTotal: b.price * qb, note: '' }];
      const sub = items.reduce((s, x) => s + x.lineTotal, 0); const tax = Math.round(sub * 0.05); const total = sub + tax;
      const cu = customers[(d + k) % customers.length]; const ty = types[(d + k) % 3];
      orders.push({ id: `o${n}`, orderNumber: n++, orderType: ty, status: 'paid', source: 'pos', branchId: BRANCH, tableId: ty === 'dining' ? `t${(k % 10) + 1}` : undefined, tableName: ty === 'dining' ? `${(k % 10) + 1}` : undefined,
        customer: ty === 'delivery' ? { id: cu.id, name: cu.name, phone: cu.phone, address: cu.addresses[0] } : undefined,
        items, subtotal: sub, discount: 0, tax, serviceCharge: 0, serviceChargePercent: 0, grandTotal: total, paymentMethod: pay[(d + k) % 4], cashierName: 'Owner',
        createdAt: iso(at), paidAt: iso(at + 25 * 60e3), notes: '' });
    }
  }
  // a few running / kitchen orders right now
  const live = [['dining', 'preparing', 't2', 0], ['dining', 'accepted', 't5', 3], ['delivery', 'preparing', null, 6], ['takeaway', 'ready', null, 9]];
  live.forEach(([ty, st, tid, off], i) => {
    const a = menu[off % menu.length], b = menu[(off + 4) % menu.length];
    const items = [{ id: `L${i}a`, menuItemId: a.id, name: a.name, pricingType: 'fixed', price: a.price, quantity: 1, lineTotal: a.price, note: '' }, { id: `L${i}b`, menuItemId: b.id, name: b.name, pricingType: 'fixed', price: b.price, quantity: 2, lineTotal: b.price * 2, note: '' }];
    const sub = items.reduce((s, x) => s + x.lineTotal, 0);
    orders.push({ id: `live${i}`, orderNumber: n++, orderType: ty, status: 'running', kitchenStatus: st, source: 'pos', branchId: BRANCH, tableId: tid || undefined, tableName: tid ? tid.slice(1) : undefined,
      customer: ty === 'delivery' ? { id: customers[1].id, name: customers[1].name, phone: customers[1].phone, address: customers[1].addresses[0] } : undefined,
      items, subtotal: sub, discount: 0, tax: 0, serviceCharge: 0, serviceChargePercent: 0, grandTotal: sub, cashierName: 'Owner', createdAt: iso(now - (8 + i * 6) * 60e3), notes: '' });
  });
  const inventory = [['Cheese (Mozzarella)', 'kg', 9, 20, 1450], ['Chicken Breast', 'kg', 14, 25, 620], ['Burger Buns', 'pcs', 60, 100, 35], ['Pizza Dough', 'pcs', 24, 40, 90], ['Cooking Oil', 'l', 7, 15, 520], ['Potatoes', 'kg', 40, 30, 90], ['Cola Syrup', 'l', 12, 8, 380]]
    .map(([name, unit, quantity, lowStockThreshold, costPrice], i) => ({ id: `inv${i}`, name, sku: `SKU${100 + i}`, categoryId: 'raw', costPrice, salePrice: 0, quantity, unit, baseUnit: unit, lowStockThreshold, isActive: true }));
  const employees = [['Ali Raza', 'Cashier', 38000], ['Kamran Shah', 'Head Chef', 65000], ['Imran Aslam', 'Waiter', 32000], ['Sana Yousaf', 'Manager', 80000]]
    .map(([name, designation, basicSalary], i) => ({ id: `e${i}`, empCode: `E${100 + i}`, name, phone: `0311-${2000000 + i * 1111}`, designation, joiningDate: '2025-03-01', basicSalary, status: 'active' }));
  const riders = [['Tariq Mehmood', '0322-1234567'], ['Noman Ali', '0333-7654321']].map(([name, phone], i) => ({ id: `r${i}`, name, phone, isActive: true, bikeNumber: `LEA-${1200 + i}`, totalDeliveries: 120 + i * 40 }));
  const users = [{ id: 'u1', name: 'Owner', username: 'owner', password: 'x', role: 'admin', isActive: true, _updatedAt: now },
                 { id: 'u2', name: 'Ali Raza', username: 'ali', password: 'x', role: 'cashier', isActive: true, _updatedAt: now },
                 { id: 'u3', name: 'Sana Yousaf', username: 'sana', password: 'x', role: 'manager', isActive: true, _updatedAt: now }];
  const base = { _tenantId: T, orderCounter: n, settings: { name: 'Demo Restaurant', phone1: '042-111-222-333', address: '12 Model Town, Lahore', currencyCode: 'PKR', businessTypeSetupDone: true, taxPercent: 5 },
    categories: cats, menuItems: menu, floors, tables, customers, orders, inventory, employees, riders, users,
    branches: [{ id: BRANCH, name: 'Main Branch', isActive: true, sortOrder: 0, city: 'Lahore', _updatedAt: now }] };
  for (const k of ['kitchens', 'waiters', 'stockLogs', 'attendance', 'leaves', 'payslips', 'advances', 'parties', 'transactions']) base[k] = base[k] ?? [];
  localStorage.setItem(`desi-pos-data:${T}`, JSON.stringify(base));
  localStorage.setItem('desi-pos-data', JSON.stringify(base));
}, { T, BRANCH });

const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium', args: ['--no-proxy-server', '--no-sandbox'] });
const shots = JSON.parse(process.env.SHOTS || 'null') || [
  ['dashboard', '#/dashboard'], ['pos', '#/'], ['tables', '#/tables'], ['kitchen', '#/kitchen'], ['bills', '#/bills'], ['delivery', '#/delivery'],
  ['customers', '#/customers'], ['menu', '#/menu'], ['inventory', '#/inventory'], ['reports', '#/reports-center'], ['shifts', '#/shifts'], ['daycl', '#/day-close'],
  ['settings', '#/settings'], ['printing', '#/printing-center'], ['users', '#/users'], ['hr', '#/hr'], ['accounts', '#/accounts'], ['backup', '#/backup'], ['devices', '#/devices'],
  ['promo', '#/promo-codes'], ['crm', '#/crm'], ['recipes', '#/recipes'],
];
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
page.on('pageerror', e => console.log('  !! ' + e.message.slice(0, 160)));
await seed(page);
const settle = async (name) => {
  // the splash screen first, then any dialog or toast, then a quiet moment
  await page.waitForFunction(() => !/DT POS ENTERPRISE/i.test(document.body.innerText.slice(0, 400)) || document.querySelector('aside,nav,main'), null, { timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(2500);
  const skip = page.getByRole('button', { name: /^skip$/i }).first();
  if (await skip.count()) await skip.click().catch(() => {});
  await page.waitForFunction(() => !document.querySelector('[data-sonner-toast]'), null, { timeout: 12000 }).catch(() => {});
  // the "Browser Print Mode" card has its own X
  await page.evaluate(() => {
    const el = [...document.querySelectorAll('*')].find(e => e.children.length < 4 && /Browser Print Mode/.test(e.textContent || '') && e.textContent.length < 160);
    const box = el?.closest('div[class*="fixed"], div[class*="absolute"]') || el?.parentElement?.parentElement;
    box?.querySelector('button')?.click();
  }).catch(() => {});
  await page.waitForTimeout(name === 'dashboard' ? 2500 : 1200);
};
// warm-up: the first visit compiles everything and shows the splash
await page.goto(`${APP}/#/`, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(20000);
for (const [name, hash] of shots) {
  try {
    await page.goto(`${APP}/${hash}`, { waitUntil: 'domcontentloaded' });
    await settle(name);
    await page.screenshot({ path: join(OUT, `${name}.png`) });
    console.log('shot', name, '→', (await page.locator('h1').first().innerText().catch(() => '')).slice(0, 60));
  } catch (e) { console.log('FAILED', name, e.message.slice(0, 100)); }
}

// ---- the phone apps, at phone size
const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const pp = await phone.newPage();
pp.on('pageerror', e => console.log('  !! ' + e.message.slice(0, 160)));
await seed(pp);
const apps = [['app-owner', `#/owner-app`], ['app-rider', `#/rider-portal/${T}`], ['app-ordertaker', `#/order-taker/${T}`], ['web-order', `#/order/${T}`], ['web-track', `#/track/${T}`]];
for (const [name, hash] of apps) {
  try {
    await pp.goto(`${APP}/${hash}`, { waitUntil: 'domcontentloaded' });
    await pp.waitForTimeout(9000);
    const skip = pp.getByRole('button', { name: /^skip$/i }).first();
    if (await skip.count()) await skip.click().catch(() => {});
    await pp.waitForTimeout(1200);
    await pp.screenshot({ path: join(OUT, `${name}.png`) });
    console.log('phone', name, '→', (await pp.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 80));
  } catch (e) { console.log('FAILED', name, e.message.slice(0, 100)); }
}
await browser.close();
process.exit(0);
