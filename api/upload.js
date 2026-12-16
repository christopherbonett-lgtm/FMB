// Stores an uploaded document in a public Supabase Storage bucket and returns a public URL.
// The file is viewable/downloadable immediately (no redeploy needed).
// Env: SUPABASE_URL, SUPABASE_ANON_KEY, SITE_PASSCODE.  Bucket: fmb-docs (public).
const URL = process.env.SUPABASE_URL || '';
const KEY = process.env.SUPABASE_ANON_KEY || '';
const BUCKET = 'fmb-docs';

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ error: 'method_not_allowed' }); }
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
  if (!process.env.SITE_PASSCODE || (body && body.passcode) !== process.env.SITE_PASSCODE) return res.status(403).json({ error: 'bad_passcode' });
  const name = body && body.name, dataB64 = body && body.dataB64, mime = (body && body.mime) || 'application/octet-stream';
  if (!name || !dataB64) return res.status(400).json({ error: 'missing_file' });
  if (!URL || !KEY) return res.status(503).json({ error: 'storage_not_configured', detail: 'Set SUPABASE_URL and SUPABASE_ANON_KEY.' });
  try {
    const safe = String(name).replace(/[^A-Za-z0-9._ -]/g, '_').replace(/ /g, '_').slice(0, 120);
    const path = Date.now() + '-' + safe;
    const buf = Buffer.from(dataB64, 'base64');
    const root = URL.replace(/\/+$/, '');
    const up = await fetch(root + '/storage/v1/object/' + BUCKET + '/' + encodeURIComponent(path), {
      method: 'POST',
      headers: { apikey: KEY, Authorization: 'Bearer ' + KEY, 'Content-Type': mime, 'x-upsert': 'true', 'Cache-Control': '3600' },
      body: buf
    });
    if (!up.ok) return res.status(502).json({ error: 'storage_failed', detail: (await up.text()).slice(0, 200) });
    return res.status(200).json({ url: root + '/storage/v1/object/public/' + BUCKET + '/' + encodeURIComponent(path), pathname: path });
  } catch (e) { return res.status(500).json({ error: 'upload_failed', detail: String(e.message || e).slice(0, 160) }); }
}
