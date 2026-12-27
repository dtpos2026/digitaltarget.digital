import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
const d = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'user-guide');
const logo = 'data:image/png;base64,' + readFileSync(join(d, 'shots', 'logo.png')).toString('base64');
const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium', args: ['--no-sandbox'] });
const p = await b.newPage();
await p.goto(pathToFileURL(join(d, 'DT-POS-User-Guide.html')).href, { waitUntil: 'load' });
await p.pdf({ path: join(d, 'DT-POS-User-Guide.pdf'), format: 'A4', printBackground: true, displayHeaderFooter: true,
  margin: { top: '22mm', bottom: '20mm', left: '15mm', right: '15mm' },
  headerTemplate: `<div style="width:100%;font-size:8px;padding:0 15mm;display:flex;justify-content:space-between;align-items:center;color:#6b5b86;font-family:Arial"><span style="display:flex;align-items:center;gap:6px"><img src="${logo}" style="height:16px;width:16px;border-radius:4px"><b style="color:#3b0764">Digital Target</b></span><span>DT POS Enterprise — User Guide</span></div>`,
  footerTemplate: `<div style="width:100%;font-size:8px;padding:0 15mm;display:flex;justify-content:space-between;color:#6b5b86;font-family:Arial"><span>© Digital Target · digitaltarget.digital</span><span>Page <span class="pageNumber"></span> / <span class="totalPages"></span></span></div>` });
await b.close();
