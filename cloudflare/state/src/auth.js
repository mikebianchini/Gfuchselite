// ---- Staff sign-in (Gina + admin): magic links, no passwords ----
// Only addresses on the staff list can sign in: STAFF_EMAILS (comma list, var) and ADMIN_EMAIL (secret) are owners (always admin), plus anyone the admins add.
// The admin can add or remove staff in the app; that list is kept at auth/staff.json and wins once it exists.
//
//   POST /auth/start   { email }            -> always { ok:true } (never says whether an address is staff).
//                                             Staff get an email with a sign-in link (15 min, one use) and a 6-digit code.
//   POST /auth/verify  { token } | { email, code } -> { ok, session, email, role }
//   GET  /auth/me      (x-gfe-session)      -> { ok, email, role }
//   POST /auth/signout (x-gfe-session)
//   GET  /auth/sessions            (admin)  -> signed-in devices
//   POST /auth/sessions/:id/revoke (admin)
//   GET  /auth/staff | PUT /auth/staff (admin) -> [{ email, role }]
//   GET  /auth/log                 (admin)  -> recent sign-ins
//   POST /auth/lock { on }         (admin)  -> turn the staff lock on/off (on = the full data needs a staff sign-in)
//
// A device stays signed in as long as it is used at least once every SESSION_IDLE_DAYS (default 90).
// Backup: secret ADMIN_BACKUP_CODE works once as the code for ADMIN_EMAIL (change the secret to get a new one).
import { sendEmail, layout, para } from './email.js';

const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
const LINK_MIN = 15;
const getJSON = async (env, key) => { const o = await env.STATE.get(key); return o ? o.json() : null; };
const putJSON = (env, key, obj) => env.STATE.put(key, JSON.stringify(obj), { httpMetadata: { contentType: 'application/json' } });
const norm = (e) => String(e || '').trim().toLowerCase();

function rand(bytes) { const a = new Uint8Array(bytes); crypto.getRandomValues(a); return [...a].map(b => b.toString(16).padStart(2, '0')).join(''); }
async function sha(s) { const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(s))); return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join(''); }
function sixDigits() { const a = new Uint32Array(1); crypto.getRandomValues(a); return String(a[0] % 1000000).padStart(6, '0'); }

export async function lockOn(env) { const o = await env.STATE.get('auth/lock.json'); if (!o) return false; try { return !!(await o.json()).on; } catch (_) { return false; } }

export async function staffList(env) {
  const admin = norm(env.ADMIN_EMAIL);
  const saved = await getJSON(env, 'auth/staff.json');
  let list = Array.isArray(saved) ? saved : String(env.STAFF_EMAILS || '').split(',').map(e => ({ email: norm(e), role: 'admin' }));
  list = list.filter(s => s && EMAIL_RE.test(s.email)).map(s => ({ email: norm(s.email), role: s.role === 'admin' ? 'admin' : 'coach' }));
  // Owners are always admins and always on the list: ADMIN_EMAIL (secret) and STAFF_EMAILS (var, Gina).
  const owners = [admin, ...String(env.STAFF_EMAILS || '').split(',').map(norm)].filter(e => EMAIL_RE.test(e));
  list = list.filter(s => !owners.includes(s.email));
  return [...new Set(owners)].map(email => ({ email, role: 'admin', owner: true })).concat(list);
}
export const roleOf = async (env, email) => ((await staffList(env)).find(s => s.email === norm(email)) || {}).role || '';

// Who is calling? { email, role, id } for a valid staff session, else null. Used by every staff-only route.
export async function staffFromReq(env, req) {
  const tok = req.headers.get('x-gfe-session') || '';
  if (!/^[a-f0-9]{64}$/.test(tok)) return null;
  const id = await sha(tok);
  const key = `auth/sess/${id}.json`;
  const s = await getJSON(env, key);
  if (!s) return null;
  const idle = Number(env.SESSION_IDLE_DAYS || 90) * 86400000;
  if (Date.now() - Number(s.lastSeen || 0) > idle) { await env.STATE.delete(key); return null; }
  const role = await roleOf(env, s.email);
  if (!role) { await env.STATE.delete(key); return null; } // removed from staff: signed out everywhere
  if (Date.now() - Number(s.lastSeen || 0) > 6 * 3600000) { s.lastSeen = Date.now(); await putJSON(env, key, s); }
  return { email: s.email, role, id };
}

