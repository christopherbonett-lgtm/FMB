// Stores an uploaded document and returns a link the board can open.
//
// Primary store: the GitHub repo. Each file is committed to documents/<timestamp>-<name>
// and opened at /documents/<timestamp>-<name>. Files already in a deployment are served
// directly by Vercel; newer ones (and large ones) are served by api/doc.js.
//
// Small files (up to ~3 MB) arrive in one request: { passcode, name, mime, dataB64 }.
// Larger files arrive in parts so no request exceeds Vercel's request-body limit:
//   { passcode, op: 'blob', dataB64 }                       -> { sha }   (once per part)
//   { passcode, op: 'commit', name, mime, size, parts: [] } -> { url }   (one commit)
// Parts are kept under documents/parts/<name>/ with a manifest documents/<name>.parts.json.
//
// Fallback (single-request uploads only): Supabase Storage bucket fmb-docs, so an upload
// still succeeds if GitHub is unavailable.
//
// Env: SITE_PASSCODE, GITHUB_TOKEN (contents: write), GITHUB_REPO (default
// christopherbonett-lgtm/FMB), GITHUB_BRANCH (default main), SUPABASE_URL, SUPABASE_ANON_KEY.

const BUCKET = 'fmb-docs';
const MAX_PARTS = 400; // 400 parts x 3 MB = 1.2 GB per document

function cfg() {
  return {
    pass: process.env.SITE_PASSCODE || '',
    ghToken: process.env.GITHUB_TOKEN || '',
    ghRepo: process.env.GITHUB_REPO || 'christopherbonett-lgtm/FMB',
    ghBranch: process.env.GITHUB_BRANCH || 'main',
    sbUrl: (process.env.SUPABASE_URL || '').replace(/\/+$/, ''),
    sbKey: process.env.SUPABASE_ANON_KEY || ''
  };
}

// Documents are served from the board's own domain, so only file types that cannot run script
// keep their extension. Anything else (html, svg, js, xml, ...) gets ".bin" and downloads
// instead of opening in the browser.
const SAFE_EXT = new Set(['pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'heif', 'bmp', 'tif', 'tiff', 'txt', 'csv',
  'doc', 'docx', 'xls', 'xlsx', 'xlsm', 'ppt', 'pptx', 'rtf', 'odt', 'ods', 'msg', 'eml', 'zip', 'dwg', 'dxf']);

export function docName(name) {
  let safe = String(name || 'file').replace(/[^A-Za-z0-9._ -]/g, '_').replace(/ /g, '_').slice(0, 120);
  const ext = safe.includes('.') ? safe.split('.').pop().toLowerCase() : '';
  if (!SAFE_EXT.has(ext)) safe += '.bin';
  return Date.now() + '-' + safe;
}

async function gh(c, path, opts) {
  const r = await fetch('https://api.github.com/repos/' + c.ghRepo + path, Object.assign({}, opts, {
    headers: {
      Authorization: 'Bearer ' + c.ghToken,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'fmb-board',
      'Content-Type': 'application/json'
    }
  }));
  const text = await r.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (e) { json = null; }
  return { ok: r.ok, status: r.status, json, text };
}

export async function ghBlob(c, dataB64) {
  const r = await gh(c, '/git/blobs', { method: 'POST', body: JSON.stringify({ content: dataB64, encoding: 'base64' }) });
  if (!r.ok || !r.json || !r.json.sha) throw new Error('blob ' + r.status + ' ' + String(r.text).slice(0, 120));
  return r.json.sha;
}

// Adds files (already stored as blobs) to the branch in a single commit.
// Retries if someone else committed in between (the branch moved).
export async function commitFiles(c, files, message) {
  let last = '';
  for (let attempt = 0; attempt < 4; attempt++) {
    const ref = await gh(c, '/git/ref/heads/' + c.ghBranch, { method: 'GET' });
    if (!ref.ok) throw new Error('ref ' + ref.status);
    const head = ref.json.object.sha;
    const cm = await gh(c, '/git/commits/' + head, { method: 'GET' });
    if (!cm.ok) throw new Error('commit ' + cm.status);
    const tree = await gh(c, '/git/trees', {
      method: 'POST',
      body: JSON.stringify({ base_tree: cm.json.tree.sha, tree: files.map(f => ({ path: f.path, mode: '100644', type: 'blob', sha: f.sha })) })
    });
    if (!tree.ok) throw new Error('tree ' + tree.status + ' ' + String(tree.text).slice(0, 120));
    const nc = await gh(c, '/git/commits', { method: 'POST', body: JSON.stringify({ message, tree: tree.json.sha, parents: [head] }) });
    if (!nc.ok) throw new Error('new commit ' + nc.status);
    const up = await gh(c, '/git/refs/heads/' + c.ghBranch, { method: 'PATCH', body: JSON.stringify({ sha: nc.json.sha, force: false }) });
    if (up.ok) return nc.json.sha;
    last = 'ref update ' + up.status;
    if (up.status !== 422 && up.status !== 409) break;
    await new Promise(r => setTimeout(r, 250 * (attempt + 1)));
  }
  throw new Error(last || 'commit failed');
}

