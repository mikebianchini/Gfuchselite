// ---- HitTrax files (videos and report images) in the private STATE bucket ----
// Sessions (stats + file list) live in the app data as state.hxSessions. The files themselves live here under
// hitrax/<sessionId>/<fileId>. They are never public: a reader needs a short-lived signed link, which the Worker
// only hands out (a) to signed-in staff, or (b) to a family for an APPROVED session of its own athlete.
//
//   PUT/DELETE /hitrax-file/<sessionId>/<fileId>   staff/app (same gate as /row)   upload / remove one file
//   POST       /hitrax-links                       staff/app                         { ids:[sessionId] } -> { links:{ "<sid>/<fid>": url } }
//   POST       /family/<token>/hx                  family link                       { ids:[sessionId] } -> same, approved + own only
//   GET        /hx/<sessionId>/<fileId>?e=&s=      signed link (30 min), Range supported, never cached

const ID_RE = /^[A-Za-z0-9_-]{4,60}$/;
const TYPE_OK = /^(video\/|image\/)/;
const MAX_MB = 80;
const LINK_MS = 30 * 60 * 1000;

const secretOf = (env) => env.HX_SECRET || env.ADMIN_KEY || env.APP_KEY || '';
async function sign(env, sid, fid, exp) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secretOf(env)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${sid}/${fid}.${exp}`));
  return [...new Uint8Array(mac)].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 40);
}
async function linkFor(env, origin, sid, fid) {
  const exp = Date.now() + LINK_MS;
  return `${origin}/hx/${sid}/${fid}?e=${exp}&s=${await sign(env, sid, fid, exp)}`;
}
// ids -> { "<sid>/<fid>": url } for the given sessions
export async function hxLinks(env, origin, sessions) {
  const links = {};
  if (!secretOf(env)) return links;
  for (const s of sessions) {
    if (!s || !ID_RE.test(String(s.id || ''))) continue;
    for (const f of Array.isArray(s.files) ? s.files : []) {
      if (f && ID_RE.test(String(f.id || ''))) links[`${s.id}/${f.id}`] = await linkFor(env, origin, s.id, f.id);
    }
  }
  return links;
}
// What a family may see of a session: approved, its own athlete, no coach-only fields.
export function hxFamilySessions(data, ownIds) {
  return (data.hxSessions || []).filter(s => s && s.approved === true && ownIds.has(s.athleteId));
}

// Staff/app routes (call only after the usual canUse + staff-lock gate).
export async function hxStaffRoute(env, req, parts, url, h, json, getMain) {
  if (parts[0] === 'hitrax-file' && parts.length === 3 && ID_RE.test(parts[1]) && ID_RE.test(parts[2])) {
    const key = `hitrax/${parts[1]}/${parts[2]}`;
    if (req.method === 'PUT') {
      const type = req.headers.get('Content-Type') || 'application/octet-stream';
      if (!TYPE_OK.test(type)) return json({ error: 'unsupported type' }, 415, h);
      if (Number(req.headers.get('Content-Length') || 0) > MAX_MB * 1024 * 1024) return json({ error: 'file too large' }, 413, h);
      await env.STATE.put(key, req.body, { httpMetadata: { contentType: type } });
      return json({ ok: true }, 200, h);
    }
    if (req.method === 'DELETE') { await env.STATE.delete(key); return json({ ok: true }, 200, h); }
  }
  if (parts[0] === 'hitrax-links' && parts.length === 1 && req.method === 'POST') {
    let b = {}; try { b = JSON.parse(await req.text()) || {}; } catch (_) {}
    const want = new Set((Array.isArray(b.ids) ? b.ids : []).slice(0, 60).map(String));
    const data = await getMain(env);
    return json({ ok: true, links: await hxLinks(env, url.origin, (data && data.hxSessions || []).filter(s => want.has(s.id))) }, 200, { ...h, 'Cache-Control': 'no-store' });
  }
  return null;
}

// Family route: POST /family/<token>/hx
export async function hxFamilyLinks(env, req, url, data, token, h, json, familyAthletes) {
  let b = {}; try { b = JSON.parse(await req.text()) || {}; } catch (_) {}
  const own = new Set(familyAthletes(data, token).map(a => a.id));
  if (!own.size) return json({ error: 'not found' }, 404, h);
  const want = new Set((Array.isArray(b.ids) ? b.ids : []).slice(0, 60).map(String));
  const list = hxFamilySessions(data, own).filter(s => want.has(s.id));
  return json({ ok: true, links: await hxLinks(env, url.origin, list) }, 200, { ...h, 'Cache-Control': 'no-store' });
}

// Public signed read: GET /hx/<sessionId>/<fileId>?e=<ms>&s=<sig>
export async function hxPublicGet(env, req, parts, url) {
  const bad = (st) => new Response(st === 404 ? 'Not found' : 'This link has expired. Reload the page.', { status: st, headers: { 'Cache-Control': 'no-store' } });
  if (!secretOf(env) || parts.length !== 3 || !ID_RE.test(parts[1]) || !ID_RE.test(parts[2])) return bad(404);
  const exp = Number(url.searchParams.get('e') || 0), sig = String(url.searchParams.get('s') || '');
  if (!exp || exp < Date.now()) return bad(410);
  const want = await sign(env, parts[1], parts[2], exp);
  if (sig.length !== want.length || sig !== want) return bad(404);
  const key = `hitrax/${parts[1]}/${parts[2]}`;
  const wantsRange = req.headers.has('Range');
  const obj = await env.STATE.get(key, wantsRange ? { range: req.headers } : {});
  if (!obj) return bad(404);
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set('Cache-Control', 'private, no-store');
  headers.set('Accept-Ranges', 'bytes');
  headers.set('X-Content-Type-Options', 'nosniff');
  let status = 200;
  if (wantsRange && obj.range) {
    status = 206;
    const { offset = 0, length = obj.size - offset } = obj.range;
    headers.set('Content-Range', `bytes ${offset}-${offset + length - 1}/${obj.size}`);
    headers.set('Content-Length', String(length));
  } else headers.set('Content-Length', String(obj.size));
  return new Response(req.method === 'HEAD' ? null : obj.body, { status, headers });
}
