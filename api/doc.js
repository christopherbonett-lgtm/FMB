// Serves a board document stored in the GitHub repo, at /documents/<name> (via a rewrite).
//
// Vercel serves files that are already part of a deployment directly (the filesystem wins
// over rewrites), so this only runs for documents uploaded since the last deployment and
// for large documents stored in parts (documents/<name>.parts.json + documents/parts/<name>/).
// Responses are cached on Vercel's CDN: document names are unique and never change.
//
// Env: GITHUB_TOKEN (contents: read), GITHUB_REPO (default christopherbonett-lgtm/FMB),
// GITHUB_BRANCH (default main).

const TYPES = {
  pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', heic: 'image/heic', txt: 'text/plain; charset=utf-8', csv: 'text/csv; charset=utf-8',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  msg: 'application/vnd.ms-outlook', zip: 'application/zip'
};
const mimeOf = n => TYPES[(String(n).split('.').pop() || '').toLowerCase()] || 'application/octet-stream';

async function pipe(body, res) {
  if (!body) return;
  for await (const chunk of body) res.write(chunk);
}

function fail(res, code, error) {
  res.setHeader('Cache-Control', 'no-store');
  return res.status(code).json({ error });
}

export default async function handler(req, res) {
  const f = String((req.query && req.query.f) || '');
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(f) || f.includes('..')) return fail(res, 400, 'bad_name');
  const tok = process.env.GITHUB_TOKEN || '';
  const repo = process.env.GITHUB_REPO || 'christopherbonett-lgtm/FMB';
  const branch = process.env.GITHUB_BRANCH || 'main';
  if (!tok) return fail(res, 404, 'not_found');

  const hdrs = { Authorization: 'Bearer ' + tok, Accept: 'application/vnd.github.raw', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'fmb-board' };
  const raw = p => fetch('https://api.github.com/repos/' + repo + '/contents/' + p + '?ref=' + encodeURIComponent(branch), { headers: hdrs });
  const start = (type, name) => {
    res.statusCode = 200;
    res.setHeader('Content-Type', type);
    res.setHeader('Content-Disposition', 'inline; filename="' + name.replace(/"/g, '') + '"');
    res.setHeader('Cache-Control', 'public, max-age=3600, s-maxage=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
  };

  try {
    const r = await raw('documents/' + f);
    if (r.ok) { start(mimeOf(f), f); await pipe(r.body, res); return res.end(); }
    if (r.status !== 404) return fail(res, 502, 'upstream_' + r.status);

    const m = await raw('documents/' + f + '.parts.json');
    if (!m.ok) return fail(res, m.status === 404 ? 404 : 502, m.status === 404 ? 'not_found' : 'upstream_' + m.status);
    const man = JSON.parse(await m.text());
    const parts = Array.isArray(man.parts) ? man.parts : [];
    if (!parts.length || !parts.every(s => /^[0-9a-f]{40}$/.test(String(s)))) return fail(res, 502, 'bad_manifest');

    // Fetch the first part before sending headers, so a broken document returns an error, not a truncated file.
    const blob = sha => fetch('https://api.github.com/repos/' + repo + '/git/blobs/' + sha, { headers: hdrs });
    const first = await blob(parts[0]);
    if (!first.ok) return fail(res, 502, 'part_' + first.status);
    start(man.mime || mimeOf(f), f);
    await pipe(first.body, res);
    for (let i = 1; i < parts.length; i++) {
      const p = await blob(parts[i]);
      if (!p.ok) throw new Error('part ' + (i + 1) + ' ' + p.status);
      await pipe(p.body, res);
    }
    return res.end();
  } catch (e) {
    if (!res.headersSent) return fail(res, 502, 'read_failed');
    return res.end();
  }
}