function linkFor(req, name) {
  const h = (req.headers && (req.headers['x-forwarded-host'] || req.headers.host)) || 'fmb-xi.vercel.app';
  return 'https://' + h + '/documents/' + encodeURIComponent(name);
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ error: 'method_not_allowed' }); }
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
  body = body || {};
  const c = cfg();
  if (!c.pass || body.passcode !== c.pass) return res.status(403).json({ error: 'bad_passcode' });
  const op = body.op || 'file';

  try {
    // ---- large files: one part ----
    if (op === 'blob') {
      if (!c.ghToken) return res.status(503).json({ error: 'github_not_configured' });
      if (typeof body.dataB64 !== 'string' || !body.dataB64) return res.status(400).json({ error: 'missing_part' });
      return res.status(200).json({ sha: await ghBlob(c, body.dataB64) });
    }

    // ---- large files: join the parts into one document ----
    if (op === 'commit') {
      if (!c.ghToken) return res.status(503).json({ error: 'github_not_configured' });
      const parts = Array.isArray(body.parts) ? body.parts : [];
      if (!body.name || !parts.length || parts.length > MAX_PARTS || !parts.every(s => /^[0-9a-f]{40}$/.test(String(s)))) {
        return res.status(400).json({ error: 'bad_parts' });
      }
      const name = docName(body.name);
      const manifest = { name, original: String(body.name).slice(0, 200), mime: String(body.mime || 'application/octet-stream'), size: +body.size || null, parts };
      const mSha = await ghBlob(c, Buffer.from(JSON.stringify(manifest)).toString('base64'));
      const files = parts.map((sha, i) => ({ path: 'documents/parts/' + name + '/' + String(i + 1).padStart(4, '0'), sha }));
      files.push({ path: 'documents/' + name + '.parts.json', sha: mSha });
      await commitFiles(c, files, 'docs: upload ' + name + ' (' + parts.length + ' parts)');
      return res.status(200).json({ url: linkFor(req, name), pathname: name, store: 'github', parts: parts.length });
    }

    // ---- small files: one request ----
    const dataB64 = body.dataB64, mime = body.mime || 'application/octet-stream';
    if (!body.name || !dataB64) return res.status(400).json({ error: 'missing_file' });
    const name = docName(body.name);
    let ghErr = '';
    if (c.ghToken) {
      try {
        const sha = await ghBlob(c, dataB64);
        await commitFiles(c, [{ path: 'documents/' + name, sha }], 'docs: upload ' + name);
        return res.status(200).json({ url: linkFor(req, name), pathname: name, store: 'github' });
      } catch (e) { ghErr = String(e.message || e).slice(0, 160); }
    }

    // Fallback: Supabase Storage
    if (!c.sbUrl || !c.sbKey) return res.status(503).json({ error: 'storage_not_configured', detail: ghErr || 'Set GITHUB_TOKEN or SUPABASE_URL/SUPABASE_ANON_KEY.' });
    const up = await fetch(c.sbUrl + '/storage/v1/object/' + BUCKET + '/' + encodeURIComponent(name), {
      method: 'POST',
      headers: { apikey: c.sbKey, Authorization: 'Bearer ' + c.sbKey, 'Content-Type': mime, 'x-upsert': 'true', 'Cache-Control': '3600' },
      body: Buffer.from(dataB64, 'base64')
    });
    if (!up.ok) return res.status(502).json({ error: 'storage_failed', detail: (ghErr ? 'github: ' + ghErr + ' · ' : '') + (await up.text()).slice(0, 160) });
    return res.status(200).json({ url: c.sbUrl + '/storage/v1/object/public/' + BUCKET + '/' + encodeURIComponent(name), pathname: name, store: 'supabase', note: ghErr ? 'github failed: ' + ghErr : '' });
  } catch (e) {
    return res.status(500).json({ error: 'upload_failed', detail: String(e.message || e).slice(0, 160) });
  }
}
