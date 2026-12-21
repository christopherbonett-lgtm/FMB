// ONE-OFF (remove after use): copies board documents stored in the Supabase bucket into the
// GitHub repo (documents/) and points their records at the GitHub copy.
//   GET /api/migrate-docs?dry=1            -> report what would move; changes nothing
//   GET /api/migrate-docs?run=<RUN_TOKEN>  -> copy, verify, then re-point records
// Each file is downloaded, stored as a GitHub blob, and kept only if GitHub's blob hash matches
// the hash of the downloaded bytes. All verified files go in one commit, then their records are
// updated in one write. Supabase files are left in place, so old links keep working.
// Safe to repeat: records already pointing at /documents/ are skipped.

import { createHash } from 'node:crypto';
import { ghBlob, commitFiles } from './upload.js';
import { readAll, upsert } from './data.js';

const RUN_TOKEN = '7d5b22d127aab0f619e6c9d6';
const SAFE_EXT = new Set(['pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'heif', 'bmp', 'tif', 'tiff', 'txt', 'csv',
  'doc', 'docx', 'xls', 'xlsx', 'xlsm', 'ppt', 'pptx', 'rtf', 'odt', 'ods', 'msg', 'eml', 'zip', 'dwg', 'dxf']);

export const gitBlobSha = buf => createHash('sha1').update(Buffer.concat([Buffer.from('blob ' + buf.length + '\0'), buf])).digest('hex');

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const q = req.query || {};
  const dry = q.dry === '1', run = q.run === RUN_TOKEN;
  if (!dry && !run) return res.status(404).json({ error: 'not_found' });

  const sb = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const c = {
    ghToken: process.env.GITHUB_TOKEN || '', ghRepo: process.env.GITHUB_REPO || 'christopherbonett-lgtm/FMB',
    ghBranch: process.env.GITHUB_BRANCH || 'main'
  };
  const site = (process.env.PUBLIC_BASE_URL || 'https://fmb-xi.vercel.app').replace(/\/+$/, '');
  if (!sb || !c.ghToken) return res.status(503).json({ error: 'not_configured' });
  const PUB = sb + '/storage/v1/object/public/fmb-docs/';

  try {
    const state = await readAll();
    const todo = [], skipped = [];
    for (const [key, val] of Object.entries(state)) {
      if (!key.startsWith('up/') || !val || typeof val.url !== 'string' || !val.url.startsWith(PUB)) continue;
      const path = decodeURIComponent(val.url.slice(PUB.length));
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(path)) { skipped.push({ key, path, why: 'unexpected name' }); continue; }
      const ext = path.includes('.') ? path.split('.').pop().toLowerCase() : '';
      todo.push({ key, val, path, name: SAFE_EXT.has(ext) ? path : path + '.bin' });
    }
    const limit = Math.max(1, Math.min(200, +q.limit || 200));
    const batch = todo.slice(0, limit);

    if (dry) {
      const items = [];
      for (const t of batch) {
        const h = await fetch(PUB + encodeURIComponent(t.path), { method: 'HEAD' });
        items.push({ key: t.key, from: t.path, to: 'documents/' + t.name, bytes: +(h.headers.get('content-length') || 0), reachable: h.ok });
      }
      return res.status(200).json({ mode: 'dry', toMove: todo.length, inThisBatch: items.length, totalBytes: items.reduce((a, b) => a + b.bytes, 0), unreachable: items.filter(i => !i.reachable).length, skipped, items });
    }

    // 1) copy + verify
    const ok = [], failed = [];
    for (const t of batch) {
      try {
        const r = await fetch(PUB + encodeURIComponent(t.path));
        if (!r.ok) throw new Error('download ' + r.status);
        const buf = Buffer.from(await r.arrayBuffer());
        const want = gitBlobSha(buf);
        const got = await ghBlob(c, buf.toString('base64'));
        if (got !== want) throw new Error('hash mismatch');
        ok.push(Object.assign({}, t, { sha: got, bytes: buf.length }));
      } catch (e) { failed.push({ key: t.key, from: t.path, error: String(e.message || e).slice(0, 120) }); }
    }
    // 2) one commit with every verified file
    let commit = '';
    if (ok.length) commit = await commitFiles(c, ok.map(f => ({ path: 'documents/' + f.name, sha: f.sha })), 'docs: move ' + ok.length + ' document(s) from Supabase storage into the repo');
    // 3) re-point records (one write; also bumps the board revision so open boards refresh)
    if (ok.length) await upsert(ok.map(f => ({ key: f.key, val: Object.assign({}, f.val, { url: site + '/documents/' + encodeURIComponent(f.name) }) })));
    return res.status(200).json({
      mode: 'run', moved: ok.length, failed: failed.length, remaining: todo.length - batch.length, commit,
      totalBytes: ok.reduce((a, b) => a + b.bytes, 0), skipped, failures: failed,
      items: ok.map(f => ({ key: f.key, from: f.path, to: 'documents/' + f.name, bytes: f.bytes }))
    });
  } catch (e) {
    return res.status(500).json({ error: 'migrate_failed', detail: String(e.message || e).slice(0, 200) });
  }
}
