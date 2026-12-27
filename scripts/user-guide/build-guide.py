"""Builds docs/user-guide/DT-POS-User-Guide.html from the text source (guide-text.html) + the screenshots in shots/.
Run after scripts/user-guide/shoot.mjs; then node scripts/user-guide/build-pdf.mjs for the PDF."""
import re, pathlib
d = pathlib.Path(__file__).resolve().parents[2] / 'docs' / 'user-guide'
src = (d / 'guide-text.html').read_text()

def fig(name, cap, cls=''):
    return f'<figure class="shot {cls}"><img src="shots/{name}.png" alt="{cap}"><figcaption>{cap}</figcaption></figure>'
def phones(items):
    return '<div class="phones">' + ''.join(f'<figure><img src="shots/{n}.png" alt="{c}"><figcaption>{c}</figcaption></figure>' for n, c in items) + '</div>'

after = {  # chapter number -> html placed right after that chapter's heading
 '2': fig('dashboard', 'Dashboard — sales, orders, average bill and profit at a glance (demo restaurant)'),
 '3': fig('pos', 'POS — pick items on the left, the bill builds on the right'),
 '4': fig('tables', 'Tables — live floor with status colours') + fig('kitchen', 'Kitchen display — new, cooking and delayed orders') + fig('delivery', 'Delivery board — assign a rider and follow the order'),
 '5': fig('bills', 'Retrieve — find any bill, reprint, take payment') + fig('shifts', 'Shift & cash drawer — count the drawer, close the shift'),
 '6': fig('customers', 'Customers — your regular guests, their orders and spend') + fig('crm', 'CRM insights — who orders what, and who has gone quiet') + fig('promo', 'Promo codes — discounts the cashier can apply'),
 '7': fig('menu', 'Menu — items, prices, availability and photos'),
 '8': fig('inventory', 'Inventory — stock levels and low-stock alerts') + fig('recipes', 'Recipes — cost of every dish'),
 '9': fig('daycl', 'Day Close — the end-of-day summary and cash check'),
 '10': fig('reports', 'Reports Center — sales, payments, discounts and kitchen reports') + fig('accounts', 'Accounts — expenses, parties and balances'),
 '11': fig('settings', 'Settings — restaurant details, tax, receipt and more') + fig('printing', 'Printing Center — receipt and kitchen-slip designs') + fig('users', 'Users & roles — who can do what') + fig('hr', 'HR — staff, attendance and salary') + fig('backup', 'Backup — keep a copy of all your data') + fig('devices', 'Devices — approve the computers that may sign in'),
}
for n, html in after.items():
    src = re.sub(rf'(<section><h2>{n}\. [^<]*</h2>)', lambda m: m.group(1) + html, src, count=1)

apps = '''<section><h2>12. Phone apps aur customer website</h2>
<p>Software ke saath teen phone apps aur ek customer website aati hai. Sab ek hi data se chalti hain, is liye jo kuch aap POS par karte hain wo yahan foran nazar aata hai.</p>
<h3>Owner app</h3><p>Malik ke liye: aaj ki sales, bills, baqi udhaar, branch-by-branch hisaab aur stock ki warning — kahin se bhi. Sirf owner aur manager ke account chalte hain.</p>
<h3>Rider app aur Order Taker app</h3><p>Rider apni delivery, customer ka pata aur cash hisaab dekhta hai. Order Taker (waiter) table par hi phone se order leta hai jo seedha kitchen ko jata hai. Dono ke liye restaurant ke banaye username aur PIN se sign in hota hai; Urdu, Roman Urdu aur English teeno zabanein hain.</p>
<h3>Customer website aur order tracking</h3><p>Customer menu dekh kar order karta hai aur live track karta hai ke order kahan hai.</p>''' + \
  phones([('app-owner', 'Owner app'), ('app-rider', 'Rider app'), ('app-ordertaker', 'Order Taker app')]) + \
  phones([('web-order', 'Customer website'), ('web-track', 'Live order tracking')]) + '</section>'
