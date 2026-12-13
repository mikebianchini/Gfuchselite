// Private athlete intake links (Dec 2026).
// Gina makes a link in the app (POST /intake-admin/create, staff only) and sends it to one family.
// The family opens https://data.gfuchselite.com/intake/<token>, fills in the form, and submits ONCE: the link then shows
// "already used" (it also stops working after INTAKE_DAYS, default 14). The submission waits in R2 until Gina approves or
// declines it in the app, which creates the athlete. Nothing about the family is logged; resolved requests are deleted.
//
// R2 keys: intake/links/<token>.json, intake/used/<token> (created only if absent = single use), intake/subs/<id>.json,
// intake/rl/<hash>-<hour> (rate-limit counters).
import { sendEmail, layout, para, coachEmail } from './email.js';
import { staffFromReq } from './auth.js';

const TOK = /^[a-z0-9]{32}$/;
const SUB_ID = /^[a-z0-9]{10,40}$/;
const ROW = 'rows/main_v2.json';
const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const getJSON = async (env, key) => { const o = await env.STATE.get(key); return o ? o.json() : null; };
const putJSON = (env, key, obj) => env.STATE.put(key, JSON.stringify(obj), { httpMetadata: { contentType: 'application/json' } });
const clip = (v, n) => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, n);
const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
const days = (env) => Math.max(1, Math.min(60, Number(env.INTAKE_DAYS || 14)));
const randTok = () => { const a = new Uint8Array(32); crypto.getRandomValues(a); return Array.from(a, b => (b % 36).toString(36)).join(''); };
const sha = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map(b => b.toString(16).padStart(2, '0')).join('');
const APP = (env) => String(env.APP_URL || 'https://app.gfuchselite.com/').replace(/\/?$/, '/');

// At most `max` requests per IP per hour (the IP is hashed, never stored raw).
async function limited(env, req, scope, max) {
  const ip = req.headers.get('CF-Connecting-IP') || 'x';
  const key = `intake/rl/${(await sha(scope + ip)).slice(0, 24)}-${Math.floor(Date.now() / 3600000)}`;
  const cur = Number((await getJSON(env, key) || {}).n || 0);
  if (cur >= max) return true;
  await putJSON(env, key, { n: cur + 1 });
  return false;
}

