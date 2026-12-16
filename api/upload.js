// Receives a base64 document and returns a PUBLIC URL anyone with the board link can view/download.
// Primary store: Vercel Blob (public, instant). If GITHUB_TOKEN is set, also archive a copy in the
// repo's documents/ folder (best-effort), but the returned URL is always the public Blob URL.
import { put } from '@vercel/blob';

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ error: 'method_not_allowed' }); }
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
  const pass = (body && body.passcode) || '';
  if (!process.env.SITE_PASSCODE || pass !== process.env.SITE_PASSCODE) return res.status(403).json({ error: 'bad_passcode' });
  const name = body && body.name, dataB64 = body && body.dataB64, mime = (body && body.mime) || 'application/octet-stream';
  if (!name || !dataB64) return res.status(400).json({ error: 'missing_file' });
  try {
    const buf = Buffer.from(dataB64, 'base64');
    if (buf.length > 4.3 * 1024 * 1024) return res.status(413).json({ error: 'too_large' });
    const safe = String(name).replace(/[^A-Za-z0-9._ -]/g, '_').slice(0, 120);
    // Public Blob — the URL works for anyone, no login, no redeploy needed.
    const b = await put('uploads/' + Date.now() + '-' + safe, buf, { access: 'public', addRandomSuffix: true, contentType: mime });
    // Best-effort archive copy into the repo (does not affect the returned URL).
    if (process.env.GITHUB_TOKEN) {
      const repo = process.env.GITHUB_REPO || 'christopherbonett-lgtm/FMB';
      const path = 'documents/' + Date.now() + '-' + safe.replace(/ /g, '_');
      try {
        await fetch('https://api.github.com/repos/' + repo + '/contents/' + encodeURI(path), {
          method: 'PUT',
          headers: { Authorization: 'Bearer ' + process.env.GITHUB_TOKEN, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', 'User-Agent': 'fmb' },
          body: JSON.stringify({ message: 'Archive ' + safe, content: dataB64 })
        });
      } catch (e) { /* archive is best-effort */ }
    }
    return res.status(200).json({ url: b.url, pathname: b.pathname });
  } catch (e) { return res.status(500).json({ error: 'upload_failed' }); }
}