src = src.replace('<section><h2>12. Internet na ho to, aur masle</h2>', apps + '<section><h2>13. Internet na ho to, aur masle</h2>', 1)
src = src.replace('<li>Internet na ho to, aur masle</li>', '<li>Phone apps aur customer website</li>\n<li>Internet na ho to, aur masle</li>', 1)

css = '''
@page { size: A4; margin: 22mm 15mm 20mm; }
@page cover { size: A4; margin: 0; }
*{box-sizing:border-box} body{font-family:'DejaVu Sans','Segoe UI',Arial,sans-serif;color:#1f2430;font-size:10.8pt;line-height:1.55}
h2{font-size:17pt;margin:0 0 10px;color:#3b0764;border-bottom:3px solid #ea580c;padding-bottom:5px}
h3{font-size:12pt;margin:14px 0 4px;color:#9a3412} p{margin:6px 0} ul,ol{margin:6px 0 6px 20px;padding:0} li{margin:3px 0}
table{border-collapse:collapse;width:100%;margin:8px 0;font-size:10pt} th,td{border:1px solid #e5e7eb;padding:5px 8px;text-align:left;vertical-align:top} th{background:#f5f0ff;color:#3b0764}
.tip{background:#fff7ed;border-left:4px solid #ea580c;padding:7px 10px;margin:10px 0;border-radius:4px}
section{page-break-before:always}
figure.shot{margin:10px 0 12px;page-break-inside:avoid;break-inside:avoid}
figure.shot img{width:100%;border:1px solid #d8c9f0;border-radius:8px;box-shadow:0 2px 8px rgba(59,7,100,.15);display:block}
figcaption{font-size:9pt;color:#6b5b86;text-align:center;margin-top:4px}
.phones{display:flex;gap:10px;justify-content:center;margin:12px 0;page-break-inside:avoid}
.phones figure{margin:0;flex:1;max-width:30%;text-align:center}
.phones img{width:100%;border:1px solid #d8c9f0;border-radius:14px;box-shadow:0 2px 8px rgba(59,7,100,.18)}
.cover{page:cover;display:flex;flex-direction:column;justify-content:center;align-items:flex-start;page-break-after:always;
  background:linear-gradient(160deg,#2e0a4f 0%,#4c1d95 55%,#ea580c 140%);color:#fff;margin:0;padding:28mm 22mm;height:296.5mm;width:210mm}
.cover img.logo{width:46mm;height:46mm;border-radius:10mm;background:#fff;padding:3mm;margin-bottom:14mm}
.cover .badge{background:#ea580c;color:#fff;padding:5px 14px;border-radius:99px;font-weight:700;font-size:10pt;letter-spacing:1px}
.cover h1{font-size:40pt;margin:12px 0 6px;letter-spacing:-1px;line-height:1.05}
.cover p{font-size:13pt;color:#e9d5ff;max-width:130mm}
.cover .by{margin-top:22mm;font-size:10.5pt;color:#fed7aa;border-top:1px solid rgba(255,255,255,.3);padding-top:6mm;width:100%}
.toc li{margin:5px 0;font-size:12pt}
'''
head_end = src.index('</style>') + len('</style>')
body_start = src.index('<div class="cover">')
cover_end = src.index('<section style="page-break-before:auto">')
cover = '''<div class="cover"><img class="logo" src="shots/logo.png" alt="Digital Target"><span class="badge">USER GUIDE</span><h1>DT POS<br>Enterprise</h1>
<p>Restaurant ke roz ke kaam ka poora rahnuma — bill, kitchen, delivery, stock, hisaab, reports aur phone apps — asli screens ke saath.</p>
<div class="by"><b>Digital Target</b> · Version 1.159 · December 2026<br>Screens ek demo restaurant ke farzi data se hain.</div></div>'''
out = '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>DT POS Enterprise — User Guide</title><style>' + css + '</style></head><body>' + cover + src[cover_end:]
(d / 'DT-POS-User-Guide.html').write_text(out)
print('html written', len(out))
