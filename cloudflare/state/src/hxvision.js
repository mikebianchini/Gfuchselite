// Reads the results table in a HitTrax report picture (page1.png) with Claude, for emails that come without the CSV.
// Only the picture is sent. The answer is checked number by number; anything odd is dropped. Unset ANTHROPIC_API_KEY = off.
const MODEL = 'claude-haiku-5-5';
const MAX_ROWS = 60;

function b64(bytes) {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return btoa(s);
}
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : NaN; };

// -> { ok:true, swings:[[velo, la, dist, res, type, 0, 0, 0]] } | { ok:false, error }
export async function readReportImage(env, bytes, mime) {
  if (!env.ANTHROPIC_API_KEY) return { ok: false, error: 'ai_off' };
  // Go by the file's first bytes: a wrong label on an attachment makes the API reject the request.
  const u = new Uint8Array(bytes);
  const sniff = u[0] === 0x89 && u[1] === 0x50 ? 'image/png' : u[0] === 0xff && u[1] === 0xd8 ? 'image/jpeg' : u[0] === 0x47 && u[1] === 0x49 ? 'image/gif' : u[8] === 0x57 && u[9] === 0x45 ? 'image/webp' : '';
  const type = sniff || (/^image\/(png|jpe?g|webp|gif)$/i.test(mime || '') ? String(mime).toLowerCase().replace('jpg', 'jpeg') : 'image/png');
  const system = `You read one screenshot of a HitTrax report page. If it shows a results table with columns like Velo, LA, Type, Dist, Res, copy every row exactly as shown.
Reply with JSON only: {"rows":[{"velo":67.2,"la":27,"type":"FB","dist":204,"res":"2B-8"}]}
Rules: velo is exit velocity in mph, la is launch angle in degrees (negative allowed), type is GB, LD, FB or PU, dist is feet, res is the result text. Use numbers, not strings. Never guess or invent a row or a number; if a value is unreadable, leave that row out. If the picture has no results table, reply {"rows":[]}.`;
  let res;
  try {
    res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: env.AI_MODEL || MODEL, max_tokens: 8000, system,
        messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: type, data: b64(bytes) } }, { type: 'text', text: 'Read the results table.' }] }] })
    });
  } catch (_) { return { ok: false, error: 'ai_failed' }; }
  if (!res.ok) {
    let detail = ''; try { const e = await res.json(); detail = String((e && e.error && e.error.message) || '').slice(0, 120); } catch (_) {}
    console.log('hitrax read failed', res.status, detail);
    return { ok: false, error: 'ai_failed', code: res.status, detail };
  }
  const j = await res.json().catch(() => null);
  const raw = j && Array.isArray(j.content) ? j.content.map(c => c.text || '').join('') : '';
  const a = raw.indexOf('{'), z = raw.lastIndexOf('}');
  if (a < 0 || z < a) return { ok: false, error: 'ai_bad' };
  let out; try { out = JSON.parse(raw.slice(a, z + 1)); } catch (_) { return { ok: false, error: 'ai_bad' }; }
  const swings = [];
  for (const r of (Array.isArray(out.rows) ? out.rows : []).slice(0, MAX_ROWS)) {
    const velo = num(r.velo), la = num(r.la), dist = num(r.dist);
    if (!(velo > 0 && velo <= 130) || !(la >= -90 && la <= 90) || !(dist >= 0 && dist <= 500)) continue;
    const t = String(r.type || '').toUpperCase();
    swings.push([Math.round(velo * 10) / 10, Math.round(la * 10) / 10, Math.round(dist), String(r.res || '').slice(0, 12), ['GB', 'LD', 'FB', 'PU'].includes(t) ? t : '', 0, 0, 0]);
  }
  return swings.length ? { ok: true, swings } : { ok: false, error: 'no_table' };
}

// Staff: POST /hitrax-read (image bytes in the body, Content-Type = the image type) -> { ok, swings }
//        POST /hitrax-read/<sid>/<fid> (a report picture already stored) -> { ok, swings }
export async function hxReadRoute(env, req, parts, h, json) {
  if (req.method !== 'POST') return null;
  let buf, type;
  if (parts.length === 3) {
    const ID = /^[A-Za-z0-9_-]{4,60}$/;
    if (!ID.test(parts[1]) || !ID.test(parts[2])) return null;
    const o = await env.STATE.get(`hitrax/${parts[1]}/${parts[2]}`);
    if (!o) return json({ ok: false, error: 'not_found' }, 404, h);
    buf = await o.arrayBuffer(); type = (o.httpMetadata && o.httpMetadata.contentType) || '';
    if (!/^image\//i.test(type)) return json({ ok: false, error: 'not_a_picture' }, 415, h);
  } else if (parts.length === 1) {
    buf = await req.arrayBuffer(); type = req.headers.get('content-type') || '';
  } else return null;
  if (!buf.byteLength || buf.byteLength > 8 * 1024 * 1024) return json({ ok: false, error: 'bad_size' }, 413, h);
  return json(await readReportImage(env, new Uint8Array(buf), type), 200, h);
}
