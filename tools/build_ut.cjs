// Rebuilds the Plant Utilisation data (const UT) in index.html from the allocation registers.
//   node tools/build_ut.cjs <registers folder> [--write] [--today=YYYY-MM-DD]
// The folder holds kal_2025-26.tsv, kal_2026-27.tsv, perth_2026-27.tsv (and later years),
// each being the text Box returns for that register. Exits 1 if any gate fails; index.html is
// only written with --write and only when every gate passes.
const fs = require('fs'), path = require('path');
const { parse } = require('./parse_registers.cjs');
const dir = process.argv[2], write = process.argv.includes('--write');
const arg = n => (process.argv.find(a => a.startsWith('--' + n + '=')) || '').split('=')[1];
const today = arg('today') || new Date(Date.now() + 8 * 36e5).toISOString().slice(0, 10); // Perth date
const HTML = path.join(__dirname, '..', 'index.html'), MAP = path.join(__dirname, 'plant_map.json');

const html = fs.readFileSync(HTML, 'utf8');
const lineOf = n => { const m = new RegExp('^const ' + n + '=(.*?);?$', 'm').exec(html); if (!m) throw new Error(n + ' not found'); return m; };
const old = JSON.parse(lineOf('UT')[1]);
const map = JSON.parse(fs.readFileSync(MAP, 'utf8'));

// The Perth register counts from Jul 2026. Before that the board holds Perth plant only where
// the Kalgoorlie register charged it, so earlier Perth registers are not read.
const PERTH_FROM = '2026-07';
const rows = [], checks = [];
for (const f of fs.readdirSync(dir).filter(f => /^(kal|perth)_.*\.tsv$/.test(f)).sort()) {
  const x = parse(fs.readFileSync(path.join(dir, f), 'utf8'), f.startsWith('perth') ? 'P' : 'K');
  rows.push(...x.rows); checks.push(...x.checks);
}
// Next month's sheet starts as a copy of the last one, so only completed months count.
const use = r => r.month < today.slice(0, 7) && (r.src !== 'P' || r.month >= PERTH_FROM);
const live = rows.filter(use);
const dim = m => new Date(+m.slice(0, 4), +m.slice(5), 0).getDate();
const sum = (a, f) => a.reduce((s, r) => s + f(r), 0);