async function logEvent(env, e) {
  const at = Date.now();
  try { await putJSON(env, `auth/log/${String(at).padStart(13, '0')}_${rand(3)}.json`, { at, ...e }); } catch (_) {}
}

async function startSignIn(env, body, req) {
  const email = norm(body.email);
  if (!EMAIL_RE.test(email)) return { ok: false, error: 'Enter a valid email.' };
  const role = await roleOf(env, email);
  if (!role) { await logEvent(env, { kind: 'refused', email }); return { ok: true }; }
  // at most 5 emails per address per hour
  const hour = Math.floor(Date.now() / 3600000);
  const rlKey = `auth/rl/${await sha(email)}_${hour}`;
  const n = Number((await env.STATE.get(rlKey).then(o => o && o.text())) || 0);
  if (n >= 5) return { ok: true };
  await env.STATE.put(rlKey, String(n + 1));
  const token = rand(32), code = sixDigits();
  await putJSON(env, `auth/login/${await sha(token)}.json`, { email, exp: Date.now() + LINK_MIN * 60000 });
  await putJSON(env, `auth/code/${await sha(email)}.json`, { email, codeHash: await sha(email + ':' + code), exp: Date.now() + LINK_MIN * 60000, tries: 0 });
  const base = String(env.APP_URL || 'https://app.gfuchselite.com/').replace(/\/?$/, '/');
  const link = `${base}?signin=${token}`;
  const title = 'Sign in to the GF Elite app';
  const body1 = `Tap the button to sign in. It works once and expires in ${LINK_MIN} minutes.\nUsing the app from your Home Screen? Type this code there instead: ${code}\nDidn't ask to sign in? Ignore this email.`;
  const r = await sendEmail(env, {}, { to: email, subject: title, html: layout(title, para(body1), { label: 'Sign in', url: link }, { footer: 'This is a security email. If you did not expect it, you can ignore it or reply to let us know.' }), text: `${title}\n\n${link}\n\nCode: ${code}\n\nExpires in ${LINK_MIN} minutes.`, type: 'alert' });
  await logEvent(env, { kind: 'link_sent', email, ok: !!r.ok, ua: String(req.headers.get('user-agent') || '').slice(0, 160) });
  return { ok: true };
}

async function newSession(env, email, req, how) {
  const tok = rand(32);
  const id = await sha(tok);
  const ua = String(req.headers.get('user-agent') || '').slice(0, 200);
  await putJSON(env, `auth/sess/${id}.json`, { email, created: Date.now(), lastSeen: Date.now(), ua, how });
  await logEvent(env, { kind: 'signed_in', email, how, ua });
  return { ok: true, session: tok, email, role: await roleOf(env, email) };
}

async function verifySignIn(env, body, req) {
  if (body.token) {
    if (!/^[a-f0-9]{64}$/.test(String(body.token))) return { ok: false, error: 'That sign-in link is not valid.' };
    const key = `auth/login/${await sha(body.token)}.json`;
    const l = await getJSON(env, key);
    await env.STATE.delete(key); // one use, even if it fails below
    if (!l || Date.now() > l.exp) return { ok: false, error: 'That sign-in link expired or was already used. Send a new one.' };
    if (!(await roleOf(env, l.email))) return { ok: false, error: 'This email is not on the staff list.' };
    return newSession(env, l.email, req, 'link');
  }
  const email = norm(body.email), code = String(body.code || '').replace(/\D/g, '');
  if (!EMAIL_RE.test(email) || !code) return { ok: false, error: 'Enter your email and the code.' };
  // admin backup code (once per secret value)
  if (env.ADMIN_BACKUP_CODE && email === norm(env.ADMIN_EMAIL) && code === String(env.ADMIN_BACKUP_CODE).replace(/\D/g, '')) {
    const used = `auth/backup-used/${await sha(env.ADMIN_BACKUP_CODE)}`;
    if (!(await env.STATE.head(used))) { await env.STATE.put(used, String(Date.now())); return newSession(env, email, req, 'backup'); }
  }
  const key = `auth/code/${await sha(email)}.json`;
  const c = await getJSON(env, key);
  if (!c || Date.now() > c.exp) return { ok: false, error: 'That code expired. Send a new one.' };
  if (c.codeHash !== await sha(email + ':' + code)) {
    c.tries = Number(c.tries || 0) + 1;
    if (c.tries >= 5) await env.STATE.delete(key); else await putJSON(env, key, c);
    return { ok: false, error: c.tries >= 5 ? 'Too many tries. Send a new code.' : 'That code is not right.' };
  }
  await env.STATE.delete(key);
  if (!(await roleOf(env, email))) return { ok: false, error: 'This email is not on the staff list.' };
  return newSession(env, email, req, 'code');
}

