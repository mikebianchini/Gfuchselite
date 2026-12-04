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
      'Access-Control-Allow-Methods': 'GET,HEAD,PUT,POST,OPTIONS',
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


// ---- Clover online card payments ----
// The app saves a "pay intent" (which sessions, how much by card) under an unguessable token and puts
// https://pay.gfuchselite.com/<token> in reminders and recap pages. Opening it shows a summary; tapping
// Pay creates a fresh Clover Hosted Checkout (those expire after 15 min) and redirects there. Clover's
// webhook (signed with CLOVER_WEBHOOK_SECRET) then records a "paid" event the app picks up and applies.
// Secrets: CLOVER_PRIVATE_KEY, CLOVER_WEBHOOK_SECRET. Vars: CLOVER_MERCHANT_ID, CLOVER_API_HOST.
const TOK_RE = /^[a-z0-9]{12,40}$/;
const getJSON = async (env, key) => { const o = await env.STATE.get(key); return o ? o.json() : null; };
const putJSON = (env, key, obj) => env.STATE.put(key, JSON.stringify(obj), { httpMetadata: { contentType: 'application/json' } });
const money = (c) => '$' + (Number(c || 0) / 100).toFixed(2).replace(/\.00$/, '');
const escH = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function page(title, inner, status = 200) {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escH(title)}</title>
<meta name="robots" content="noindex"><style>
body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#eef1f4;color:#010101;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:20px;box-sizing:border-box}
.c{background:#fff;border-radius:24px;max-width:420px;width:100%;padding:24px;box-shadow:0 10px 30px rgba(0,0,0,.08)}
h1{font-size:22px;margin:0 0 4px}p{color:#4b5563;margin:6px 0 0;line-height:1.45}.b{font-size:12px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:#6b7280}
.r{display:flex;justify-content:space-between;gap:12px;padding:10px 0;border-bottom:1px solid #eef0f2;font-weight:600}.r em{display:block;font-style:normal;color:#6b7280;font-size:13px;font-weight:500}
.t{display:flex;justify-content:space-between;margin-top:12px;font-size:20px;font-weight:800}
button{margin-top:18px;width:100%;height:52px;border:0;border-radius:16px;background:#010101;color:#D5FF5F;font-size:16px;font-weight:800;cursor:pointer}
.n{margin-top:12px;font-size:12.5px;color:#6b7280;text-align:center}</style></head><body><div class="c">${inner}</div></body></html>`,
    { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' } });
}
const brand = '<div class="b">Gina Fuchs Elite Fastpitch</div>';
async function hmacHex(secret, msg) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(msg));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('');
}
const pick = (o, ...names) => { for (const n of names) { if (o && o[n] !== undefined) return o[n]; } return undefined; };

async function payPage(env, req, token) {
  const intent = await getJSON(env, `pay/intents/${token}.json`);
  if (!intent) return page('Payment link', `${brand}<h1>This link isn't active</h1><p>Ask Coach Gina to send a new payment link.</p>`, 404);
  const items = intent.items || [];
  const list = items.map(i => `<div class="r"><span>${escH(i.title)}<em>${escH([i.date, intent.athleteName].filter(Boolean).join(' · '))}</em></span><span>${money(i.amountCents)}</span></div>`).join('');
  if (intent.paid) return page('Paid', `${brand}<h1>Paid — thank you!</h1><p>${money(intent.totalCents)} was received by card${intent.athleteName ? ` for ${escH(intent.athleteName)}` : ''}.</p>${list}`);
  const ready = env.CLOVER_PRIVATE_KEY && env.CLOVER_MERCHANT_ID;
  if (req.method === 'POST') {
    if (!ready) return page('Not available', `${brand}<h1>Online card payment isn't set up yet</h1><p>You can pay by cash or card at your next session.</p>`, 503);
    const host = (env.CLOVER_API_HOST || 'https://api.clover.com').replace(/\/$/, '');
    const body = { customer: {}, shoppingCart: { lineItems: items.map(i => ({ name: `${i.title}${i.date ? ' – ' + i.date : ''}`.slice(0, 127), price: Math.round(Number(i.amountCents || 0)), unitQty: 1, note: String(intent.athleteName || '').slice(0, 127) })) } };
    const r = await fetch(`${host}/invoicingcheckoutservice/v1/checkouts`, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json', 'X-Clover-Merchant-Id': env.CLOVER_MERCHANT_ID, authorization: `Bearer ${env.CLOVER_PRIVATE_KEY}` }, body: JSON.stringify(body) });
    const out = await r.json().catch(() => ({}));
    if (!r.ok || !out.href) {
      await putJSON(env, `pay/errors/${Date.now()}.json`, { token, status: r.status, out });
      return page('Try again', `${brand}<h1>Couldn't open checkout</h1><p>Please try again in a minute, or pay at your next session.</p>`, 502);
    }
    const sid = out.checkoutSessionId || String(out.href).split('/').pop();
    await putJSON(env, `pay/checkouts/${sid}.json`, { token, totalCents: intent.totalCents, created: Date.now() });
    return Response.redirect(out.href, 303);
  }
  return page('Pay by card', `${brand}<h1>${money(intent.totalCents)} by card</h1><p>${intent.athleteName ? `For ${escH(intent.athleteName)}. ` : ''}You'll pay on Clover's secure page.</p>${list}
<div class="t"><span>Total</span><span>${money(intent.totalCents)}</span></div>
<form method="post"><button type="submit">Pay ${money(intent.totalCents)} securely</button></form><div class="n">Card details go to Clover, not this site.</div>`);
}

async function payWebhook(env, req) {
  const raw = await req.text();
  if (!env.CLOVER_WEBHOOK_SECRET) return new Response('not configured', { status: 503 });
  const hdr = req.headers.get('Clover-Signature') || req.headers.get('clover-signature') || '';
  const parts = Object.fromEntries(hdr.split(',').map(x => x.trim().split('=')).filter(x => x.length === 2));
  if (!parts.t || !parts.v1) return new Response('missing signature', { status: 401 });
  const want = await hmacHex(env.CLOVER_WEBHOOK_SECRET, `${parts.t}.${raw}`);
  if (want !== parts.v1) return new Response('bad signature', { status: 401 });
  let msg; try { msg = JSON.parse(raw); } catch (_) { return new Response('bad json', { status: 400 }); }
  const status = String(pick(msg, 'Status', 'status') || '').toUpperCase();
  const type = String(pick(msg, 'Type', 'type') || 'PAYMENT').toUpperCase();
  const paymentId = String(pick(msg, 'Id', 'id') || '');
  const sid = String(pick(msg, 'Data', 'data') || '');
  await putJSON(env, `pay/webhooks/${Date.now()}-${paymentId || 'x'}.json`, msg);
  if (type !== 'PAYMENT' || status !== 'APPROVED' || !sid) return new Response('ok');
  const map = await getJSON(env, `pay/checkouts/${sid}.json`);
  if (!map) return new Response('ok');
  const intent = await getJSON(env, `pay/intents/${map.token}.json`);
  if (!intent || intent.paid) return new Response('ok');
  const at = Date.now();
  intent.paid = { paymentId, checkoutSessionId: sid, at };
  await putJSON(env, `pay/intents/${map.token}.json`, intent);
  await putJSON(env, `pay/events/${String(at).padStart(13, '0')}-${paymentId || sid}.json`, {
    id: paymentId || sid, paymentId, checkoutSessionId: sid, token: map.token, at,
    athleteId: intent.athleteId, keys: (intent.items || []).map(i => i.key).filter(Boolean), amountCents: intent.totalCents
  });
  return new Response('ok');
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

    if (parts[0] === 'health') return json({ ok: true, v: 1, hdr: 1, pay: 1 }, 200, h);

    // Public payment pages + Clover webhook (pay.gfuchselite.com/<token>, or /pay/<token> on any host).
    const onPayHost = url.hostname.startsWith('pay.');
    const pp = onPayHost ? parts : (parts[0] === 'pay' ? parts.slice(1) : null);
    if (pp) {
      if (pp[0] === 'webhook' && req.method === 'POST') return payWebhook(env, req);
      if (pp.length === 1 && TOK_RE.test(pp[0]) && (req.method === 'GET' || req.method === 'POST')) return payPage(env, req, pp[0]);
      if (onPayHost && !pp.length) return page('Gina Fuchs Elite', `${brand}<h1>Payments</h1><p>Open the payment link Coach Gina sent you.</p>`);
    }
    if (!canUse) return json({ error: 'forbidden' }, 403, h);

    // App-only payment endpoints
    if (parts[0] === 'payapi') {
      if (parts[1] === 'status' && req.method === 'GET') {
        return json({ ok: true, checkout: !!(env.CLOVER_PRIVATE_KEY && env.CLOVER_MERCHANT_ID), webhook: !!env.CLOVER_WEBHOOK_SECRET, merchant: env.CLOVER_MERCHANT_ID ? String(env.CLOVER_MERCHANT_ID).slice(0, 4) + '…' : '' }, 200, h);
      }
      if (parts[1] === 'intent' && TOK_RE.test(parts[2] || '') && req.method === 'PUT') {
        let doc; try { doc = JSON.parse(await req.text()); } catch (_) { return json({ error: 'invalid json' }, 400, h); }
        const key = `pay/intents/${parts[2]}.json`;
        const prev = await getJSON(env, key);
        if (prev && prev.paid) return json({ ok: true, paid: true }, 200, h);
        const items = (Array.isArray(doc.items) ? doc.items : []).slice(0, 40).map(i => ({ key: String(i.key || '').slice(0, 120), title: String(i.title || 'Session').slice(0, 80), date: String(i.date || '').slice(0, 40), amountCents: Math.max(0, Math.round(Number(i.amountCents || 0))) }));
        const totalCents = items.reduce((n, i) => n + i.amountCents, 0);
        if (!items.length || totalCents < 50) return json({ error: 'nothing to pay' }, 400, h);
        await putJSON(env, key, { token: parts[2], athleteId: String(doc.athleteId || ''), athleteName: String(doc.athleteName || '').slice(0, 80), items, totalCents, created: (prev && prev.created) || Date.now(), updated: Date.now() });
        return json({ ok: true }, 200, h);
      }
      if (parts[1] === 'events' && req.method === 'GET') {
        const since = Math.max(0, Number(url.searchParams.get('since') || 0));
        const l = await env.STATE.list({ prefix: 'pay/events/', startAfter: `pay/events/${String(since).padStart(13, '0')}`, limit: 100 });
        const out = [];
        for (const o of l.objects) { const e = await getJSON(env, o.key); if (e) out.push(e); }
        return json(out, 200, h);
      }
      return json({ error: 'not found' }, 404, h);
    }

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
