// ---- App traffic + performance metrics ----
// The app and the Portal send one small "hit" per visit (POST /hit, app origin only, no sign-in). Nothing personal is stored:
// a random device id is hashed, plus role (coach/family/visitor), app version, phone/computer type and how long the page took to load.
// Counts are per Eastern-time day in one small R2 file per day (metrics/YYYY-MM-DD.json). Counts are approximate (two visits at the
// exact same moment can overwrite each other), which is fine for traffic trends. Admin reads the summary (GET /metrics).
const clip = (v, n) => String(v == null ? '' : v).replace(/[^\w .:/·-]/g, '').slice(0, n);
const MAX_DEVS = 3000, MAX_MS = 300, KEEP_DAYS = 120;
const dayKey = (t) => new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const bump = (o, k) => { o[k] = (o[k] || 0) + 1; };

async function hash(s) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('gfe-metrics' + s)));
  return Array.from(d.slice(0, 5), x => x.toString(16).padStart(2, '0')).join('');
}

export async function metricsHit(env, req, h, json) {
  let b = {}; try { b = JSON.parse(await req.text()) || {}; } catch (_) {}
  if (b.r === 'coach') return json({ ok: true }, 200, h); // staff visits are not counted
  const did = clip(b.d, 40); if (!did) return json({ ok: true }, 200, h);
  const pg = clip(b.pg, 20).toLowerCase();
  const role = ['family', 'visitor'].includes(b.r) ? b.r : 'visitor';
  const os = clip(b.os, 12) || 'Other';
  const ms = Math.round(Number(b.ms));
  const key = `metrics/${dayKey(Date.now())}.json`;
  const cur = await env.STATE.get(key);
  let day = {}; try { day = cur ? await cur.json() : {}; } catch (_) {}
  if (pg) { day.pages = day.pages || {}; bump(day.pages, pg); await env.STATE.put(key, JSON.stringify(day), { httpMetadata: { contentType: 'application/json' } }); return json({ ok: true }, 200, h); } // page view only
  day.opens = (day.opens || 0) + 1;
  day.devs = day.devs || []; day.role = day.role || {}; day.os = day.os || {}; day.v = day.v || {};
  const dh = await hash(did);
  if (!day.devs.includes(dh) && day.devs.length < MAX_DEVS) day.devs.push(dh);
  bump(day.role, role); bump(day.os, os); bump(day.v, clip(b.v, 14) || '?');
  if (b.sa) day.home = (day.home || 0) + 1;            // opened from the Home Screen icon
  if (ms > 0 && ms < 120000) { day.ms = day.ms || []; if (day.ms.length < MAX_MS) day.ms.push(ms); }
  await env.STATE.put(key, JSON.stringify(day), { httpMetadata: { contentType: 'application/json' } });
  return json({ ok: true }, 200, h);
}

const pct = (a, p) => { if (!a || !a.length) return null; const s = a.slice().sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };

export async function metricsAdmin(env, req, h, json) {
  const url = new URL(req.url);
  const days = Math.max(1, Math.min(KEEP_DAYS, Number(url.searchParams.get('days')) || 30));
  const out = [];
  const t0 = Date.now();
  for (let i = days - 1; i >= 0; i--) out.push(dayKey(t0 - i * 86400000));
  const objs = await Promise.all(out.map(async d => { const o = await env.STATE.get(`metrics/${d}.json`); try { return o ? await o.json() : null; } catch (_) { return null; } }));
  const rows = out.map((d, i) => { const x = objs[i] || {}; return { date: d, opens: x.opens || 0, uniq: (x.devs || []).length, role: x.role || {}, home: x.home || 0, p50: pct(x.ms, 0.5), p90: pct(x.ms, 0.9) }; });
  const set = (n) => { const s = new Set(); objs.slice(-n).forEach(x => x && (x.devs || []).forEach(v => s.add(v))); return s.size; };
  const all = (k) => { const m = {}; objs.forEach(x => x && x[k] && Object.entries(x[k]).forEach(([a, c]) => { m[a] = (m[a] || 0) + c; })); return m; };
  const ms = []; objs.forEach(x => x && x.ms && ms.push(...x.ms));
  return json({
    ok: true, days: rows,
    totals: { opens: rows.reduce((a, r) => a + r.opens, 0), uniq1: set(1), uniq7: set(7), uniq30: set(30), home: rows.reduce((a, r) => a + r.home, 0), p50: pct(ms, 0.5), p90: pct(ms, 0.9), samples: ms.length },
    role: all('role'), pages: all('pages'), os: all('os'), v: all('v')
  }, 200, h);
}
