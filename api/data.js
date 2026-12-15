// Shared board state for the Flanco Maintenance Board.
// GET  -> returns the whole state object { "collection/id": {...}, ... }. Open to anyone with the link.
// POST -> { passcode, changes: { "collection/id": value | null } } merges changes. Writes need the passcode.
import { put, list } from '@vercel/blob';

const KEY = 'board/state.json';

async function read() {
  try {
    const { blobs } = await list({ prefix: KEY });
    const b = blobs.find(x => x.pathname === KEY);
    if (!b) return {};
    const r = await fetch(b.url, { cache: 'no-store' });
    if (!r.ok) return {};
    return await r.json();
  } catch (e) { return {}; }
}

async function write(obj) {
  await put(KEY, JSON.stringify(obj), {
    access: 'public',
    addRandomSuffix: false,
    contentType: 'application/json',
    allowOverwrite: true,
    cacheControlMaxAge: 0
  });
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'GET') {
    const state = await read();
    return res.status(200).json(state);
  }
  if (req.method === 'POST') {
    let body = req.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
    const pass = (body && body.passcode) || '';
    if (!process.env.SITE_PASSCODE || pass !== process.env.SITE_PASSCODE) {
      return res.status(403).json({ error: 'bad_passcode' });
    }
    const changes = (body && body.changes) || {};
    // read-merge-write, with a short retry to reduce clobbering under concurrency
    for (let attempt = 0; attempt < 2; attempt++) {
      const state = await read();
      for (const k of Object.keys(changes)) {
        if (changes[k] === null) delete state[k];
        else state[k] = changes[k];
      }
      try { await write(state); return res.status(200).json({ ok: true, count: Object.keys(changes).length }); }
      catch (e) { if (attempt === 1) return res.status(500).json({ error: 'write_failed' }); }
    }
  }
  res.setHeader('Allow', 'GET, POST');
  return res.status(405).json({ error: 'method_not_allowed' });
}
