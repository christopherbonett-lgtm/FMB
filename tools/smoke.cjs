// Loads index.html with the data API stubbed and checks the board and Plant Utilisation page.
//   node tools/smoke.cjs [screenshot folder]
const { execSync } = require('child_process'), fs = require('fs'), path = require('path');
let pw; try { pw = require('playwright'); } catch { pw = require(path.join(execSync('npm root -g').toString().trim(), 'playwright')); }
(async () => {
  const file = path.join(__dirname, '..', 'index.html'), html = fs.readFileSync(file, 'utf8'), shots = process.argv[2], fails = [];
  const n = JSON.parse(/^const DATA=(.*?);?$/m.exec(html)[1]).A.length;
  const b = await pw.chromium.launch();
  for (const width of [1366, 390]) {
    const p = await b.newPage({ viewport: { width, height: 900 } }), errs = [];
    p.on('pageerror', e => errs.push(e.message));
    await p.route('**/*', r => { const u = new URL(r.request().url());
      if (u.host !== 'board.test') return r.abort();
      if (u.pathname.startsWith('/api/')) return r.fulfill({ json: {} });
      return u.pathname === '/' ? r.fulfill({ contentType: 'text/html; charset=utf-8', body: html }) : r.fulfill({ status: 404, body: '' }); });
    await p.addInitScript(() => localStorage.setItem('flanco-maint-login', 'smoke-test')); // local stubbed copy only
    await p.goto('http://board.test/', { waitUntil: 'load' }); await p.waitForTimeout(1500);
    const go = async h => { await p.evaluate(h => { location.hash = h; }, h); await p.waitForTimeout(700); };
    const wide = () => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    await go('assets'); const rows = await p.evaluate(() => document.querySelectorAll('tbody tr').length); const w1 = await wide();
    await go('util'); const txt = await p.evaluate(() => document.body.innerText), w2 = await wide();
    if (shots) await p.screenshot({ path: path.join(shots, `util-${width}.png`), fullPage: true });
    if (rows < 150) fails.push(`${width}px: only ${rows} asset rows`);
    if (!/Utilisation by month/i.test(txt)) fails.push(`${width}px: Plant Utilisation did not render`);
    if (/NaN|undefined/.test(txt)) fails.push(`${width}px: NaN/undefined shown`);
    if (errs.length) fails.push(`${width}px: page errors ${errs.join(' | ')}`);
    if (w1 > 0 || w2 > 0) fails.push(`${width}px: horizontal scroll ${w1}/${w2}`);
    console.log(`${width}px: ${rows} asset rows (${n} in data), errors ${errs.length}, overflow ${w1}/${w2}`);
    if (width === 1366) console.log((txt.match(/[^\n]*\n(Utilisation \(register months\)|Plant days charged|Hire value charged)/gi) || []).join(' ; ').replace(/\n/g, ' '));
  }
  await b.close();
  if (fails.length) { console.error('SMOKE FAILED\n  ' + fails.join('\n  ')); process.exit(1); }
  console.log('Smoke test passed');
})();
