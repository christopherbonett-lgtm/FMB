// Receives a base64 document, stores the original in Vercel Blob (public), returns its URL.
// Writes require the shared passcode. Max ~4MB (Vercel request body limit).
import { put } from '@vercel/blob';

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'method_not_allowed' });
  }
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
  const pass = (body && body.passcode) || '';
  if (!process.env.SITE_PASSCODE || pass !== process.env.SITE_PASSCODE) {
    return res.status(403).json({ error: 'bad_passcode' });
  }
  const name = body && body.name;
  const dataB64 = body && body.dataB64;
  const mime = (body && body.mime) || 'application/octet-stream';
  if (!name || !dataB64) return res.status(400).json({ error: 'missing_file' });
  try {
    const buf = Buffer.from(dataB64, 'base64');
    if (buf.length > 4.3 * 1024 * 1024) return res.status(413).json({ error: 'too_large' });
    const safe = String(name).replace(/[^A-Za-z0-9._ -]/g, '_').slice(0, 120);
    // If GITHUB_TOKEN is set, store the document in the GitHub repo (documents/ folder) instead of Blob.
    if (process.env.GITHUB_TOKEN) {
      const repo = process.env.GITHUB_REPO || 'christopherbonett-lgtm/FMB';
      const path = 'documents/' + Date.now() + '-' + safe.replace(/ /g, '_');
      const gh = await fetch('https://api.github.com/repos/' + repo + '/contents/' + encodeURI(path), {
        method: 'PUT',
        headers: { Authorization: 'Bearer ' + process.env.GITHUB_TOKEN, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', 'User-Agent': 'fmb' },
        body: JSON.stringify({ message: 'Upload ' + safe, content: dataB64, branch: 'main' })
      });
      if (!gh.ok) return res.status(502).json({ error: 'github_failed' });
      const j = await gh.json();
      return res.status(200).json({ url: j.content.html_url, pathname: path });
    }
    const b = await put('uploads/' + Date.now() + '-' + safe, buf, {
      access: 'public',
      addRandomSuffix: true,
      contentType: mime
    });
    return res.status(200).json({ url: b.url, pathname: b.pathname });
  } catch (e) {
    return res.status(500).json({ error: 'upload_failed' });
  }
}
