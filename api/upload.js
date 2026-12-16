// Stores an uploaded document in the repo's documents/ folder (via GitHub) and returns a PUBLIC
// site URL. Does NOT use Vercel Blob (that store is quota-limited). The file becomes viewable at
// the returned URL after the next deployment.
export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ error: 'method_not_allowed' }); }
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
  if (!process.env.SITE_PASSCODE || (body && body.passcode) !== process.env.SITE_PASSCODE) return res.status(403).json({ error: 'bad_passcode' });
  const name = body && body.name, dataB64 = body && body.dataB64;
  if (!name || !dataB64) return res.status(400).json({ error: 'missing_file' });
  if (!process.env.GITHUB_TOKEN) return res.status(503).json({ error: 'storage_unavailable' });
  try {
    const safe = String(name).replace(/[^A-Za-z0-9._ -]/g, '_').replace(/ /g, '_').slice(0, 120);
    const repo = process.env.GITHUB_REPO || 'christopherbonett-lgtm/FMB';
    const path = 'documents/' + Date.now() + '-' + safe;
    const gh = await fetch('https://api.github.com/repos/' + repo + '/contents/' + encodeURI(path), {
      method: 'PUT',
      headers: { Authorization: 'Bearer ' + process.env.GITHUB_TOKEN, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', 'User-Agent': 'fmb' },
      body: JSON.stringify({ message: 'Upload ' + safe, content: dataB64 })
    });
    if (!gh.ok) return res.status(502).json({ error: 'github_failed' });
    const host = (req.headers['x-forwarded-host'] || req.headers.host || 'fmb-xi.vercel.app');
    return res.status(200).json({ url: 'https://' + host + '/' + path, pathname: path });
  } catch (e) { return res.status(500).json({ error: 'upload_failed' }); }
}
