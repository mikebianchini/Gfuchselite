// GF Elite media Worker: public reads, origin-restricted uploads/deletes, backed by R2.
const KEY_RE = /^[A-Za-z0-9._\-\/]{1,300}$/;
const TYPE_OK = /^(video\/|image\/|text\/calendar)/;
// Shared session-note snapshots: unguessable token, JSON only, never listed
const SHARE_RE = /^share\/[A-Za-z0-9_-]{10,64}\.json$/;

function cors(env, req) {
  const origin = req.headers.get('Origin') || '';
  const allowed = (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  const h = {
    'Access-Control-Allow-Methods': 'GET,HEAD,PUT,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,x-admin-key,x-gfe-key,Range',
    'Access-Control-Expose-Headers': 'Content-Length,Content-Range,Accept-Ranges,ETag',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin'
  };
  h['Access-Control-Allow-Origin'] = allowed.includes(origin) ? origin : 'null';
  return { h, originOk: allowed.includes(origin) };
}

const json = (obj, status, h) =>
  new Response(JSON.stringify(obj), { status, headers: { ...h, 'Content-Type': 'application/json' } });

export default {
  async fetch(req, env) {
    const { h, originOk } = cors(env, req);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: h });

    const url = new URL(req.url);
    // Never serve over plain http (calendar feeds list session details): send readers to https.
    if (url.protocol === 'http:' && (req.method === 'GET' || req.method === 'HEAD')) {
      url.protocol = 'https:';
      return new Response(null, { status: 301, headers: { ...h, Location: url.toString() } });
    }
    const isAdmin = !!env.ADMIN_KEY && req.headers.get('x-admin-key') === env.ADMIN_KEY;
    // When the APP_KEY secret is set, writes and /list also need x-gfe-key. Unset = origin-only (old behavior).
    const keyOk = !env.APP_KEY || req.headers.get('x-gfe-key') === env.APP_KEY;
    const canWrite = (originOk && keyOk) || isAdmin;

    if (url.pathname === '/health') return json({ ok: true, hdr: 1 }, 200, h);

    if (url.pathname === '/list' && req.method === 'GET') {
      if (!canWrite) return json({ error: 'forbidden' }, 403, h);
      const prefix = url.searchParams.get('prefix') || '';
      if (prefix.startsWith('share')) return json([], 200, h);
      const out = [];
      let cursor;
      do {
        const r = await env.MEDIA.list({ prefix, cursor, limit: 1000 });
        out.push(...r.objects.filter(o => !o.key.startsWith('share/')).map(o => ({ name: o.key, size: o.size })));
        cursor = r.truncated ? r.cursor : undefined;
      } while (cursor && out.length < 10000);
      return json(out, 200, h);
    }

    const key = decodeURIComponent(url.pathname.slice(1));
    if (!key || key.includes('..') || !KEY_RE.test(key)) return json({ error: 'bad key' }, 400, h);

    if (req.method === 'PUT') {
      if (!canWrite) return json({ error: 'forbidden' }, 403, h);
      const type = req.headers.get('Content-Type') || 'application/octet-stream';
      const isShare = key.startsWith('share/');
      // 3D avatar files (clayfaces/v1/...): admin-only uploads, any type, so they stay out of the Pages deploy.
      const isAvatar = key.startsWith('clayfaces/');
      if (isAvatar && !isAdmin) return json({ error: 'forbidden' }, 403, h);
      if (isShare && (!SHARE_RE.test(key) || !/^application\/json/.test(type))) return json({ error: 'bad share' }, 400, h);
      if (!isShare && !isAvatar && !TYPE_OK.test(type)) return json({ error: 'unsupported type' }, 415, h);
      if (isShare && Number(req.headers.get('Content-Length') || 0) > 256 * 1024) return json({ error: 'note too large' }, 413, h);
      const max = Number(env.MAX_UPLOAD_MB || 95) * 1024 * 1024;
      const len = Number(req.headers.get('Content-Length') || 0);
      if (len > max) return json({ error: 'file too large' }, 413, h);
      await env.MEDIA.put(key, req.body, { httpMetadata: { contentType: type } });
      return json({ ok: true, key, url: `${url.origin}/${key}` }, 200, h);
    }

    if (req.method === 'DELETE') {
      if (!canWrite) return json({ error: 'forbidden' }, 403, h);
      await env.MEDIA.delete(key);
      return json({ ok: true }, 200, h);
    }

    if (req.method === 'GET' || req.method === 'HEAD') {
      // Only answer 206 when the client actually sent a Range header. iPhone Calendar rejects a 206 reply to a plain subscribe request.
      const wantsRange = req.headers.has('Range');
      const obj = await env.MEDIA.get(key, wantsRange ? { range: req.headers, onlyIf: req.headers } : { onlyIf: req.headers });
      if (!obj) return json({ error: 'not found' }, 404, h);
      const headers = new Headers(h);
      obj.writeHttpMetadata(headers);
      // Shared recap snapshots are read by the family recap page (recap.gfuchselite.com etc.), which is not an app origin.
      if (key.startsWith('share/')) headers.set('Access-Control-Allow-Origin', '*');
      headers.set('ETag', obj.httpEtag);
      headers.set('Accept-Ranges', 'bytes');
      headers.set('Cache-Control', key.startsWith('share/') ? 'no-store' : key.startsWith('clayfaces/') ? 'public, max-age=31536000, immutable' : 'public, max-age=3600');
      if (!obj.body) return new Response(null, { status: 304, headers });
      let status = 200;
      if (wantsRange && obj.range) {
        status = 206;
        const { offset = 0, length = obj.size - offset } = obj.range;
        headers.set('Content-Range', `bytes ${offset}-${offset + length - 1}/${obj.size}`);
        headers.set('Content-Length', String(length));
      } else headers.set('Content-Length', String(obj.size));
      return new Response(req.method === 'HEAD' ? null : obj.body, { status, headers });
    }
    return json({ error: 'method not allowed' }, 405, h);
  }
};
