// Shared board state for the Flanco Maintenance Board — Supabase backend.
// GET  -> returns the whole state object { "collection/id": {...}, ... }. Open to anyone with the link.
// POST -> { passcode, changes: { "collection/id": value | null } } upserts/deletes rows. Writes need the passcode.
// Storage: one row per entry in table public.fmb_state (key text primary key, val jsonb).
// Env: SUPABASE_URL, SUPABASE_ANON_KEY, SITE_PASSCODE.
//
// Cheap polling: every write also stamps a random revision (row "_meta/rev") in the SAME upsert
// request, so the revision changes exactly when data changes. A poll reads only that one row and,
// if the board already has that revision, answers 304 without reading or sending the state.
// If no revision exists yet, the version tag falls back to a hash of the full state.

import { createHash, randomUUID } from 'node:crypto';

const URL = process.env.SUPABASE_URL || '';
const KEY = process.env.SUPABASE_ANON_KEY || '';
const TABLE = 'fmb_state';
export const REV = '_meta/rev';
const isMeta = k => String(k).startsWith('_meta/');

function configured() { return !!(URL && KEY); }
function base() { return URL.replace(/\/+$/, '') + '/rest/v1/' + TABLE; }
function hdrs(extra) {
  return Object.assign({
    apikey: KEY,
    Authorization: 'Bearer ' + KEY,
    'Content-Type': 'application/json'
  }, extra || {});
}

// All board rows (internal _meta rows excluded).
export async function readAll() {
  const r = await fetch(base() + '?select=key,val', { headers: hdrs(), cache: 'no-store' });
  if (!r.ok) throw new Error('read ' + r.status);
  const rows = await r.json();
  const out = {};
  for (const row of rows) if (!isMeta(row.key)) out[row.key] = row.val;
  return out;
}

async function readRev() {
  const r = await fetch(base() + '?key=eq.' + encodeURIComponent(REV) + '&select=val', { headers: hdrs(), cache: 'no-store' });
  if (!r.ok) throw new Error('rev ' + r.status);
  const rows = await r.json();
  return rows.length && rows[0].val && rows[0].val.r ? String(rows[0].val.r) : '';
}

// Upserts rows and a new revision in ONE request (one SQL statement, so both commit or neither).
export async function upsert(rows) {
  const r = await fetch(base() + '?on_conflict=key', {
    method: 'POST',
    headers: hdrs({ Prefer: 'resolution=merge-duplicates,return=minimal' }),
    body: JSON.stringify(rows.concat([{ key: REV, val: { r: randomUUID(), t: Date.now() } }]))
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
      const seen = String(req.headers['if-none-match'] || '').replace(/^W\//, '');
      const rev = await readRev();
      let tag = rev ? '"r-' + rev + '"' : '';
      if (tag) {
        res.setHeader('ETag', tag);
        if (seen === tag) { res.statusCode = 304; return res.end(); }  // unchanged: state not read
      }
      // Read the state after the revision, so the data sent is at least as new as its tag.
      const body = JSON.stringify(await readAll());
      if (!tag) {
        tag = '"' + createHash('sha1').update(body).digest('base64url') + '"';
        res.setHeader('ETag', tag);
        if (seen === tag) { res.statusCode = 304; return res.end(); }
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      return res.end(body);
    } catch (e) {
      // Storage briefly unreachable: no body, so the board keeps what it is showing.
      res.statusCode = 503;
      res.setHeader('Retry-After', '2');
      return res.end();
    }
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
      if (isMeta(k)) continue;
      if (changes[k] === null) del.push(k);
      else up.push({ key: k, val: changes[k] });
    }
    if (!up.length && !del.length) return res.status(200).json({ ok: true, count: 0 });
    try {
      // Deletes first, then the upsert that carries the new revision, so the revision only
      // changes once everything in this save is stored.
      if (del.length) await remove(del);
      await upsert(up);
      return res.status(200).json({ ok: true, count: Object.keys(changes).length });
    } catch (e) {
      return res.status(500).json({ error: 'write_failed', detail: String(e.message || e).slice(0, 200) });
    }
  }

  res.setHeader('Allow', 'GET, POST');
  return res.status(405).json({ error: 'method_not_allowed' });
}
