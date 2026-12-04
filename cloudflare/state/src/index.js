// GF Elite state Worker: the app's synced JSON documents, stored in a private R2 bucket.
// Replaces the Supabase `gfuchs_state` table. Same model: one document per id, last write wins
// (the app already merges the latest cloud copy into its own before every write).
//
//   GET    /row/:id        -> the stored JSON document (404 if none). Header x-updated-at.
//   HEAD   /row/:id        -> headers only (x-updated-at, etag) for cheap change checks
//   PUT    /row/:id        -> store the JSON document (origin-restricted, or x-admin-key)
//   GET    /health         -> { ok: true }
//   GET    /snaps/:id      -> list of rolling snapshots (admin key)
//   GET    /snap/:id/:name -> one snapshot (admin key)
//
// Keys are only ever `rows/<id>.json` and `snaps/<id>/<name>.json`; ids are [A-Za-z0-9_-].
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SNAP_RE = /^[0-9TZ-]{8,40}$/;
const MAX_BYTES = 50 * 1024 * 1024;

function cors(env, req) {
  const origin = req.headers.get('Origin') || '';
  const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  const ok = allowed.includes(origin);
  return {
    originOk: ok,
    h: {
      'Access-Control-Allow-Origin': ok ? origin : 'null',
      'Access-Control-Allow-Methods': 'GET,HEAD,PUT,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type,x-admin-key,x-gfe-key',
      'Access-Control-Expose-Headers': 'x-updated-at,etag',
      'Access-Control-Max-Age': '86400',
      'Vary': 'Origin',
      'Cache-Control': 'no-store'
    }
  };
}
const json = (obj, status, h) => new Response(JSON.stringify(obj), { status, headers: { ...h, 'Content-Type': 'application/json' } });

// Keep a rolling history: before overwriting, copy the PREVIOUS version into snaps/ (at most one per
// SNAP_EVERY_MIN minutes, newest SNAP_KEEP kept), so a bad write can always be rolled back.
// One snapshot per UTC day, kept for DAILY_KEEP days (default 60), separate from the rolling ones.
async function dailySnapshot(env, id) {
  const day = new Date().toISOString().slice(0, 10);
  const key = `daily/${id}/${day}.json`;
  if (await env.STATE.head(key)) return;
  const src = await env.STATE.get(`rows/${id}.json`);
  if (!src) return;
  await env.STATE.put(key, src.body, { httpMetadata: { contentType: 'application/json' } });
  const l = await env.STATE.list({ prefix: `daily/${id}/`, limit: 1000 });
  const extra = l.objects.length - Number(env.DAILY_KEEP || 60);
  if (extra > 0) await env.STATE.delete(l.objects.slice(0, extra).map(o => o.key));
}

async function snapshotPrevious(env, id) {
  const every = Number(env.SNAP_EVERY_MIN || 30) * 60000;
  const listed = await env.STATE.list({ prefix: `snaps/${id}/`, limit: 1000 });
  const newest = listed.objects.length ? listed.objects[listed.objects.length - 1].uploaded.getTime() : 0;
  await dailySnapshot(env, id);
  if (Date.now() - newest < every) return;
  const src = await env.STATE.get(`rows/${id}.json`);
  if (!src) return;
  const name = new Date().toISOString().replace(/[:.]/g, '-');
  await env.STATE.put(`snaps/${id}/${name}.json`, src.body, { httpMetadata: { contentType: 'application/json' } });
  const keep = Number(env.SNAP_KEEP || 96);
  const extra = listed.objects.length + 1 - keep;
  if (extra > 0) await env.STATE.delete(listed.objects.slice(0, extra).map(o => o.key));
}

export default {
  async fetch(req, env) {
    const { h, originOk } = cors(env, req);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: h });
    const url = new URL(req.url);
    const isAdmin = !!env.ADMIN_KEY && req.headers.get('x-admin-key') === env.ADMIN_KEY;
    // App key: when the APP_KEY secret is set, requests must also carry it (x-gfe-key). Unset = origin-only (old behavior).
    const keyOk = !env.APP_KEY || req.headers.get('x-gfe-key') === env.APP_KEY;
    const canUse = (originOk && keyOk) || isAdmin;
    const parts = url.pathname.split('/').filter(Boolean);

    if (parts[0] === 'health') return json({ ok: true, v: 1, hdr: 1 }, 200, h);
    if (!canUse) return json({ error: 'forbidden' }, 403, h);

    if (parts[0] === 'row' && parts.length === 2 && ID_RE.test(parts[1])) {
      const id = parts[1], key = `rows/${id}.json`;
      if (req.method === 'GET' || req.method === 'HEAD') {
        const obj = req.method === 'HEAD' ? await env.STATE.head(key) : await env.STATE.get(key);
        if (!obj) return json({ error: 'not found' }, 404, h);
        const hh = { ...h, 'Content-Type': 'application/json', 'x-updated-at': String((obj.customMetadata || {}).updatedAt || ''), etag: obj.httpEtag };
        return new Response(req.method === 'HEAD' ? null : obj.body, { status: 200, headers: hh });
      }
      if (req.method === 'PUT') {
        if (!canUse) return json({ error: 'forbidden' }, 403, h);
        const len = Number(req.headers.get('content-length') || 0);
        if (len > MAX_BYTES) return json({ error: 'too large' }, 413, h);
        const text = await req.text();
        let doc; try { doc = JSON.parse(text); } catch (_) { return json({ error: 'invalid json' }, 400, h); }
        if (!doc || typeof doc !== 'object') return json({ error: 'invalid document' }, 400, h);
        const updatedAt = String(doc._updatedAt || Date.now());
        try { await snapshotPrevious(env, id); } catch (_) {}
        await env.STATE.put(key, text, { httpMetadata: { contentType: 'application/json' }, customMetadata: { updatedAt } });
        return json({ ok: true, updated_at: updatedAt }, 200, h);
      }
    }
    if (isAdmin && parts[0] === 'snaps' && parts.length === 2 && ID_RE.test(parts[1]) && req.method === 'GET') {
      const l = await env.STATE.list({ prefix: `snaps/${parts[1]}/`, limit: 1000 });
      return json(l.objects.map(o => ({ name: o.key.split('/').pop().replace(/\.json$/, ''), size: o.size })), 200, h);
    }
    if (isAdmin && parts[0] === 'snap' && parts.length === 3 && ID_RE.test(parts[1]) && SNAP_RE.test(parts[2]) && req.method === 'GET') {
      const o = await env.STATE.get(`snaps/${parts[1]}/${parts[2]}.json`);
      return o ? new Response(o.body, { headers: { ...h, 'Content-Type': 'application/json' } }) : json({ error: 'not found' }, 404, h);
    }
    return json({ error: 'not found' }, 404, h);
  }
};
