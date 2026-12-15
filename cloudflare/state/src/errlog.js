// ---- Admin error log ----
// The app and the Portal report load/runtime errors here (POST /errlog, app origin only, no sign-in so a family phone
// that can't load can still report). Admin reads (GET) and clears (DELETE) it from Settings. One small R2 file, newest 200,
// identical errors on the same version are folded into one row with a count. Reporting never throws back at the app.
const KEY = 'errlog/log.json';
const MAX = 200;
const clip = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').slice(0, n);

async function read(env) { const o = await env.STATE.get(KEY); try { return o ? (await o.json()) : []; } catch (_) { return []; } }

export async function errlogReport(env, req, h, json) {
  let b = {}; try { b = JSON.parse(await req.text()) || {}; } catch (_) {}
  const msg = clip(b.msg, 300);
  if (!msg) return json({ ok: true }, 200, h);
  const e = { at: Date.now(), kind: clip(b.kind, 20) || 'error', msg, where: clip(b.where, 160), who: clip(b.who, 120), device: clip(b.device, 100), v: clip(b.v, 20), n: 1 };
  // At most 30 reports per device per hour (IP hashed, never stored raw), so one broken phone can't push real errors out.
  const ip = req.headers.get('CF-Connecting-IP') || 'x';
  const dig = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('errlog' + ip)));
  const rk = `errlog/rl/${Array.from(dig.slice(0, 10), x => x.toString(16).padStart(2, '0')).join('')}-${Math.floor(Date.now() / 3600000)}`;
  const cur = await env.STATE.get(rk); const n = cur ? Number(await cur.text()) || 0 : 0;
  if (n >= 30) return json({ ok: true }, 200, h);
  await env.STATE.put(rk, String(n + 1));
  const log = await read(env);
  const same = log.find(x => x.msg === e.msg && x.v === e.v && x.who === e.who && x.device === e.device);
  if (same) { same.n = (same.n || 1) + 1; same.at = e.at; } else log.push(e);
  log.sort((a, c) => c.at - a.at);
  await env.STATE.put(KEY, JSON.stringify(log.slice(0, MAX)), { httpMetadata: { contentType: 'application/json' } });
  return json({ ok: true }, 200, h);
}

export async function errlogAdmin(env, req, h, json) {
  if (req.method === 'DELETE') { await env.STATE.delete(KEY); return json({ ok: true, log: [] }, 200, h); }
  return json({ ok: true, log: await read(env) }, 200, h);
}