function plantId(r) {
  const ag = /\((AG\d+)\)/.exec(r.id);           // "T10 (AG06)" is AG06 on the asset roster
  if (ag) return ag[1];
  const id = r.id === '?' ? '' : r.id;
  return map.alias[id] || id || (/^(PE|MV)\d/.test(r.asset) ? r.asset : r.desc.replace(/ From .*| \(.*/, '').trim());
}
const catOf = (id, r) => /container/i.test(r.desc) ? 'Other' : (map.plants[id] && map.plants[id].cat) || map.prefix[(/^[A-Z]+/.exec(id) || [''])[0]] || 'Other';

const as = new Map(), al = new Map(), jobs = { ...old.jobs };
for (const r of live) {
  const id = plantId(r), known = map.plants[id], numbered = r.src !== 'P' || known;
  if (!r.days && !r.value && (!numbered || !r.id || r.id === '?')) continue;   // idle and unnumbered
  const k = r.month + '|' + id;
  if (!as.has(k)) as.set(k, [r.month, id, dim(r.month), r.rate || (known && known.rate) || 0, 0, 0, catOf(id, r), r.src === 'K' ? 'Kalgoorlie' : 'Perth', (known && known.desc) || r.desc]);
  const a = as.get(k); a[4] += r.days; a[5] += r.value;
  for (const [job, d, v, name] of r.al) {
    const j = k + '|' + job;
    if (!al.has(j)) al.set(j, [r.month, id, job, 0, 0]);
    const x = al.get(j); x[3] += d; x[4] += v;
    if (!jobs[job]) { const n = String(name || '').replace(/K?\d{4}-\d{3}.*/, '').replace(/\s+/g, ' ').trim(); jobs[job] = [n, n || job]; }
  }
}
const next = { as: [...as.values()].sort((a, b) => a[0].localeCompare(b[0])), al: [...al.values()], jobs };

// ---- gates ----
const fails = [], notes = [], gate = (ok, m) => { if (!ok) fails.push(m); };
const latest = f => next.as.filter(r => f(r)).map(r => r[0]).sort().pop();
const kalTo = latest(r => r[7] === 'Kalgoorlie'), perthTo = [...new Set(live.filter(r => r.src === 'P').map(r => r.month))].sort().pop();
// Every sheet must add up to the total printed on it, and every row to its own day count.
const used = c => c.month < today.slice(0, 7) && (c.src !== 'P' || c.month >= PERTH_FROM);
for (const c of checks.filter(used)) gate(Math.abs(c.printed - c.got) <= 1, `${c.month} ${c.src} ${c.kind} ${c.id || ''}: register says ${c.printed}, parsed ${c.got}`);
for (const m of new Set(live.map(r => r.month))) for (const s of ['K', 'B', ...(m >= PERTH_FROM ? ['P'] : [])])
  if (live.some(r => r.month === m && r.src === s)) gate(checks.some(c => c.kind === 'sheet' && c.month === m && c.src === s), `${m} ${s}: no printed total found to check against`);
  else if (s !== 'B' && (s === 'P' ? m <= perthTo : m <= kalTo)) gate(false, `${m} ${s}: register sheet missing`);
gate(live.every(r => r.al.every(a => a[0])), 'hire charged under a column with no job number');
gate(sum(next.al, r => r[3]) === sum(live, r => r.days), 'days lost between register and board');
// +/-40% against the live board, comparing the same registers on both sides: a month where the
// board had no Kalgoorlie sheet yet is compared on the Perth register alone.
const table = [];
for (const m of [...new Set(old.as.map(r => r[0]))].sort()) {
  const o = old.as.filter(r => r[0] === m), hadKal = o.some(r => r[7] === 'Kalgoorlie');
  const n = live.filter(r => r.month === m && (hadKal || r.src === 'P'));
  const od = sum(o, r => r[4]), ov = sum(o, r => r[5]), nd = sum(n, r => r.days), nv = sum(n, r => r.value);
  const pd = (nd / od - 1) * 100, pv = (nv / ov - 1) * 100;
  gate(nd > 0 && Math.abs(pd) <= 40 && Math.abs(pv) <= 40, `${m}: days ${od}->${nd}, value ${ov}->${nv} is outside +/-40%`);
  const shown = sum(old.al.filter(r => r[0] === m), r => r[3]), now = sum(next.al.filter(r => r[0] === m), r => r[3]);
  table.push(`${m}  shown ${shown} -> ${now} days  $${Math.round(sum(old.al.filter(r => r[0] === m), r => r[4]))} -> $${Math.round(sum(next.al.filter(r => r[0] === m), r => r[4]))}` + (hadKal ? '' : '  (Kalgoorlie register newly added)'));
}
for (const m of new Set(next.as.map(r => r[0]))) if (!old.as.some(r => r[0] === m)) table.push(`${m}  new month: ${sum(next.al.filter(r => r[0] === m), r => r[3])} days`);
for (const r of next.as) if (r[0] >= PERTH_FROM && r[4] > r[2] + 1) notes.push(`${r[0]} ${r[1]} is charged ${r[4]} days in a ${r[2]}-day month: ` + next.al.filter(a => a[0] === r[0] && a[1] === r[1]).map(a => `${a[2]} ${a[3]}d`).join(', '));

console.log(table.join('\n'));
console.log(`Registers: Kalgoorlie to ${kalTo}, Perth to ${perthTo}`);
if (notes.length) console.log('Worth checking in the registers:\n  ' + notes.join('\n  '));
if (fails.length) { console.error('GATE FAILED\n  ' + fails.join('\n  ')); process.exit(1); }
console.log('All gates passed');
if (write) {
  let out = html.replace(/^const UT=.*$/m, () => 'const UT=' + JSON.stringify(next) + ';');
  out = out.replace(/const UTREG='[\d-]+',UTPER='[\d-]+';/, `const UTREG='${kalTo}',UTPER='${perthTo}';`);
  if (out === html) console.log('No change to index.html'); else { fs.writeFileSync(HTML, out); console.log('index.html updated'); }
}