const SHELL = (title, inner, status = 200) => new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1"><title>${esc(title)}</title><meta name="robots" content="noindex,nofollow"><meta name="color-scheme" content="light dark"><style>
:root{--bg:#eef1f4;--card:#fff;--ink:#010101;--mut:#5b6672;--line:#d6dbe1;--soft:#f3f5f7}
@media (prefers-color-scheme:dark){:root{--bg:#0b0f14;--card:#141a21;--ink:#f3f5f7;--mut:#9aa6b2;--line:#2a333d;--soft:#1b222a}}
*{box-sizing:border-box}body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:var(--bg);color:var(--ink);padding:20px;min-height:100vh}
.c{background:var(--card);border-radius:24px;max-width:460px;margin:0 auto;padding:24px;box-shadow:0 10px 30px rgba(0,0,0,.08)}
.logo{display:block;background:#fff;border-radius:16px;padding:10px 14px;margin:0 auto 18px;width:max-content;max-width:100%}.logo img{display:block;height:64px;width:auto;max-width:100%}
h1{font-size:22px;margin:0 0 4px;text-align:center}p{color:var(--mut);margin:6px 0 0;line-height:1.45}.lead{text-align:center;margin-bottom:6px}
h2{font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:var(--mut);margin:22px 0 2px;font-weight:800}
label{display:block;margin-top:12px;font-size:13px;font-weight:700;color:var(--mut)}label i{font-style:normal;font-weight:500}
input,select,textarea{display:block;width:100%;margin-top:5px;font:inherit;font-size:16px;color:var(--ink);background:var(--soft);border:1.5px solid var(--line);border-radius:14px;padding:13px 14px;min-height:50px;-webkit-appearance:none;appearance:none}
textarea{min-height:88px;resize:vertical}input:focus,select:focus,textarea:focus{outline:2px solid #D5FF5F;border-color:#010101}
.two{display:grid;grid-template-columns:1fr 1fr;gap:10px}
button{margin-top:22px;width:100%;height:54px;border:0;border-radius:16px;background:#010101;color:#D5FF5F;font-size:16px;font-weight:800;cursor:pointer}button:disabled{opacity:.6}
@media (prefers-color-scheme:dark){button{background:#D5FF5F;color:#010101}}
#err{display:none;margin-top:14px;background:#fee2e2;color:#b91c1c;border-radius:12px;padding:10px 12px;font-size:14px;font-weight:700}
.n{margin-top:12px;font-size:12.5px;color:var(--mut);text-align:center}.hp{position:absolute;left:-9999px;height:0;width:0;overflow:hidden}
.ok{width:56px;height:56px;border-radius:50%;background:#D5FF5F;color:#010101;font-size:28px;font-weight:800;display:flex;align-items:center;justify-content:center;margin:6px auto 14px}
</style></head><body><div class="c"><div class="logo"><img src="https://app.gfuchselite.com/assets/logos/fuchs-elite-full-logo.svg" alt="Gina Fuchs Elite Fastpitch"></div>${inner}</div></body></html>`,
  { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'no-referrer' } });

const note = (title, msg, status = 200, ok = false) => SHELL(title, `${ok ? '<div class="ok">✓</div>' : ''}<h1>${esc(title)}</h1><p class="lead">${esc(msg)}</p>`, status);

function formPage(link) {
  const yr = new Date().getFullYear();
  const years = Array.from({ length: 14 }, (_, i) => yr + i);
  const hi = link.label ? `<p class="lead">For ${esc(link.label)}</p>` : '';
  return SHELL('Athlete information', `<h1>Tell Coach Gina about your athlete</h1>${hi}<p class="lead">Fill this in once. Coach Gina reviews it and, when approved, sets up the athlete's access to the app.</p>
<form id="f" autocomplete="on" novalidate>
<h2>Athlete</h2>
<div class="two"><label>First name *<input name="firstName" maxlength="40" autocomplete="given-name" required></label><label>Last name *<input name="lastName" maxlength="40" autocomplete="family-name" required></label></div>
<label>Grad year *<select name="gradYear" required><option value="">Choose…</option>${years.map(y => `<option>${y}</option>`).join('')}</select></label>
<div class="two"><label>Position <i>(optional)</i><input name="position" maxlength="30" placeholder="SS, P, C…"></label><label>Bats / throws <i>(optional)</i><input name="batsThrows" maxlength="12" placeholder="R / R"></label></div>
<label>Travel team <i>(optional)</i><input name="team" maxlength="60"></label>
<label>School <i>(optional)</i><input name="school" maxlength="60"></label>
<label>Athlete email <i>(optional)</i><input name="playerEmail" type="email" inputmode="email" maxlength="120" autocomplete="email"></label>
<label>Athlete phone <i>(optional)</i><input name="playerPhone" type="tel" inputmode="tel" maxlength="20"></label>
<h2>Parent / guardian</h2>
<label>Name <i>(optional)</i><input name="parentName" maxlength="80" autocomplete="name"></label>
<label>Email *<input name="parentEmail" type="email" inputmode="email" maxlength="120" required></label>
<label>Phone <i>(optional)</i><input name="parentPhone" type="tel" inputmode="tel" maxlength="20" autocomplete="tel"></label>
<p style="font-size:12.5px">The app signs people in by email, so we need an email for the athlete or a parent.</p>
<h2>Anything else?</h2>
<label>Goals, injuries or questions <i>(optional)</i><textarea name="notes" maxlength="600"></textarea></label>
<div class="hp" aria-hidden="true"><label>Website<input name="website" tabindex="-1" autocomplete="off"></label></div>
<div id="err" role="alert"></div>
<button type="submit" id="go">Send to Coach Gina</button>
<div class="n">This link works once. After you send, it stops working.</div></form>
<script>(function(){var f=document.getElementById('f'),e=document.getElementById('err'),b=document.getElementById('go');
function show(m){e.textContent=m;e.style.display=m?'block':'none';}
f.addEventListener('submit',async function(ev){ev.preventDefault();show('');var d={};new FormData(f).forEach(function(v,k){d[k]=String(v).trim();});
if(!d.firstName||!d.lastName||!d.gradYear){show('Please fill in the athlete\\'s name and grad year.');return;}
var em=/^[^\\s@<>,;]+@[^\\s@<>,;]+\\.[^\\s@<>,;]+$/;if(!em.test(d.parentEmail||'')&&!em.test(d.playerEmail||'')){show('Add a parent or athlete email.');return;}
b.disabled=true;b.textContent='Sending…';
try{var r=await fetch(location.pathname,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(d)});var o=await r.json().catch(function(){return{};});
if(o.ok){document.querySelector('.c').innerHTML=${JSON.stringify('<div class="logo"><img src="https://app.gfuchselite.com/assets/logos/fuchs-elite-full-logo.svg" alt="Gina Fuchs Elite Fastpitch"></div><div class="ok">✓</div><h1>Thank you!</h1><p class="lead">Coach Gina has your information. She will be in touch once she has reviewed it. You can close this page.</p>')};return;}
b.disabled=false;b.textContent='Send to Coach Gina';
show(o.error==='used'?'This link was already used.':o.error==='expired'?'This link has expired. Ask Coach Gina for a new one.':o.error==='slow'?'Too many tries. Please wait a while and try again.':o.error==='invalid'?(o.message||'Please check the form.'):'Something went wrong. Please try again.');
}catch(x){b.disabled=false;b.textContent='Send to Coach Gina';show('Could not reach the server. Check your connection and try again.');}});})();</script>`);
}

async function linkState(env, token) {
  const link = await getJSON(env, `intake/links/${token}.json`);
  if (!link || link.revoked) return { err: 'gone' };
  if (await env.STATE.head(`intake/used/${token}`)) return { err: 'used' };
  if (Date.now() > Number(link.expires || 0)) return { err: 'expired' };
  return { link };
}

function clean(b) {
  const d = {
    firstName: clip(b.firstName, 40), lastName: clip(b.lastName, 40), gradYear: Math.round(Number(b.gradYear)),
    position: clip(b.position, 30), batsThrows: clip(b.batsThrows, 12), team: clip(b.team, 60), school: clip(b.school, 60),
    playerEmail: clip(b.playerEmail, 120).toLowerCase(), playerPhone: clip(b.playerPhone, 20).replace(/[^0-9+()\-.\s]/g, ''),
    parentName: clip(b.parentName, 80), parentEmail: clip(b.parentEmail, 120).toLowerCase(), parentPhone: clip(b.parentPhone, 20).replace(/[^0-9+()\-.\s]/g, ''),
    notes: clip(b.notes, 600)
  };
  const yr = new Date().getFullYear();
  if (!d.firstName || !d.lastName) return { error: 'Please fill in the athlete\'s name.' };
  if (!(d.gradYear >= yr - 1 && d.gradYear <= yr + 15)) return { error: 'Pick a grad year from the list.' };
  if (d.playerEmail && !EMAIL_RE.test(d.playerEmail)) return { error: 'That athlete email does not look right.' };
  if (d.parentEmail && !EMAIL_RE.test(d.parentEmail)) return { error: 'That parent email does not look right.' };
  if (!d.playerEmail && !d.parentEmail) return { error: 'Add a parent or athlete email.' };
  return { d };
}

async function submit(env, req, token) {
  if (await limited(env, req, 'sub', 8)) return Response.json({ ok: false, error: 'slow' }, { status: 429 });
  const st = await linkState(env, token);
  if (st.err) return Response.json({ ok: false, error: st.err === 'gone' ? 'expired' : st.err }, { status: 410 });
  let b; try { const t = await req.text(); if (t.length > 8000) throw 0; b = JSON.parse(t); } catch (_) { return Response.json({ ok: false, error: 'invalid', message: 'Please check the form.' }, { status: 400 }); }
  if (!b || typeof b !== 'object') return Response.json({ ok: false, error: 'invalid' }, { status: 400 });
  if (b.website) return Response.json({ ok: true });   // honeypot: pretend success, store nothing
  const c = clean(b);
  if (c.error) return Response.json({ ok: false, error: 'invalid', message: c.error }, { status: 400 });
  // single use: only the first writer of intake/used/<token> wins
  const claimed = await env.STATE.put(`intake/used/${token}`, JSON.stringify({ at: Date.now() }), { onlyIf: { etagDoesNotMatch: '*' } });
  if (!claimed) return Response.json({ ok: false, error: 'used' }, { status: 409 });
  const id = randTok().slice(0, 20);
  await putJSON(env, `intake/subs/${id}.json`, { id, at: Date.now(), status: 'pending', label: st.link.label || '', data: c.d });
  try {
    const data = await getJSON(env, ROW);
    const to = data && coachEmail(env, data);
    if (to && !(data.cal && data.cal.coachEmailAlerts === false)) {
      const title = 'New athlete request';
      const body = `${c.d.firstName} ${c.d.lastName[0]}. (Grad year ${c.d.gradYear}) filled in their information. Open Athletes to review and approve.`;
      await sendEmail(env, data, { to: [to], subject: title, html: layout(title, para(body), { label: 'Open the app', url: APP(env) }), text: `${title}\n\n${body}\n\n${APP(env)}`, key: `intake-${id}`, type: 'booking' });
    }
  } catch (_) {}
  return Response.json({ ok: true });
}

// Public: /intake/<token>
export async function intakePublic(env, req, token) {
  if (!TOK.test(token)) return note('Link not found', 'Check the link Coach Gina sent you.', 404);
  if (req.method === 'POST') return submit(env, req, token);
  if (req.method !== 'GET') return note('Not allowed', '', 405);
  if (await limited(env, req, 'view', 60)) return note('Slow down', 'Please wait a while and try again.', 429);
  const st = await linkState(env, token);
  if (st.err === 'used') return note('Already sent', 'This link was already used, so it no longer works. If you need to change something, contact Coach Gina.', 410);
  if (st.err === 'expired') return note('Link expired', 'This link has expired. Ask Coach Gina for a new one.', 410);
  if (st.err) return note('Link not found', 'Check the link Coach Gina sent you, or ask her for a new one.', 404);
  return formPage(st.link);
}

// Staff only: /intake-admin/create (POST {label}), /pending (GET), /<id>/resolve (POST {status}), /revoke (POST {token})
export async function intakeAdmin(env, req, parts, h, isAdmin) {
  const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...h, 'Content-Type': 'application/json' } });
  if (!isAdmin && !(await staffFromReq(env, req))) return J({ error: 'sign in required', signin: 1 }, 401);
  const op = parts[1];
  if (op === 'create' && req.method === 'POST') {
    let b = {}; try { b = JSON.parse(await req.text()) || {}; } catch (_) {}
    const token = randTok(), now = Date.now();
    const expires = now + days(env) * 86400000;
    await putJSON(env, `intake/links/${token}.json`, { token, created: now, expires, label: clip(b.label, 60) });
    return J({ ok: true, token, expires, url: `${new URL(req.url).origin}/intake/${token}` });
  }
  if (op === 'pending' && req.method === 'GET') {
    const l = await env.STATE.list({ prefix: 'intake/subs/', limit: 200 });
    const out = [];
    for (const o of l.objects) { const s = await getJSON(env, o.key); if (s && s.status === 'pending') out.push(s); }
    out.sort((a, b) => b.at - a.at);
    return J({ ok: true, items: out });
  }
  if (SUB_ID.test(op || '') && parts[2] === 'resolve' && req.method === 'POST') {
    // The app has already created (or skipped) the athlete; the request and its personal details are deleted here.
    await env.STATE.delete(`intake/subs/${op}.json`);
    return J({ ok: true });
  }
  return J({ error: 'not found' }, 404);
}
