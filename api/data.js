// Shared board state for the Flanco Maintenance Board — Supabase backend.
// GET  -> returns the whole state object { "collection/id": {...}, ... }. Open to anyone with the link.
// POST -> { passcode, changes: { "collection/id": value | null } } upserts/deletes rows. Writes need the passcode.
// Storage: one row per entry in table public.fmb_state (key text primary key, val jsonb).
// Env: SUPABASE_URL, SUPABASE_ANON_KEY, SITE_PASSCODE.

import { createHash } from 'node:crypto';

const URL = process.env.SUPABASE_URL || '';
const KEY = process.env.SUPABASE_ANON_KEY || '';
const TABLE = 'fmb_state';

function configured() { return !!(URL && KEY); }
function base() { return URL.replace(/\/+$/, '') + '/rest/v1/' + TABLE; }
function hdrs(extra) {
  return Object.assign({
    apikey: KEY,
    Authorization: 'Bearer ' + KEY,
    'Content-Type': 'application/json'
  }, extra || {});
}

async function readAll() {
  const r = await fetch(base() + '?select=key,val', { headers: hdrs(), cache: 'no-store' });
  if (!r.ok) throw new Error('read ' + r.status);
  const rows = await r.json();
  const out = {};
  for (const row of rows) out[row.key] = row.val;
  return out;
}

async function upsert(rows) {
  // rows: [{key, val}]  — merge on the primary key
  const r = await fetch(base() + '?on_conflict=key', {
    method: 'POST',
    headers: hdrs({ Prefer: 'resolution=merge-duplicates,return=minimal' }),
    body: JSON.stringify(rows)
  });
  if (!r.ok) throw new Error('upsert ' + r.status + ' ' + (await r.text()).slice(0, 200));
}

async function remove(keys) {
  for (const k of keys) {
    const r = await fetch(base() + '?key=eq.' + encodeURIComponent(k), {
      method: 'DELETE',
      headers: hdrs({ Prefer: 'return=minimal' })
    });
    if (!r.ok && r.status !== 404) throw new Error('delete ' + r.status);
  }
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'GET') {
    if (!configured()) return res.status(200).json({});
    try {
      // The board polls every few seconds. Tag each version of the state so an unchanged
      // poll gets an empty 304 instead of the whole state again.
      const body = JSON.stringify(await readAll());
      const tag = '"' + createHash('sha1').update(body).digest('base64url') + '"';
      res.setHeader('ETag', tag);
      const seen = String(req.headers['if-none-match'] || '').replace(/^W\//, '');
      if (seen && seen === tag) { res.statusCode = 304; return res.end(); }
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      return res.end(body);
    }
    catch (e) { return res.status(200).json({}); }
  }

  if (req.method === 'POST') {
    let body = req.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
    const pass = (body && body.passcode) || '';
    if (!process.env.SITE_PASSCODE || pass !== process.env.SITE_PASSCODE) {
      return res.status(403).json({ error: 'bad_passcode' });
    }
    if (!configured()) {
      return res.status(503).json({ error: 'storage_not_configured', detail: 'Set SUPABASE_URL and SUPABASE_ANON_KEY env vars.' });
    }
    const changes = (body && body.changes) || {};
    const up = [], del = [];
    for (const k of Object.keys(changes)) {
      if (changes[k] === null) del.push(k);
      else up.push({ key: k, val: changes[k] });
    }
    try {
      if (up.length) await upsert(up);
      if (del.length) await remove(del);
      return res.status(200).json({ ok: true, count: Object.keys(changes).length });
    } catch (e) {
      return res.status(500).json({ error: 'write_failed', detail: String(e.message || e).slice(0, 200) });
    }
  }

  res.setHeader('Allow', 'GET, POST');
  return res.status(405).json({ error: 'method_not_allowed' });
}
