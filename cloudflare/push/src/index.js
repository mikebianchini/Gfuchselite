// GF Elite push Worker: stores device subscriptions and sends web-push "wake-ups".
// The push itself carries no text. The service worker then asks GET /msg for the message,
// so no payload encryption is needed. Messages are kept for 1 day and deleted when read.
import { WorkerEntrypoint } from 'cloudflare:workers';

const enc = new TextEncoder();
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (ch) => ch.charCodeAt(0));
const hashOf = async (s) => b64u(await crypto.subtle.digest('SHA-256', enc.encode(s))).slice(0, 32);

function cors(req, env, extra = {}) {
  const o = req.headers.get('Origin') || '';
  const ok = String(env.ALLOWED_ORIGINS || '').split(',').map((x) => x.trim()).includes(o);
  return { 'Access-Control-Allow-Origin': ok ? o : 'null', 'Access-Control-Allow-Headers': 'content-type,x-gfe-session,x-gfe-family', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', Vary: 'Origin', ...extra };
}
const json = (req, env, obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: cors(req, env, { 'content-type': 'application/json' }) });

async function signingKey(env) {
  const jwk = JSON.parse(env.VAPID_JWK);
  return { key: await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']), jwk };
}
function publicKeyB64(jwk) {
  const raw = new Uint8Array(65); raw[0] = 4; raw.set(unb64u(jwk.x), 1); raw.set(unb64u(jwk.y), 33);
  return b64u(raw);
}
async function vapidHeader(env, endpoint) {
  const { key, jwk } = await signingKey(env);
  const head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const body = b64u(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: env.VAPID_SUBJECT })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(head + '.' + body));
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${publicKeyB64(jwk)}`;
}

async function sendWake(env, sub) {
  const r = await fetch(sub.endpoint, { method: 'POST', headers: { Authorization: await vapidHeader(env, sub.endpoint), TTL: '86400', Urgency: 'high', 'Content-Length': '0' } });
  return r.status;
}

// Native iPhone app (APNs). Needs secrets APNS_KEY_P8 and APNS_KEY_ID; unset = native push off.
const APNS_HOSTS = ['https://api.push.apple.com', 'https://api.sandbox.push.apple.com']; // Xcode builds use sandbox tokens
let _apnsJwt = null; // Apple rejects tokens refreshed too often, so reuse one for 40 minutes
async function apnsToken(env) {
  const now = Math.floor(Date.now() / 1000);
  if (_apnsJwt && _apnsJwt.kid === env.APNS_KEY_ID && now - _apnsJwt.iat < 2400) return _apnsJwt.t;
  const der = Uint8Array.from(atob(env.APNS_KEY_P8.replace(/-----[^-]+-----|\s/g, '')), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const head = b64u(enc.encode(JSON.stringify({ alg: 'ES256', kid: env.APNS_KEY_ID })));
  const body = b64u(enc.encode(JSON.stringify({ iss: env.APNS_TEAM_ID, iat: now })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(head + '.' + body));
  _apnsJwt = { kid: env.APNS_KEY_ID, iat: now, t: `${head}.${body}.${b64u(sig)}` };
  return _apnsJwt.t;
}
// returns 'sent', 'gone' (token dead, forget it) or 'failed'
async function sendApns(env, token, msg) {
  if (!env.APNS_KEY_P8 || !env.APNS_KEY_ID) return 'failed';
  let bad = 0;
  for (const host of APNS_HOSTS) {
    const r = await fetch(`${host}/3/device/${token}`, {
      method: 'POST',
      headers: { authorization: `bearer ${await apnsToken(env)}`, 'apns-topic': env.APNS_TOPIC, 'apns-push-type': 'alert', 'apns-priority': '10' },
      body: JSON.stringify({ aps: { alert: { title: msg.title, body: msg.body }, sound: 'default', ...(msg.cat ? { category: msg.cat } : {}) }, url: msg.url, go: msg.go })
    });
    if (r.status === 200) return 'sent';
    if (r.status === 410) return 'gone';
    const why = await r.text();
    if (r.status === 400 && /BadDeviceToken/.test(why)) { bad++; continue; }
    console.log('apns', r.status, why);
    return 'failed';
  }
  return bad === APNS_HOSTS.length ? 'gone' : 'failed';
}
const validApns = (t) => typeof t === 'string' && /^[A-Fa-f0-9]{64,200}$/.test(t);

const validSub = (s) => s && typeof s.endpoint === 'string' && s.endpoint.startsWith('https://') && s.endpoint.length < 600;
const cleanWho = (w) => String(w || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60);
const clip = (v, n) => String(v == null ? '' : v).slice(0, n);

// Who may do this? Staff: anything. A family phone: its own athletes (and, to send only, an alert to the coach).
// The state Worker checks the session / family token (service binding STATE_API).
async function caller(req, env) {
  const h = {};
  for (const k of ['x-gfe-session', 'x-gfe-family']) { const v = req.headers.get(k); if (v) h[k] = v.slice(0, 80); }
  if (!env.STATE_API || !Object.keys(h).length) return null;
  const r = await env.STATE_API.fetch('https://data.gfuchselite.com/push-who', { headers: h });
  if (!r.ok) return null;
  const j = await r.json();
  if (j.staff) return { staff: true, athletes: new Set() };
  return j.athletes && j.athletes.length ? { staff: false, athletes: new Set(j.athletes.map(cleanWho)) } : null;
}
const signIn = (req, env) => json(req, env, { error: 'sign in required' }, 401);

// Send one message to every device saved for these people.
async function deliver(env, who, msg) {
  let sent = 0, gone = 0;
  for (const w of who) {
    const list = await env.SUBS.list({ prefix: `who:${w}:`, limit: 10 });
    for (const k of list.keys) {
      const sub = JSON.parse((await env.SUBS.get(k.name)) || 'null');
      if (!sub) continue;
      const h = k.name.split(':')[2];
      if (sub.apns) {
        const res = await sendApns(env, sub.apns, msg);
        if (res === 'sent') sent++;
        else if (res === 'gone') { await env.SUBS.delete(k.name); gone++; }
        continue;
      }
      await env.SUBS.put(`msg:${h}`, JSON.stringify(msg), { expirationTtl: 86400 });
      const st = await sendWake(env, sub);
      if (st === 404 || st === 410) { await env.SUBS.delete(k.name); await env.SUBS.delete(`msg:${h}`); gone++; }
      else if (st >= 200 && st < 300) sent++;
    }
  }
  return { sent, gone };
}

// For our own Workers only (service binding with entrypoint "Internal"; not reachable from the internet): the state Worker's 6 PM reminders.
export class Internal extends WorkerEntrypoint {
  async notify(who, m) {
    const list = [].concat(who).map(cleanWho).filter(Boolean).slice(0, 10);
    return deliver(this.env, list, { title: clip(m.title, 80), body: clip(m.body, 240), url: './', tag: clip(m.tag, 60), cat: clip(m.cat, 30), go: clip(m.go, 20) });
  }
}

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req, env) });
    const url = new URL(req.url);
    try {
      if (url.pathname === '/key') {
        if (!env.VAPID_JWK) return json(req, env, { error: 'not configured' }, 503);
        return json(req, env, { key: publicKeyB64((await signingKey(env)).jwk) });
      }
      if (url.pathname === '/subscribe' && req.method === 'POST') {
        const { who, sub, apns } = await req.json();
        const w = cleanWho(who);
        const me = await caller(req, env);
        if (!me || !(me.staff || me.athletes.has(w))) return signIn(req, env);
        if (w && validApns(apns)) {
          const ah = await hashOf('apns:' + apns);
          await env.SUBS.put(`who:${w}:${ah}`, JSON.stringify({ apns }), { expirationTtl: 60 * 60 * 24 * 180 });
          return json(req, env, { ok: true, h: ah });
        }
        if (!w || !validSub(sub)) return json(req, env, { error: 'bad request' }, 400);
        const h = await hashOf(sub.endpoint);
        await env.SUBS.put(`who:${w}:${h}`, JSON.stringify({ endpoint: sub.endpoint }), { expirationTtl: 60 * 60 * 24 * 180 });
        return json(req, env, { ok: true, h });
      }
      if (url.pathname === '/unsubscribe' && req.method === 'POST') {
        const { who, endpoint } = await req.json();
        const w = cleanWho(who);
        if (w && endpoint) await env.SUBS.delete(`who:${w}:${await hashOf(String(endpoint))}`);
        return json(req, env, { ok: true });
      }
      if (url.pathname === '/notify' && req.method === 'POST') {
        const b = await req.json();
        const who = (Array.isArray(b.who) ? b.who : [b.who]).map(cleanWho).filter(Boolean).slice(0, 10);
        if (!who.length) return json(req, env, { error: 'bad request' }, 400);
        const me = await caller(req, env);
        if (!me || !(me.staff || who.every((w) => w === 'coach' || me.athletes.has(w)))) return signIn(req, env);
        const msg = { title: clip(b.title, 80), body: clip(b.body, 240), url: clip(b.url, 200), tag: clip(b.tag, 60) };
        // iPhone app only: which button to show (cat) and which screen a tap opens (go)
        if (/^gfe-[a-z]+$/.test(String(b.cat))) msg.cat = clip(b.cat, 30);
        if (/^[a-z]+$/.test(String(b.go))) msg.go = clip(b.go, 20);
        if (!msg.title) return json(req, env, { error: 'title required' }, 400);
        const { sent, gone } = await deliver(env, who, msg);
        return json(req, env, { ok: true, sent, gone });
      }
      if (url.pathname === '/msg' && req.method === 'GET') {
        const h = (url.searchParams.get('h') || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
        const raw = h ? await env.SUBS.get(`msg:${h}`) : null;
        if (raw) await env.SUBS.delete(`msg:${h}`);
        return new Response(raw || JSON.stringify({ title: 'Gina Fuchs Elite', body: 'You have a new update.', url: '' }), { headers: cors(req, env, { 'content-type': 'application/json' }) });
      }
      return json(req, env, { error: 'not found' }, 404);
    } catch (e) {
      return json(req, env, { error: 'server error' }, 500);
    }
  }
};
export { hashOf };