export async function authRoute(env, req, parts, h, json) {
  const read = async () => { try { return JSON.parse(await req.text()) || {}; } catch (_) { return {}; } };
  const p = parts[1] || '';
  if (p === 'start' && req.method === 'POST') return json(await startSignIn(env, await read(), req), 200, h);
  if (p === 'verify' && req.method === 'POST') return json(await verifySignIn(env, await read(), req), 200, h);
  const me = await staffFromReq(env, req);
  if (p === 'me' && req.method === 'GET') return me ? json({ ok: true, email: me.email, role: me.role }, 200, h) : json({ ok: false }, 401, h);
  if (p === 'signout' && req.method === 'POST') { if (me) await env.STATE.delete(`auth/sess/${me.id}.json`); return json({ ok: true }, 200, h); }
  if (!me || me.role !== 'admin') return json({ error: 'admin only' }, 403, h);
  if (p === 'sessions' && parts.length === 2 && req.method === 'GET') {
    const l = await env.STATE.list({ prefix: 'auth/sess/', limit: 500 });
    const out = [];
    for (const o of l.objects) { const s = await getJSON(env, o.key); if (s) out.push({ id: o.key.split('/').pop().replace(/\.json$/, '').slice(0, 16), email: s.email, created: s.created, lastSeen: s.lastSeen, ua: s.ua, me: o.key.includes(me.id) }); }
    return json(out.sort((a, b) => b.lastSeen - a.lastSeen), 200, h);
  }
  if (p === 'sessions' && /^[a-f0-9]{16}$/.test(parts[2] || '') && parts[3] === 'revoke' && req.method === 'POST') {
    const l = await env.STATE.list({ prefix: `auth/sess/${parts[2]}`, limit: 2 });
    for (const o of l.objects) await env.STATE.delete(o.key);
    await logEvent(env, { kind: 'revoked', email: me.email });
    return json({ ok: true }, 200, h);
  }
  if (p === 'lock' && req.method === 'POST') {
    const b = await read();
    await putJSON(env, 'auth/lock.json', { on: !!b.on, at: Date.now(), by: me.email });
    await logEvent(env, { kind: b.on ? 'locked' : 'unlocked', email: me.email });
    return json({ ok: true, on: !!b.on }, 200, h);
  }
  if (p === 'staff' && req.method === 'GET') return json(await staffList(env), 200, h);
  if (p === 'staff' && req.method === 'PUT') {
    const b = await read();
    const list = (Array.isArray(b) ? b : []).slice(0, 20).map(s => ({ email: norm(s && s.email), role: s && s.role === 'admin' ? 'admin' : 'coach' })).filter(s => EMAIL_RE.test(s.email));
    await putJSON(env, 'auth/staff.json', list);
    await logEvent(env, { kind: 'staff_changed', email: me.email });
    return json(await staffList(env), 200, h);
  }
  if (p === 'log' && req.method === 'GET') {
    const l = await env.STATE.list({ prefix: 'auth/log/', limit: 1000 });
    const keys = l.objects.slice(-50).reverse();
    const out = [];
    for (const o of keys) { const e = await getJSON(env, o.key); if (e) out.push(e); }
    return json(out, 200, h);
  }
  return json({ error: 'not found' }, 404, h);
}
