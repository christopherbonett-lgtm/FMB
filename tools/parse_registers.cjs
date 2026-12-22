// Parses the plant allocation registers (tab-separated text exported from Box).
// Returns one record per plant row: {src, month, id, asset, desc, rate, al:[[job,days,value]], days, value}
// src: K = Kalgoorlie plant (FKPL register, first block)
//      B = Perth plant on Kalgoorlie jobs (FKPL register, "Items in Blue are PERTH assets")
//      P = Perth register (FPL)
const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

// Cells can hold line breaks (comments, two job codes), so a sheet row can span
// several text lines. Real rows always start with a tab; anything else continues
// the last cell of the row above.
function logicalRows(text) {
  const sheets = []; let cur = null;
  for (const line of text.split(/\r?\n/)) {
    const k = /^([A-Z][a-z]{2})[ -]?(\d{2})$/.exec(line), p = /^(\d{2})(\d{2})$/.exec(line);
    let month = null;
    if (k && MON[k[1].toLowerCase()]) month = `20${k[2]}-${String(MON[k[1].toLowerCase()]).padStart(2, '0')}`;
    else if (p && +p[1] >= 24 && +p[2] >= 1 && +p[2] <= 12) month = `20${p[1]}-${p[2]}`;
    if (month) { cur = { name: line, month, rows: [], width: 0 }; sheets.push(cur); continue; }
    if (!cur) continue;
    const prev = cur.rows[cur.rows.length - 1], cells = line.split('\t');
    // A comment ending in a line break leaves the rest of its row starting with a tab.
    const tail = prev && cur.width && prev.length < cur.width && prev[prev.length - 1].includes('\n') && !cells.slice(1, 4).some(c => c.trim());
    if (line.startsWith('\t') && !tail) {
      cur.rows.push(cells);
      const td = cells.findIndex(c => /^total days for month/i.test(c.trim()));
      if (td > 0) cur.width = td + 2;
    } else if (cur.rows.length) {
      const row = cur.rows[cur.rows.length - 1], parts = line.split('\t');
      row[row.length - 1] += '\n' + parts[0];
      row.push(...parts.slice(1));
    }
  }
  return sheets;
}
const first = c => String(c || '').split('\n')[0].trim();
function num(c) {
  const s = first(c).replace(/[$,\s]/g, '');
  const m = /^(-?\d+(?:\.\d+)?)$/.exec(s);
  return m ? +m[1] : 0;           // "$   -", "$   - 0" (Excel's zero) and blanks are 0
}
const val = c => (/^\$?\s*-\s*0?$/.test(first(c)) ? 0 : num(c));
const CODE = /K?\d{4}-\d{3}/;
const code = c => { const m = CODE.exec(String(c || '')); return m ? m[0] : ''; };

function parse(text, reg) {
  const out = [], checks = [];
  for (const sh of logicalRows(text)) {
    let H = null, block = 0, sum = null;
    const queue = sh.rows.slice();
    while (queue.length) {
      const r = queue.shift();
      if (H) {                     // a comment in a row's last cell can glue the next row onto it
        for (let i = H.desc + 1; i + H.rate + 2 < r.length; i++) {
          const d = first(r[i + H.desc]);
          if (/[A-Za-z]{3}/.test(d) && /^\$\s*[\d,]+$/.test(first(r[i + H.rate])) && (i > H.td || !first(r[H.desc]))) {
            queue.unshift(['', ...r.slice(i + 1)]); r.length = i + 1; break;
          }
        }
      }
      const w = H ? H.td + 2 : 0;
      if (H && r.length > w + 2 && !/^\d+(\.\d+)?$/.test(first(r[H.td])) && r.some(c => c.includes('\n')) && /^\$/.test(first(r[r.length - 1])) && first(r[H.desc])) {
        // Notes with their own tabs landed inside the row: the real cells are the last ones.
        r.splice(H.rate + 1, r.length - w);
      }
      const up = r.map(c => first(c).toUpperCase());
      const td = up.indexOf('TOTAL DAYS FOR MONTH');
      if (td > 0) {
        block++;
        const rate = up.findIndex(c => c === 'PRICE PER DAY' || c === 'DAILY RATE');
        const desc = up.findIndex(c => c === 'EQUIPMENT NUMBER' || c === 'DESCRIPTION');
        const plant = up.findIndex(c => c === 'PLANT ID' || c === 'PLANT NO');
        const asset = up.indexOf('ASSET NO');
        H = { rate, desc, plant, asset, td, codes: r.map(code), names: r.map(first), need: true };
        sum = { value: 0 };
        continue;
      }
      if (!H) continue;
      if (H.need) {                // the row under the header carries the job codes
        H.need = false;
        if (r.slice(H.rate + 1, H.td).some(c => code(c)) && !first(r[H.desc])) {
          for (let c = H.rate + 1; c < H.td; c += 2) if (code(r[c])) H.codes[c] = code(r[c]);
          continue;
        }
        if (!first(r[H.desc])) continue;
      }
      const src = reg === 'P' ? 'P' : block === 1 ? 'K' : 'B';
      const desc = first(r[H.desc]);
      const isTotal = /^total charge/i.test(desc) || (!desc && !first(r[H.plant]) && r.slice(H.rate + 1, H.td).some(c => /\$/.test(c)));
      if (isTotal) {
        const printed = val(r[H.td + 1]) || val(r[H.td]) || r.map(val).filter(Boolean).pop() || 0;
        checks.push({ kind: 'sheet', src, month: sh.month, printed, got: Math.round(sum.value) });
        H = null; continue;
      }
      if (!desc || /^items in blue/i.test(desc)) continue;
      const rec = { src, month: sh.month, id: first(r[H.plant]), asset: H.asset > 0 ? first(r[H.asset]) : '', desc, rate: num(r[H.rate]), al: [], days: 0, value: 0 };
      for (let c = H.rate + 1; c < H.td; c += 2) {
        const d = num(r[c]), v = val(r[c + 1]);
        if (!d && !v) continue;
        rec.days += d; rec.value += v;
        rec.al.push([H.codes[c] || '', d, v, H.names[c]]);
      }
      sum.value += rec.value;
      const pd = first(r[H.td]);
      if (pd !== '' && num(pd) !== rec.days) checks.push({ kind: 'row', src, month: sh.month, id: rec.id || desc, printed: num(pd), got: rec.days });
      out.push(rec);
    }
  }
  return { rows: out, checks };
}
module.exports = { parse, logicalRows };
