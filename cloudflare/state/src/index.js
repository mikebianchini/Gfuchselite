// GF Elite state Worker: the app's synced JSON documents, stored in a private R2 bucket.
// Replaces the Supabase `gfuchs_state` table. Same model: one document per id, last write wins
// (the app already merges the latest cloud copy into its own before every write).
//
//   GET    /row/:id        -> the stored JSON document (404 if none). Header x-updated-at.
//   HEAD   /row/:id        -> headers only (x-updated-at, etag) for cheap change checks
//   PUT    /row/:id        -> store the JSON document (origin-restricted, or x-admin-key)
//   GET/HEAD/PUT /family/:token -> one family's slice of main_v2 (family.js; the token is the family link)
//   POST   /family-link    -> { email }: emails that family their Hub link(s) if the address is on an APPROVED athlete; else status not_approved
//   /auth/*                -> Gina + admin sign-in with magic links (auth.js)
//   POST   /mcp           -> read-only MCP tools for Claude/Gemini (mcp.js; Bearer MCP_TOKEN secret, off until set)
//   POST   /hit            -> one anonymous visit ping (app origin only); GET /metrics = admin only (metrics.js)
//   POST   /errlog         -> the app reports an error (app origin only); GET/DELETE = admin only (errlog.js)
//   GET    /health         -> { ok: true }
//   /intake/:token         -> private athlete intake form, single use (intake.js); /intake-admin/* = staff tools
//   /join                  -> the same form, public, linked from the website (intake.js)
//   /notify/*              -> email notifications + 6 PM reminders (email.js), text reminders (sms.js)
//   POST   /sms/inbound    -> SMS provider webhook: replies + STOP/START (signature-checked; sms.js)
//   GET    /snaps/:id      -> list of rolling snapshots (admin key)
//   GET    /snap/:id/:name -> one snapshot (admin key)
//
// Keys are only ever `rows/<id>.json` and `snaps/<id>/<name>.json`; ids are [A-Za-z0-9_-].
import { APPLE_DOMAIN_FILE } from './applepay.js';
import { sendCardDueNotices } from './carddue.js';
import { feePct, feeCentsFor, inAppReady, clv, idempotencyKey } from './inappcfg.js';
import { publicKinds } from './emailtpl.js';
import { sendTestTemplate, emailForNotification, sendTomorrowReminders, sendPushReminders, sendTestEmail, sendTestReminder, reminderLog, sendEmail, layout, para, COACH_FOOTER, coachEmail, athleteEmails, famLink } from './email.js';
import { FAM_TOKEN_RE, buildFamilySlice, applyFamilyPut } from './family.js';
import { authRoute, staffFromReq, lockOn } from './auth.js';
import { errlogReport, errlogAdmin } from './errlog.js';
import { metricsHit, metricsAdmin } from './metrics.js';
import { aiSchedule, aiRoster } from './ai.js';
import { mcpRoute } from './mcp.js';
import { oauthRoute } from './mcpauth.js';
import { familyAthletes, athleteApproved } from './family.js';
import { smsProvider, smsSettings, sendDueTextReminders, sendTestText, smsLog, smsOptouts, smsInbound, previewTextNotice, sendTextNotice } from './sms.js';
import { intakePublic, intakeAdmin, intakeJoin } from './intake.js';
import { schedSharePublic, schedShareAdmin } from './schedshare.js';
import { previewWaitlistText, sendWaitlistText } from './waitlist.js';
import { hxStaffRoute, hxFamilyLinks, hxPublicGet } from './hitrax.js';
import { hxReadRoute } from './hxvision.js';
import { handleHitraxEmail, hxInboxRoute } from './hxmail.js';

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SNAP_RE = /^[0-9TZ-]{8,40}$/;
const MAX_BYTES = 50 * 1024 * 1024;
const ROW_MAIN = 'rows/main_v2.json';

function cors(env, req) {
  const origin = req.headers.get('Origin') || '';
  const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  const ok = allowed.includes(origin);
  return {
    originOk: ok,
    h: {
      'Access-Control-Allow-Origin': ok ? origin : 'null',
      'Access-Control-Allow-Methods': 'GET,HEAD,PUT,POST,DELETE,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type,x-admin-key,x-gfe-key,x-gfe-session,x-gfe-family',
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


// ---- family link routes (see family.js) ----
async function familyRoute(env, ctx, req, token, h) {
  const key = ROW_MAIN;
  if (req.method === 'HEAD') {
    const o = await env.STATE.head(key);
    return new Response(null, { status: o ? 200 : 404, headers: { ...h, 'x-updated-at': String(((o || {}).customMetadata || {}).updatedAt || '') } });
  }
  if (req.method === 'GET') {
    const o = await env.STATE.get(key);
    if (!o) return json({ error: 'not found' }, 404, h);
    const slice = buildFamilySlice(await o.json(), token);
    if (!slice) return json({ error: 'link not found' }, 404, h);
    // "Last active on Portal" (coach only): remember when this family link was last opened, at most once every 5 minutes.
    // Kept in its own file, never in the family slice or main_v2, so families can't see it. Read by /portal-seen (staff).
    try {
      const seenKey = `family/seen/${token}.json`;
      const prev = await getJSON(env, seenKey);
      if (!prev || !(Date.now() - Number(prev.at || 0) < 5 * 60000)) {
        const w = env.STATE.put(seenKey, JSON.stringify({ at: Date.now() }));
        if (ctx) ctx.waitUntil(w); else await w;
      }
    } catch (_) {}
    return new Response(JSON.stringify(slice), { status: 200, headers: { ...h, 'Content-Type': 'application/json', 'x-updated-at': String((o.customMetadata || {}).updatedAt || '') } });
  }
  if (req.method === 'PUT') {
    if (Number(req.headers.get('content-length') || 0) > 5 * 1024 * 1024) return json({ error: 'too large' }, 413, h);
    let inc; try { inc = JSON.parse(await req.text()); } catch (_) { return json({ error: 'invalid json' }, 400, h); }
    if (!inc || typeof inc !== 'object') return json({ error: 'invalid' }, 400, h);
    // read, apply, write only if nobody else wrote in between (retry a few times)
    for (let attempt = 0; attempt < 4; attempt++) {
      const o = await env.STATE.get(key);
      if (!o) return json({ error: 'not found' }, 404, h);
      const data = await o.json();
      const res = applyFamilyPut(data, token, inc);
      if (!res) return json({ error: 'link not found' }, 404, h);
      if (!res.changed) return json({ ok: true, changed: false, updated_at: String((o.customMetadata || {}).updatedAt || '') }, 200, h);
      const updatedAt = String(data._updatedAt);
      try { await snapshotPrevious(env, 'main_v2'); } catch (_) {}
      const put = await env.STATE.put(key, JSON.stringify(data), { onlyIf: { etagMatches: o.etag }, httpMetadata: { contentType: 'application/json' }, customMetadata: { updatedAt } });
      if (!put) continue; // someone else saved first: start over from their copy
      if (res.emailChanges.length) {
        const job = emailChangeNotices(env, data, res.emailChanges);
        if (ctx) ctx.waitUntil(job); else await job;
      }
      return json({ ok: true, changed: true, updated_at: updatedAt }, 200, h);
    }
    return json({ error: 'busy, try again' }, 409, h);
  }
  return json({ error: 'not found' }, 404, h);
}

// "Email me my link": a family types the email on their athlete's profile and gets their Hub link (one email, every
// athlete on that address). Only approved athletes get it; anyone else is told to ask Gina for approval (Mike, Dec 8 2026).
// Answers: { ok, status: 'sent' | 'not_approved' | 'limit' }
async function sendFamilyLinks(env, emailIn, ip, codeIn) {
  const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
  const email = String(emailIn || '').trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return { ok: false, error: 'Enter a valid email.' };
  const hour = Math.floor(Date.now() / 3600000);
  // at most 20 lookups per network per hour, so nobody can test a list of emails
  if (ip) {
    const ipKey = `family-link/rl/ip_${encodeURIComponent(ip)}_${hour}`;
    const m = Number((await env.STATE.get(ipKey).then(o => o && o.text())) || 0);
    if (m >= 20) return { ok: true, status: 'limit' };
    await env.STATE.put(ipKey, String(m + 1));
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const o = await env.STATE.get(ROW_MAIN); if (!o) return { ok: true, status: 'not_approved' };
    const data = await o.json();
    const aths = (data.athletes || []).filter(a => athleteApproved(a, data) && athleteEmails(a).includes(email));
    if (!aths.length) return { ok: true, status: 'not_approved' };
    // App Store review sign-in: one demo email + a code from secrets (DEMO_EMAIL, DEMO_CODE). Reviewers can't read email, so the code returns the demo athlete's link directly. Unset secrets = off.
    const demoCode = String(codeIn || '').trim();
    if (demoCode && env.DEMO_EMAIL && env.DEMO_CODE && email === String(env.DEMO_EMAIL).trim().toLowerCase() && demoCode === String(env.DEMO_CODE).trim()) {
      const a = aths[0];
      if (!a.famToken) {
        const r = new Uint8Array(9); crypto.getRandomValues(r); a.famToken = [...r].map(x => x.toString(36).padStart(2, '0')).join('').slice(0, 14); a._modifiedAt = Date.now();
        data._updatedAt = new Date().toISOString();
        const put = await env.STATE.put(ROW_MAIN, JSON.stringify(data), { onlyIf: { etagMatches: o.etag }, httpMetadata: { contentType: 'application/json' }, customMetadata: { updatedAt: data._updatedAt } });
        if (!put) continue;
      }
      return { ok: true, status: 'demo', link: famLink(env, a) };
    }
    if (!env.RESEND_API_KEY) return { ok: true, status: 'sent' };
    // at most 3 emails per address per hour
    const hourKey = `family-link/rl/${encodeURIComponent(email)}_${hour}`;
    const n = Number((await env.STATE.get(hourKey).then(o => o && o.text())) || 0);
    if (n >= 3) return { ok: true, status: 'limit' };
    // approved athletes Gina hasn't made a link for yet get one now (same format as the app's)
    let minted = false;
    for (const a of aths) if (!a.famToken) { const r = new Uint8Array(9); crypto.getRandomValues(r); a.famToken = [...r].map(x => x.toString(36).padStart(2, '0')).join('').slice(0, 14); a._modifiedAt = Date.now(); minted = true; }
    if (minted) {
      data._updatedAt = new Date().toISOString();
      const put = await env.STATE.put(ROW_MAIN, JSON.stringify(data), { onlyIf: { etagMatches: o.etag }, httpMetadata: { contentType: 'application/json' }, customMetadata: { updatedAt: data._updatedAt } });
      if (!put) continue;
    }
    await env.STATE.put(hourKey, String(n + 1));
    const firsts = aths.map(a => String(a.name || '').split(' ')[0]).filter(Boolean);
    const title = aths.length > 1 ? 'Your Portal links' : `${firsts[0] || 'Your'}'s Portal link`;
    const lines = aths.map(a => `${a.name || 'Athlete'}: ${famLink(env, a)}`);
    const intro = 'Tap the button to open the Portal. Your phone will remember it, so you only need to do this once per device.';
    const html = layout(title, para(intro) + (aths.length > 1 ? aths.map(a => `<p style="margin:10px 0"><a href="${famLink(env, a).replace(/"/g, '&quot;')}" style="font-weight:800;color:#0a0a0a">Open ${String(a.name || 'Athlete').replace(/[<>&"]/g, '')}'s Hub</a></p>`).join('') : ''), aths.length === 1 ? { label: `Open ${firsts[0] || 'the'} Hub`, url: famLink(env, aths[0]) } : null);
    await sendEmail(env, data, { to: email, subject: title, html, text: [title, '', intro, '', ...lines].join('\n'), type: 'confirmation' }).catch(() => {});
    return { ok: true, status: 'sent' };
  }
  return { ok: true, status: 'sent' };
}

// A family changed an email on their profile: tell Gina + the admin, and the OLD address. (Approved Dec 2026.)
async function emailChangeNotices(env, data, changes) {
  if (!env.RESEND_API_KEY) return;
  const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
  const LABEL = { parentEmail: 'parent email', parent2Email: 'second parent email', playerEmail: 'athlete email', email: 'email' };
  const staff = [...new Set([coachEmail(env, data), String(env.ADMIN_EMAIL || '').trim()].filter(e => EMAIL_RE.test(e)))];
  for (const c of changes) {
    const name = String(c.athlete.name || 'An athlete');
    const first = name.split(' ')[0];
    const stamp = Date.now();
    if (staff.length) {
      const t = `${name} changed their ${LABEL[c.field] || 'email'}`;
      const b = `${name}'s ${LABEL[c.field] || 'email'} was changed from the family link.\nOld: ${c.from || '(none)'}\nNew: ${c.to || '(removed)'}`;
      await sendEmail(env, data, { to: staff, subject: t, html: layout(t, para(b), null, { footer: COACH_FOOTER }), text: b, key: `emchg-staff-${c.athlete.id}-${c.field}-${stamp}`, type: 'booking' }).catch(() => {});
    }
    if (EMAIL_RE.test(c.from)) {
      const t = `The email on ${first}'s account was changed`;
      const b = `The ${LABEL[c.field] || 'email'} on ${first}'s Gina Fuchs Elite account was changed from ${c.from} to ${c.to || '(removed)'}.\nIf you made this change, you don't need to do anything. If you didn't, reply to this email and Coach Gina will fix it.`;
      await sendEmail(env, data, { to: c.from, subject: t, html: layout(t, para(b), null, { footer: 'This is a security email. If you did not expect it, you can ignore it or reply to let us know.' }), text: b, key: `emchg-old-${c.athlete.id}-${c.field}-${stamp}`, type: 'schedule' }).catch(() => {});
    }
  }
  // log it in the app's notifications so Gina sees it on her bell too
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const o = await env.STATE.get(ROW_MAIN); if (!o) return;
      const d = await o.json();
      d.notifications = Array.isArray(d.notifications) ? d.notifications : [];
      for (const c of changes) {
        const at = Date.now();
        d.notifications.unshift({ id: `ntf-emchg-${at}-${Math.random().toString(36).slice(2, 6)}`, at, type: 'email_change', audience: 'coach', athleteId: c.athlete.id, athleteName: c.athlete.name || '',
          title: `${c.athlete.name || 'An athlete'} changed their email`, body: `${c.from || '(none)'} → ${c.to || '(removed)'}`, tab: 'home', channels: { inapp: true, email: true, push: false }, emailSent: 1, _modifiedAt: at });
      }
      d._updatedAt = new Date().toISOString();
      const put = await env.STATE.put(ROW_MAIN, JSON.stringify(d), { onlyIf: { etagMatches: o.etag }, httpMetadata: { contentType: 'application/json' }, customMetadata: { updatedAt: d._updatedAt } });
      if (put) return;
    }
  } catch (_) {}
}

// ---- Clover online card payments ----
// The app saves a "pay intent" (which sessions, how much by card) under an unguessable token and puts
// https://data.gfuchselite.com/pay/<token> in reminders and recap pages. Opening it shows a summary; tapping
// Pay creates a fresh Clover Hosted Checkout (those expire after 15 min) and redirects there. Clover's
// webhook (signed with CLOVER_WEBHOOK_SECRET) then records a "paid" event the app picks up and applies.
// Secrets: CLOVER_PRIVATE_KEY, CLOVER_WEBHOOK_SECRET. Vars: CLOVER_MERCHANT_ID, CLOVER_API_HOST.
const TOK_RE = /^[a-z0-9]{12,40}$/;
const getJSON = async (env, key) => { const o = await env.STATE.get(key); return o ? o.json() : null; };
const putJSON = (env, key, obj) => env.STATE.put(key, JSON.stringify(obj), { httpMetadata: { contentType: 'application/json' } });
const money = (c) => '$' + (Number(c || 0) / 100).toFixed(2).replace(/\.00$/, '');
const escH = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function page(title, inner, status = 200) {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1"><title>${escH(title)}</title>
<meta name="robots" content="noindex"><style>
body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#eef1f4;color:#010101;display:block;min-height:100vh;padding:20px;box-sizing:border-box}
.c{background:#fff;border-radius:24px;max-width:420px;width:100%;margin:0 auto;padding:24px;box-sizing:border-box;box-shadow:0 10px 30px rgba(0,0,0,.08)}
h1{font-size:22px;margin:0 0 4px}p{color:#4b5563;margin:6px 0 0;line-height:1.45}.b{font-size:12px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:#6b7280}
.r{display:flex;justify-content:space-between;gap:12px;padding:10px 0;border-bottom:1px solid #eef0f2;font-weight:600}.r em{display:block;font-style:normal;color:#6b7280;font-size:13px;font-weight:500}
.t{display:flex;justify-content:space-between;margin-top:12px;font-size:20px;font-weight:800}
input,select,textarea{font-size:16px}
button{margin-top:18px;width:100%;height:52px;border:0;border-radius:16px;background:#010101;color:#D5FF5F;font-size:16px;font-weight:800;cursor:pointer}
.n{margin-top:12px;font-size:12.5px;color:#6b7280;text-align:center}
.u{background:#fef3c7;color:#92400e;border-radius:12px;padding:8px 10px;font-size:13.5px}.done{display:block;margin-top:18px;height:52px;line-height:52px;border-radius:16px;background:#010101;color:#D5FF5F;font-size:16px;font-weight:800;text-align:center;text-decoration:none}.k{display:block;margin-top:16px;text-align:center;color:#010101;font-weight:700;font-size:14px}</style></head><body><div class="c">${inner}</div></body></html>`,
    { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' } });
}
const brand = '<div class="b">Gina Fuchs Elite Fastpitch</div>';
const contactLine = '<div class="n" style="margin-top:18px">Questions? Text/Call Gina - <a href="sms:4124209160" style="color:inherit">412-420-9160</a> · <a href="mailto:gina@gfuchselite.com" style="color:inherit">gina@gfuchselite.com</a></div>';
async function hmacHex(secret, msg) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(msg));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('');
}
const pick = (o, ...names) => { for (const n of names) { if (o && o[n] !== undefined) return o[n]; } return undefined; };

// Which intent items are still owed. pay/open.json is published by Gina's app (every ledger key it knows,
// and the open ones with today's card price in cents). pay/paidkeys/<key> is written when Clover confirms.
async function openItems(env, intent, keepAmount = false) {
  const open = await getJSON(env, 'pay/open.json');
  const out = [];
  // keepAmount (in-app): amounts are CASH cents. Prefer what Gina's app published (openCash); else trust an in-app intent's own amounts;
  // an old hosted-checkout link only carries card prices, so its cash amount is unknown (null) and the page asks for a fresh link.
  const cashOf = (i) => { const oc = open && open.openCash && open.openCash[i.key]; return oc != null ? Math.round(Number(oc)) : (intent.mode === 'inapp' ? i.amountCents : null); };
  for (const i of intent.items || []) {
    if (!i.key) continue;
    if ((intent.paidKeys || []).includes(i.key)) continue;
    if (await env.STATE.head(`pay/paidkeys/${encodeURIComponent(i.key)}`)) continue;
    if (open && Array.isArray(open.known) && open.known.includes(i.key)) {
      const cur = open.open && open.open[i.key];
      if (cur === undefined) continue;                           // paid, waived or canceled since the link was made
      out.push(keepAmount ? { ...i, amountCents: cashOf(i) } : { ...i, amountCents: Math.round(Number(cur)) || i.amountCents });
    } else out.push(keepAmount ? { ...i, amountCents: cashOf(i) } : i);   // booked after Gina's app last published: trust the link
  }
  return out;
}
const itemRows = (items, who) => items.map(i => `<div class="r"><span>${escH(i.title)}<em>${escH([i.date, who].filter(Boolean).join(' · '))}</em></span><span>${money(i.amountCents)}</span></div>`).join('');
const backLink = '<a class="k" href="https://app.gfuchselite.com/">Back to the Gina Fuchs Elite app</a>';

async function payPage(env, req, token) {
  const url = new URL(req.url);
  const intent = await getJSON(env, `pay/intents/${token}.json`);
  if (!intent) return page('Payment link', `${brand}<h1>This link isn't active</h1><p>Ask Coach Gina to send a new payment link.</p>`, 404);
  const who = intent.athleteName || '';
  let done = url.searchParams.get('done');
  if (done && req.method === 'GET') {
    if (!/^[A-Za-z0-9-]{3,80}$/.test(done) || done === '1') done = intent.lastSid || '';   // Clover doesn't fill in {CHECKOUT_SESSION_ID}
    const map = done ? await getJSON(env, `pay/checkouts/${done}.json`) : null;
    if (map && !map.paidAt && map.token === token) await putJSON(env, `pay/returns/${done}.json`, { sid: done, token, keys: map.keys || [], amountCents: map.totalCents, athleteId: intent.athleteId, athleteName: who, at: Date.now() });
    const paid = map && map.paidAt;
    // This page stays until the family taps Done: no timer, no auto-redirect, so they can read the receipt.
    const keySet = new Set((map && map.keys) || []);
    const paidItems = (intent.items || []).filter(i => !keySet.size || keySet.has(i.key));
    const total = map ? map.totalCents : paidItems.reduce((n, i) => n + Number(i.amountCents || 0), 0);
    const ok = '<div style="width:56px;height:56px;border-radius:50%;background:#D5FF5F;color:#010101;font-size:28px;font-weight:800;display:flex;align-items:center;justify-content:center;margin:0 0 12px">✓</div>';
    return page('Thank you', `${brand}${ok}<h1>${paid ? 'Paid — thank you!' : 'Thank you!'}</h1><p>${paid ? `${money(map.totalCents)} was received by card.` : 'Clover is confirming your payment. Coach Gina will see it shortly. Your lessons are booked either way.'}</p>
${itemRows(paidItems, who)}${paidItems.length ? `<div class="t"><span>${paid ? 'Paid' : 'Total'}</span><span>${money(total)}</span></div>` : ''}
<a class="done" href="https://app.gfuchselite.com/?paid=1">Done</a><div class="n">Keep this page open as long as you like. Tap Done when you're ready.</div>`);
  }
  if (url.searchParams.get('failed')) {
    return page('Payment not completed', `${brand}<h1>Payment didn't go through</h1><p>No money was taken. You can try again below, or pay at your next session.</p>
<form method="post"><button type="submit">Try again</button></form>${backLink}`);
  }
  const items = await openItems(env, intent);
  const total = items.reduce((n, i) => n + Number(i.amountCents || 0), 0);
  if (!items.length) {
    return intent.paid || (intent.paidKeys || []).length
      ? page('Paid', `${brand}<h1>Paid — thank you!</h1><p>Everything on this link has been paid${who ? ` for ${escH(who)}` : ''}.</p>${itemRows(intent.items || [], who)}${backLink}`)
      : page('All set', `${brand}<h1>Nothing left to pay</h1><p>These sessions are already taken care of${who ? ` for ${escH(who)}` : ''}. Questions? Reply to Coach Gina's message.</p>${backLink}`);
  }
  const changed = items.length !== (intent.items || []).length || total !== intent.totalCents;
  // In-app payments on: show the card form on this page instead of redirecting to Clover Hosted Checkout.
  const rowData = await getJSON(env, ROW_MAIN);
  if (inAppReady(env, rowData)) {
    const ia = await openItems(env, intent, true);
    if (ia.some(i => i.amountCents === null)) return page('Link out of date', `${brand}<h1>This link is out of date</h1><p>Ask Coach Gina to send a new payment link.</p>${backLink}`, 410);
    const cashNow = ia.reduce((n, i) => n + i.amountCents, 0);
    return inAppPayPage(rowData, token, ia, who, ia.length !== (intent.items || []).length || (intent.totalCents != null && cashNow !== intent.totalCents));
  }
  const ready = env.CLOVER_PRIVATE_KEY && env.CLOVER_MERCHANT_ID;
  // ?go=1 (the app's own Pay buttons and checkout) skips the summary and goes straight to Clover.
  if (req.method === 'POST' || url.searchParams.get('go') === '1') {
    if (!ready) return page('Not available', `${brand}<h1>Online card payment isn't set up yet</h1><p>You can pay by cash or card at your next session.</p>`, 503);
    if (total < 50) return page('Not available', `${brand}<h1>Nothing to charge</h1><p>Ask Coach Gina for an updated link.</p>`, 400);
    const host = (env.CLOVER_API_HOST || 'https://api.clover.com').replace(/\/$/, '');
    const self = `${url.origin}/pay/${token}`;
    const nm = String(intent.payerName || '').trim().split(/\s+/);
    const customer = {};
    if (nm[0]) customer.firstName = nm[0].slice(0, 60);
    if (nm.length > 1) customer.lastName = nm.slice(1).join(' ').slice(0, 60);
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(intent.payerEmail || ''))) customer.email = String(intent.payerEmail).slice(0, 120);
    const body = {
      customer,
      redirectUrls: { success: `${self}?done=1`, failure: `${self}?failed=1` },
      shoppingCart: { lineItems: items.map(i => ({ name: `${i.title}${i.date ? ' – ' + i.date : ''}`.slice(0, 127), price: Math.round(Number(i.amountCents || 0)), unitQty: 1, note: String(who).slice(0, 127) })) }
    };
    const call = (b) => fetch(`${host}/invoicingcheckoutservice/v1/checkouts`, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json', 'X-Clover-Merchant-Id': env.CLOVER_MERCHANT_ID, authorization: `Bearer ${env.CLOVER_PRIVATE_KEY}` }, body: JSON.stringify(b) });
    let r = await call(body);
    let out = await r.json().catch(() => ({}));
    if ((!r.ok || !out.href) && Object.keys(customer).length) {         // retry without prefill if Clover rejects the customer details
      await putJSON(env, `pay/errors/${Date.now()}.json`, { token, status: r.status, out, stage: 'with-customer' });
      r = await call({ ...body, customer: {} }); out = await r.json().catch(() => ({}));
    }
    if (!r.ok || !out.href) {
      await putJSON(env, `pay/errors/${Date.now()}.json`, { token, status: r.status, out });
      return page('Try again', `${brand}<h1>Couldn't open checkout</h1><p>Please try again in a minute, or pay at your next session.</p>`, 502);
    }
    const sid = out.checkoutSessionId || String(out.href).split('/').pop();
    await putJSON(env, `pay/checkouts/${sid}.json`, { token, keys: items.map(i => i.key), totalCents: total, created: Date.now() });
    intent.lastSid = sid;
    await putJSON(env, `pay/intents/${token}.json`, intent);
    return Response.redirect(out.href, 303);
  }
  return page('Pay by card', `${brand}<h1>${money(total)} by card</h1><p>${who ? `For ${escH(who)}. ` : ''}You'll pay on Clover's secure page.</p>
${changed ? '<p class="u">Updated: anything already paid has been taken off.</p>' : ''}${itemRows(items, who)}
<div class="t"><span>Total</span><span>${money(total)}</span></div>
<form method="post"><button type="submit">Pay ${money(total)} securely</button></form><div class="n">Card details go to Clover, not this site.</div>${contactLine}`);
}

async function payWebhook(env, req) {
  const raw = await req.text();
  if (!env.CLOVER_WEBHOOK_SECRET) return new Response('not configured', { status: 503 });
  const hdr = req.headers.get('Clover-Signature') || req.headers.get('clover-signature') || '';
  const parts = Object.fromEntries(hdr.split(',').map(x => x.trim().split('=')).filter(x => x.length === 2));
  const want = parts.t ? await hmacHex(env.CLOVER_WEBHOOK_SECRET, `${parts.t}.${raw}`) : '';
  const tsMs = Number(parts.t) < 1e12 ? Number(parts.t) * 1000 : Number(parts.t);
  const stale = !Number.isFinite(tsMs) || Math.abs(Date.now() - tsMs) > 10 * 60 * 1000; // replay guard
  let same = want.length === String(parts.v1 || '').length; if (same) { let r = 0; for (let i = 0; i < want.length; i++) r |= want.charCodeAt(i) ^ parts.v1.charCodeAt(i); same = r === 0; }
  if (!parts.t || !parts.v1 || !same || stale) {
    await putJSON(env, `pay/webhook-rejected/${Date.now()}.json`, { why: !parts.t || !parts.v1 ? 'missing signature' : (!same ? 'bad signature' : 'stale timestamp'), headers: Object.fromEntries([...req.headers].filter(([k]) => !/cookie|authorization/i.test(k))), body: raw.slice(0, 4000) });
    return new Response(!parts.t || !parts.v1 ? 'missing signature' : 'bad signature', { status: 401 });
  }
  let msg; try { msg = JSON.parse(raw); } catch (_) { return new Response('bad json', { status: 400 }); }
  await putJSON(env, `pay/webhooks/${Date.now()}-${String(pick(msg, 'Id', 'id') || 'x')}.json`, msg);
  await applyWebhook(env, msg);
  return new Response('ok');
}

// Clover sends { type, id, merchantId, created, status, message, checkoutSessionId } (older docs: Type/Id/Data).
async function applyWebhook(env, msg) {
  const status = String(pick(msg, 'Status', 'status') || '').toUpperCase();
  const type = String(pick(msg, 'Type', 'type') || 'PAYMENT').toUpperCase();
  const paymentId = String(pick(msg, 'Id', 'id') || '');
  const sid = String(pick(msg, 'checkoutSessionId', 'CheckoutSessionId', 'Data', 'data') || '');
  if (type !== 'PAYMENT' || status !== 'APPROVED' || !sid) return false;
  const map = await getJSON(env, `pay/checkouts/${sid}.json`);
  if (!map || map.paidAt) return false;
  const intent = await getJSON(env, `pay/intents/${map.token}.json`);
  if (!intent) return false;
  const at = Date.now();
  const keys = Array.isArray(map.keys) ? map.keys : (intent.items || []).map(i => i.key).filter(Boolean);
  map.paidAt = at; map.paymentId = paymentId;
  await putJSON(env, `pay/checkouts/${sid}.json`, map);
  for (const k of keys) await putJSON(env, `pay/paidkeys/${encodeURIComponent(k)}`, { paymentId, sid, at });
  intent.paidKeys = [...new Set([...(intent.paidKeys || []), ...keys])];
  if ((intent.items || []).every(i => intent.paidKeys.includes(i.key))) intent.paid = { paymentId, checkoutSessionId: sid, at };
  await putJSON(env, `pay/intents/${map.token}.json`, intent);
  await putJSON(env, `pay/events/${String(at).padStart(13, '0')}-${paymentId || sid}.json`, {
    id: paymentId || sid, paymentId, checkoutSessionId: sid, token: map.token, at,
    athleteId: intent.athleteId, athleteName: intent.athleteName || '', keys, amountCents: map.totalCents
  });
  await env.STATE.delete(`pay/returns/${sid}.json`);
  return true;
}


// ---- In-app card payments (Clover iframe token -> server-side charge) ----
// Off until the secret CLOVER_PRIVATE_KEY is set AND the var CLOVER_INAPP = "1". The app saves an intent with mode "inapp"
// whose item amounts are the CASH price in cents. The server alone decides the charge: cash total + the processing fee
// (half up to the cent, on the total), so a browser can never pick its own amount.
// Clover endpoints: sandbox https://scl-sandbox.dev.clover.com/v1/charges (documented); production is assumed to be
// https://scl.clover.com/v1/charges [UNVERIFIED], override with the var CLOVER_CHARGE_HOST.
async function chargeInApp(env, req, token, h) {
  const bad = (error, status = 400, extra = {}) => json({ ok: false, error, ...extra }, status, h);
  const data = await getJSON(env, ROW_MAIN);
  if (!inAppReady(env, data)) return bad('not_enabled', 503);
  let body = {}; try { body = JSON.parse(await req.text()) || {}; } catch (_) {}
  const source = String(body.source || '');
  if (!/^[A-Za-z0-9_\-]{6,300}$/.test(source)) return bad('invalid_source');
  const intent = await getJSON(env, `pay/intents/${token}.json`);
  if (!intent) return bad('not_found', 404);
  const items = await openItems(env, intent, true);
  if (!items.length) return bad('already_paid', 200);
  if (items.some(i => i.amountCents === null || !(i.amountCents >= 0))) return bad('relink', 200);   // old card-price link: needs a fresh one
  const cash = items.reduce((n, i) => n + i.amountCents, 0);
  const fee = feeCentsFor(cash, feePct(data)), total = cash + fee;
  if (total < 50) return bad('too_small');
  const lockKey = `pay/charging/${token}.json`;
  const lock = await getJSON(env, lockKey);
  if (lock && Date.now() - lock.at < 60000) return bad('in_progress', 409);   // best effort against double taps
  await putJSON(env, lockKey, { at: Date.now() });
  const host = (env.CLOVER_CHARGE_HOST || 'https://scl.clover.com').replace(/\/$/, '');
  const keys = items.map(i => i.key);
  // Idempotency (Clover: header idempotency-key, a v4 UUID, reuse it when retrying after a network error). One key per attempt.
  const idem = await idempotencyKey(token, source, total, keys.slice().sort().join(','));
  let r, out = {};
  try {
    r = await fetch(`${host}/v1/charges`, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${env.CLOVER_PRIVATE_KEY}`, 'idempotency-key': idem, 'x-forwarded-for': req.headers.get('CF-Connecting-IP') || '' },
      body: JSON.stringify({ amount: total, currency: 'usd', source, ecomind: 'ecom', description: `Gina Fuchs Elite: ${items.length} lesson${items.length === 1 ? '' : 's'}`.slice(0, 120), ...(intent.payerEmail ? { receipt_email: intent.payerEmail } : {}), metadata: { token, keys: keys.join(',').slice(0, 400) } })
    });
    out = await r.json().catch(() => ({}));
  } catch (e) { await env.STATE.delete(lockKey); return bad('network', 502); }
  await env.STATE.delete(lockKey);
  const paid = r.ok && (out.paid === true || /^succeeded$/i.test(String(out.status || '')));   // success shape [UNVERIFIED]; check against a real sandbox charge
  if (!paid) {
    await putJSON(env, `pay/errors/${Date.now()}.json`, { token, stage: 'inapp-charge', status: r.status, type: out.type, code: out.code, decline: out.decline_code, message: String(out.message || '').slice(0, 200) });
    return bad('declined', 200, { message: String(out.message || '').slice(0, 160), decline: out.decline_code || '' });
  }
  const at = Date.now(), paymentId = String(out.id || ('inapp-' + at));
  for (const k of keys) await putJSON(env, `pay/paidkeys/${encodeURIComponent(k)}`, { paymentId, at, inApp: true });
  intent.paidKeys = [...new Set([...(intent.paidKeys || []), ...keys])];
  if ((intent.items || []).every(i => intent.paidKeys.includes(i.key))) intent.paid = { paymentId, at };
  await putJSON(env, `pay/intents/${token}.json`, intent);
  await putJSON(env, `pay/events/${String(at).padStart(13, '0')}-${paymentId}.json`, { id: paymentId, paymentId, inApp: true, token, at, athleteId: intent.athleteId, athleteName: intent.athleteName || '', keys, cashCents: cash, feeCents: fee, amountCents: total });
  const src = out.source || {};   // brand + last 4 only (shown on the paid screen)
  return json({ ok: true, paymentId, cashCents: cash, feeCents: fee, amountCents: total, keys, card: src.last4 ? { brand: String(src.brand || '').slice(0, 20), last4: String(src.last4).replace(/\D/g, '').slice(-4) } : null }, 200, h);
}

// The emailed / texted pay link (/pay/<token>) when in-app payments are on: Clover's card form right on this page (the Hosted
// Checkout redirect can't be used with an iframe-type token). Charges through the same endpoint as the app's pay sheet.
function inAppPayPage(data, token, items, who, changed) {
  const c = clv(data), pct = feePct(data);
  const cash = items.reduce((n, i) => n + i.amountCents, 0), fee = feeCentsFor(cash, pct), total = cash + fee;
  const sdk = c.sandbox ? 'https://checkout.sandbox.dev.clover.com/sdk.js' : 'https://checkout.clover.com/sdk.js';
  const cfg = JSON.stringify({ pk: String(c.publicKey), mid: String(c.merchantId), total }).replace(/</g, '\\u003c');
  const rows = items.map(i => `<div class="r"><span>${escH(i.title)}<em>${escH([i.date, who].filter(Boolean).join(' · '))}</em></span><span>${money(i.amountCents)}</span></div>`).join('');
  const css = `<style>.l{display:block;margin-top:10px;font-size:12.5px;font-weight:700;color:#6b7280}.in{margin-top:4px;height:52px;border:1.5px solid #d6dbe1;border-radius:14px;padding:0 12px;display:block;overflow:hidden;background:#fff}.in iframe,.in>*{width:100%!important;height:52px!important;max-height:52px!important;border:0!important;margin:0!important;background:transparent!important;color-scheme:light}.two{display:grid;grid-template-columns:1fr 1fr;gap:10px}.sub{display:flex;justify-content:space-between;margin-top:8px;font-size:13.5px;color:#4b5563}#err{display:none;margin-top:12px;background:#fee2e2;color:#b91c1c;border-radius:12px;padding:10px 12px;font-size:13.5px;font-weight:700}button:disabled{opacity:.6}#wal:empty{display:none}#wal{margin-top:14px;height:48px;background:#000;border-radius:14px;overflow:hidden;display:flex;align-items:center}#wal>*,#wal iframe{width:100%!important;height:44px!important;max-height:44px!important;border:0!important;background:transparent!important;color-scheme:light}</style>`;
  const html = `${brand}<div id="main"><h1>${money(total)} by card</h1><p>${who ? `For ${escH(who)}. ` : ''}Pay right here: card, Apple Pay or Google Pay.</p>
${changed ? '<p class="u">Updated: anything already paid has been taken off.</p>' : ''}${rows}
<div class="sub"><span>Card processing fee (${pct}%)</span><span>+${money(fee)}</span></div>
<div class="t"><span>Total</span><span>${money(total)}</span></div>
<div id="wal"></div>
<label class="l">Card number<div class="in" id="cn"></div></label>
<div class="two"><label class="l">Expires<div class="in" id="cd"></div></label><label class="l">CVV<div class="in" id="cv"></div></label></div>
<label class="l">ZIP code<div class="in" id="cz"></div></label>
<div id="err" role="alert"></div>
<button type="button" id="pay">Pay ${money(total)}</button><div class="n">Your card goes straight to Clover, not this site.</div>${contactLine}</div>
<div id="ok" style="display:none"><div style="width:56px;height:56px;border-radius:50%;background:#D5FF5F;color:#010101;font-size:28px;font-weight:800;display:flex;align-items:center;justify-content:center;margin:0 0 12px">✓</div><h1>Paid, thank you!</h1><p id="okmsg"></p><a class="done" href="https://app.gfuchselite.com/?paid=1">Done</a></div>
${css}<script src="${sdk}"></script><script>
(function(){var C=${cfg};var err=document.getElementById('err'),btn=document.getElementById('pay'),busy=false,curApple=false,cl=null;
function show(m){err.textContent=m||'';err.style.display=m?'block':'none';}
function fail(m){if(curApple&&cl){try{cl.updateApplePaymentStatus('failed');}catch(e){}curApple=false;}busy=false;btn.disabled=false;btn.textContent='Pay $'+(C.total/100).toFixed(2);show(m);}
async function charge(src,apple){curApple=!!apple;busy=true;btn.disabled=true;btn.textContent='Processing…';show('');
 try{var r=await fetch(location.pathname.replace(/\\/$/,'')+'/charge',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({source:src})});var o=await r.json().catch(function(){return{}});
  if(o.ok||o.error==='already_paid'){if(curApple&&cl){try{cl.updateApplePaymentStatus('success');}catch(e){}}document.getElementById('main').style.display='none';document.getElementById('ok').style.display='block';document.getElementById('okmsg').textContent='$'+((o.amountCents||C.total)/100).toFixed(2)+' was received by card.';return;}
  fail(o.error==='declined'?(o.message||'Your card was declined. Try another card.'):o.error==='relink'?'This link is out of date. Ask Coach Gina for a new one.':o.error==='in_progress'?'A payment is already in progress. Wait a moment.':'The payment did not go through. You have not been charged.');
 }catch(e){fail('Could not reach the payment server. If you were charged, Coach Gina will see it shortly.');}}
try{cl=new Clover(C.pk,{merchantId:C.mid});var el=cl.elements(),st={body:{fontSize:'16px',margin:'0',padding:'0',background:'transparent'},input:{fontSize:'16px',height:'52px',lineHeight:'52px',padding:'0',margin:'0',border:'none',background:'transparent',color:'#0B121B'}};
 function mk(t,s){var e=el.create(t,st);e.mount(s);return e;}
 mk('CARD_NUMBER','#cn');mk('CARD_DATE','#cd');mk('CARD_CVV','#cv');mk('CARD_POSTAL_CODE','#cz');
 function tok(ev){var d=(ev&&ev.detail)||ev||{};var k=d.tokenRecieved||d.tokenReceived||d.token||d.tokenData||null;var id=(k&&(k.id||k.token))||d.id||(typeof k==='string'?k:'');return id?String(id):'';}
 var ios=!!window.ApplePaySession||/iPhone|iPad|iPod/.test(navigator.userAgent);
 if(window.ApplePaySession&&cl.createApplePaymentRequest){try{var apr=cl.createApplePaymentRequest({amount:C.total,countryCode:'US',currencyCode:'USD'});var ap=el.create('PAYMENT_REQUEST_BUTTON_APPLE_PAY',{applePaymentRequest:apr,sessionIdentifier:C.mid});ap.mount('#wal');
  window.addEventListener('paymentMethod',function(ev){var t=tok(ev);if(t&&!busy)charge(t,true);});
  window.addEventListener('paymentMethodEnd',function(ev){var d=(ev&&ev.detail)||ev||{};if(d.status==='session_cancelled'){busy=false;}});}catch(e){}}
 else if(!ios){try{var pr=el.create('PAYMENT_REQUEST_BUTTON',{paymentReqData:{total:{label:'Gina Fuchs Elite',amount:C.total},options:{button:{buttonType:'short'}}}});
  pr.addEventListener('paymentMethod',function(td){var t=tok(td);if(t&&!busy)charge(t);});pr.mount('#wal');}catch(e){}}
 btn.onclick=function(){if(busy)return;busy=true;btn.disabled=true;btn.textContent='Processing…';show('');
  cl.createToken().then(function(r){if(r&&r.errors){fail(Object.values(r.errors).filter(Boolean)[0]||'Check your card details.');return;}charge(r.token);}).catch(function(){fail('Something went wrong. You have not been charged.');});};
}catch(e){show('The card form could not load. Check your connection and reload.');btn.disabled=true;}
})();</script>`;
  return page('Pay by card', html);
}

export default {
  // Cron (wrangler.toml): every hour on the hour; the email reminders send only when it is the hour set in the app (default 6 PM New York).
  // Every 15 minutes = text reminders 24 h before each session (returns at once while text isn't set up).
  // Email Routing (hitrax@gfuchselite.com -> this Worker): a HitTrax email becomes a session waiting for Gina (hxmail.js). Mail from anyone else is rejected.
  async email(message, env, ctx) {
    try {
      const r = await handleHitraxEmail(message, env);
      if (!r.ok) message.setReject(r.why === 'sender not allowed' ? 'Not accepted' : 'No HitTrax files found');
    } catch (e) {
      try { await env.STATE.put(`hitrax/errors/${Date.now()}.json`, JSON.stringify({ err: String(e && e.message || e) })); } catch (_) {}
      message.setReject('Could not read this email');
    }
  },
  async scheduled(event, env, ctx) {
    if (event.cron === '*/15 * * * *') {
      ctx.waitUntil(sendDueTextReminders(env).catch(e => env.STATE.put(`sms/errors/${Date.now()}.json`, JSON.stringify({ cron: String(e && e.message || e) }))));
      ctx.waitUntil(sendCardDueNotices(env).catch(e => env.STATE.put(`email/errors/${Date.now()}.json`, JSON.stringify({ cron: 'carddue ' + String(e && e.message || e) }))));
      return;
    }
    ctx.waitUntil((async () => {
      const fail = (e) => env.STATE.put(`email/errors/${Date.now()}.json`, JSON.stringify({ cron: String(e && e.message || e) }));
      // alerts first so the email log can say both went; a failure in one never stops the other
      const alerts = await sendPushReminders(env).catch(async (e) => { await fail(e); return null; });
      const mail = await sendTomorrowReminders(env, { pushed: alerts ? alerts.pushed : new Set() }).catch(fail);
      if (alerts) await alerts.log(mail && mail.logged).catch(fail);
    })());
  },
  async fetch(req, env, ctx) {
    const { h, originOk } = cors(env, req);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: h });
    const url = new URL(req.url);
    if (url.pathname === '/.well-known/apple-developer-merchantid-domain-association' && req.method === 'GET') return new Response(APPLE_DOMAIN_FILE, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=300' } });
    const isAdmin = !!env.ADMIN_KEY && req.headers.get('x-admin-key') === env.ADMIN_KEY;
    // App key: when the APP_KEY secret is set, requests must also carry it (x-gfe-key). Unset = origin-only (old behavior).
    const keyOk = !env.APP_KEY || req.headers.get('x-gfe-key') === env.APP_KEY;
    const canUse = (originOk && keyOk) || isAdmin;
    const parts = url.pathname.split('/').filter(Boolean);

    if (parts[0] === 'health') return json({ ok: true, v: 1, hdr: 1, pay: 1, fam: 1, auth: 1, lock: (await lockOn(env)) ? 1 : 0, email: env.RESEND_API_KEY ? 1 : 0, sms: smsProvider(env) ? 1 : 0, ai: env.ANTHROPIC_API_KEY ? 1 : 0 }, 200, h);

    // Who is asking the push Worker to send? (service binding from gf-elite-push.) The session or family token is the credential.
    if (parts[0] === 'push-who' && parts.length === 1 && req.method === 'GET') {
      if (await staffFromReq(env, req)) return json({ staff: true, athletes: [] }, 200, h);
      const tok = req.headers.get('x-gfe-family') || '';
      const row = FAM_TOKEN_RE.test(tok) ? await getJSON(env, ROW_MAIN) : null;
      return json({ staff: false, athletes: row ? familyAthletes(row, tok).map(a => a.id) : [] }, 200, h);
    }

    // Public payment pages + Clover webhook (pay.gfuchselite.com/<token>, or /pay/<token> on any host).
    const onPayHost = url.hostname.startsWith('pay.');
    const pp = onPayHost ? parts : (parts[0] === 'pay' ? parts.slice(1) : null);
    if (pp) {
      if (pp[0] === 'webhook' && req.method === 'POST') return payWebhook(env, req);
      if (pp.length === 2 && pp[1] === 'charge' && TOK_RE.test(pp[0]) && req.method === 'POST') { if (!originOk && !isAdmin && req.headers.get('Origin') !== url.origin) return json({ ok: false, error: 'forbidden' }, 403, h); return chargeInApp(env, req, pp[0], h); }
      if (pp.length === 1 && TOK_RE.test(pp[0]) && (req.method === 'GET' || req.method === 'POST')) return payPage(env, req, pp[0]);
      if (onPayHost && !pp.length) return page('Gina Fuchs Elite', `${brand}<h1>Payments</h1><p>Open the payment link Coach Gina sent you.</p>`);
    }

    // Private athlete intake links: the token in /intake/<token> is the key, single use (intake.js). Staff tools below the staff lock.
    if (parts[0] === 'intake' && parts.length === 2) return intakePublic(env, req, parts[1]);
    if (parts[0] === 'join' && parts.length === 1) return intakeJoin(env, req);

    // Open-times page Gina shares (read-only, no sign-in): the token in /schedule/<token> is the key (schedshare.js).
    if (parts[0] === 'schedule' && parts.length === 2) return schedSharePublic(env, req, parts[1]);

    // Read-only MCP endpoint for Claude / Gemini CLI. Bearer MCP_TOKEN is the key; off (404) until that secret is set.
    if (parts[0] === 'mcp' && parts.length === 1) return mcpRoute(env, req, h);
    // Sign-in for that endpoint (OAuth, staff only) so the Claude app can connect. See mcpauth.js.
    if (parts[0] === 'oauth' || (parts[0] === '.well-known' && /^oauth-(protected-resource|authorization-server)$/.test(parts[1] || ''))) return oauthRoute(env, req, url, parts);

    // SMS provider webhook (replies, STOP/START). No origin: the provider's signature is the check.
    if (parts[0] === 'sms' && parts[1] === 'inbound' && parts.length === 2 && req.method === 'POST') return smsInbound(env, req);

    // Error reports from the app/Portal (no sign-in: a phone that can't load must still be able to report). Admin read/clear is below.
    if (parts[0] === 'errlog' && parts.length === 1 && req.method === 'POST') {
      if (!originOk && !isAdmin) return json({ error: 'forbidden' }, 403, h);
      try { return await errlogReport(env, req, h, json); } catch (_) { return json({ ok: true }, 200, h); }
    }

    // Visit pings for the Metrics page (no sign-in, app origin only, anonymous). Admin read is below.
    if (parts[0] === 'hit' && parts.length === 1 && req.method === 'POST') {
      if (!originOk && !isAdmin) return json({ error: 'forbidden' }, 403, h);
      try { return await metricsHit(env, req, h, json); } catch (_) { return json({ ok: true }, 200, h); }
    }

    // Athlete sign-in: "Email me my link" (the app's athlete sign-in screen and the www landing page)
    if (parts[0] === 'family-link' && req.method === 'POST') {
      const lo = String(env.LINK_ORIGINS || 'https://www.gfuchselite.com,https://gfuchselite.com').split(',').map(x => x.trim());
      const o = req.headers.get('Origin') || '';
      const hh = lo.includes(o) ? { ...h, 'Access-Control-Allow-Origin': o } : h;
      if (!originOk && !lo.includes(o) && !isAdmin) return json({ error: 'forbidden' }, 403, hh);
      let b = {}; try { b = JSON.parse(await req.text()) || {}; } catch (_) {}
      return json(await sendFamilyLinks(env, b.email, req.headers.get('CF-Connecting-IP') || '', b.code), 200, hh);
    }
    // Staff sign-in (magic links). The browser must be the app (origin check); the email/session is the key.
    if (parts[0] === 'auth') {
      if (!originOk && !isAdmin) return json({ error: 'forbidden' }, 403, h);
      return authRoute(env, req, parts, h, json);
    }
    // HitTrax videos/images: short-lived signed links only (hitrax.js). Public GET checks the signature itself.
    if (parts[0] === 'hx' && (req.method === 'GET' || req.method === 'HEAD')) return hxPublicGet(env, req, parts, url);
    if (parts[0] === 'family' && parts.length === 3 && parts[2] === 'hx' && req.method === 'POST' && FAM_TOKEN_RE.test(parts[1])) {
      if (!originOk && !isAdmin) return json({ error: 'forbidden' }, 403, h);
      return hxFamilyLinks(env, req, url, (await getJSON(env, ROW_MAIN)) || {}, parts[1], h, json, familyAthletes);
    }
    // Family links: the token in the link is the key. Only that family's data goes out, only family actions come in.
    if (parts[0] === 'family' && parts.length === 2 && FAM_TOKEN_RE.test(parts[1])) {
      if (!originOk && !isAdmin) return json({ error: 'forbidden' }, 403, h);
      return familyRoute(env, ctx, req, parts[1], h);
    }
    if (!canUse) return json({ error: 'forbidden' }, 403, h);

    // Admin error log: staff session with the Admin role (or the admin key).
    if (parts[0] === 'errlog' && parts.length === 1 && (req.method === 'GET' || req.method === 'DELETE')) {
      const me = isAdmin ? { role: 'admin' } : await staffFromReq(env, req);
      if (!me || me.role !== 'admin') return json({ error: 'admin only' }, 403, h);
      return errlogAdmin(env, req, h, json);
    }

    if (parts[0] === 'metrics' && parts.length === 1 && req.method === 'GET') {
      const me = isAdmin ? { role: 'admin' } : await staffFromReq(env, req);
      if (!me || me.role !== 'admin') return json({ error: 'admin only' }, 403, h);
      return metricsAdmin(env, req, h, json);
    }

    // Staff lock (admin switch, auth/lock.json): the whole database, sync and app-only tools need a staff sign-in.
    // A family phone (x-gfe-family: its link token) may still use the few endpoints the Hub needs, for its own athletes.
    let fam = null;
    if (!isAdmin && await lockOn(env) && !(await staffFromReq(env, req))) {
      const tok = req.headers.get('x-gfe-family') || '';
      const famOk = FAM_TOKEN_RE.test(tok) && ((parts[0] === 'payapi' && ((parts[1] === 'status' && req.method === 'GET') || (parts[1] === 'intent' && req.method === 'PUT') || (parts[1] === 'events' && req.method === 'GET')))
        || (parts[0] === 'notify' && ((parts[1] === 'status' && req.method === 'GET') || (parts[1] === 'email' && req.method === 'POST'))));
      if (famOk) {
        const row = await getJSON(env, ROW_MAIN);
        const aths = row ? familyAthletes(row, tok) : [];
        if (aths.length) fam = new Set(aths.map(a => a.id));
      }
      if (!fam) return json({ error: 'sign in required', signin: 1 }, 401, h);
    }

    if (parts[0] === 'hitrax-read') { const r = await hxReadRoute(env, req, parts, h, json); if (r) return r; }
    if (parts[0] === 'hitrax-inbox') { const r = await hxInboxRoute(env, req, parts.slice(0), h, json); if (r) return r; }
    if (parts[0] === 'hitrax-file' || parts[0] === 'hitrax-links') {
      const r = await hxStaffRoute(env, req, parts, url, h, json, (e) => getJSON(e, ROW_MAIN));
      if (r) return r;
    }

    if (parts[0] === 'sched-share' && parts.length === 2) return schedShareAdmin(env, req, parts[1], h);

    // Coach only: when each athlete's family last opened the Portal -> { athleteId: epochMs } (see familyRoute).
    if (parts[0] === 'portal-seen' && parts.length === 1 && req.method === 'GET') {
      const row = await getJSON(env, ROW_MAIN);
      const out = {};
      if (row) {
        const l = await env.STATE.list({ prefix: 'family/seen/', limit: 1000 });
        const byTok = new Map();
        for (const a of row.athletes || []) { if (a && a.famToken) { if (!byTok.has(a.famToken)) byTok.set(a.famToken, []); byTok.get(a.famToken).push(a.id); } }
        await Promise.all((l.objects || []).map(async (o) => {
          const tok = o.key.slice('family/seen/'.length).replace(/\.json$/, '');
          const ids = byTok.get(tok); if (!ids) return;
          const d = await getJSON(env, o.key); const at = d && Number(d.at);
          if (at) for (const id of ids) out[id] = Math.max(out[id] || 0, at);
        }));
      }
      return json({ ok: true, seen: out }, 200, { ...h, 'Cache-Control': 'no-store' });
    }

    if (parts[0] === 'intake-admin') return intakeAdmin(env, req, parts, h, isAdmin);

    // "Say it" scheduling: sentence in, proposed changes out (the app previews them). Staff only when the lock is on (checked above).
    if (parts[0] === 'ai' && parts[1] === 'schedule' && req.method === 'POST') {
      let b = {}; try { b = JSON.parse(await req.text()) || {}; } catch (_) {}
      try { const r = await aiSchedule(env, b); return json(r.out, r.status, h); } catch (e) { return json({ ok: false, error: 'ai_failed' }, 200, h); }
    }

    // "Ask AI" athlete search: sentence in, filters out (no athlete data sent). Same staff rule as above.
    if (parts[0] === 'ai' && parts[1] === 'roster' && req.method === 'POST') {
      let b = {}; try { b = JSON.parse(await req.text()) || {}; } catch (_) {}
      try { const r = await aiRoster(env, b); return json(r.out, r.status, h); } catch (e) { return json({ ok: false, error: 'ai_failed' }, 200, h); }
    }

    // App-only payment endpoints
    if (parts[0] === 'payapi') {
      if (parts[1] === 'status' && req.method === 'GET') {
        return json({ ok: true, checkout: !!(env.CLOVER_PRIVATE_KEY && env.CLOVER_MERCHANT_ID), webhook: !!env.CLOVER_WEBHOOK_SECRET, merchant: env.CLOVER_MERCHANT_ID ? String(env.CLOVER_MERCHANT_ID).slice(0, 4) + '…' : '' }, 200, h);
      }
      if (parts[1] === 'intent' && TOK_RE.test(parts[2] || '') && req.method === 'PUT') {
        let doc; try { doc = JSON.parse(await req.text()); } catch (_) { return json({ error: 'invalid json' }, 400, h); }
        if (fam && !fam.has(String(doc.athleteId || ''))) return json({ error: 'forbidden' }, 403, h);
        const key = `pay/intents/${parts[2]}.json`;
        const prev = await getJSON(env, key);
        if (prev && prev.paid) return json({ ok: true, paid: true }, 200, h);
        const items = (Array.isArray(doc.items) ? doc.items : []).slice(0, 40).map(i => ({ key: String(i.key || '').slice(0, 120), title: String(i.title || 'Session').slice(0, 80), date: String(i.date || '').slice(0, 40), amountCents: Math.max(0, Math.round(Number(i.amountCents || 0))) }));
        const totalCents = items.reduce((n, i) => n + i.amountCents, 0);
        if (!items.length || totalCents < 50) return json({ error: 'nothing to pay' }, 400, h);
        await putJSON(env, key, { mode: doc.mode === 'inapp' ? 'inapp' : undefined, token: parts[2], athleteId: String(doc.athleteId || ''), athleteName: String(doc.athleteName || '').slice(0, 80), payerName: String(doc.payerName || '').slice(0, 120), payerEmail: String(doc.payerEmail || '').slice(0, 120), items, totalCents, paidKeys: (prev && prev.paidKeys) || [], created: (prev && prev.created) || Date.now(), updated: Date.now() });
        return json({ ok: true }, 200, h);
      }
      if (parts[1] === 'open' && req.method === 'PUT') {
        let doc; try { doc = JSON.parse(await req.text()); } catch (_) { return json({ error: 'invalid json' }, 400, h); }
        if (!doc || !Array.isArray(doc.known) || typeof doc.open !== 'object') return json({ error: 'invalid' }, 400, h);
        await putJSON(env, 'pay/open.json', { known: doc.known.slice(0, 5000).map(String), open: doc.open, openCash: (doc.openCash && typeof doc.openCash === 'object') ? doc.openCash : undefined, at: Date.now() });
        return json({ ok: true }, 200, h);
      }
      if (parts[1] === 'unconfirmed' && req.method === 'GET') {
        const l = await env.STATE.list({ prefix: 'pay/returns/', limit: 200 });
        const out = [];
        for (const o of l.objects) {
          const e = await getJSON(env, o.key);
          if (!e || Date.now() - Number(e.at || 0) < 15 * 60000) continue;
          const m = await getJSON(env, `pay/checkouts/${e.sid}.json`);
          if (m && m.paidAt) { await env.STATE.delete(o.key); continue; }
          out.push(e);
        }
        return json(out, 200, h);
      }
      if (parts[1] === 'unconfirmed' && /^[A-Za-z0-9-]{3,80}$/.test(parts[2] || '') && parts[3] === 'dismiss' && req.method === 'POST') {
        await env.STATE.delete(`pay/returns/${parts[2]}.json`);
        return json({ ok: true }, 200, h);
      }
      if (parts[1] === 'replay' && req.method === 'POST') {          // re-run stored webhooks (idempotent: paid checkouts are skipped)
        const l = await env.STATE.list({ prefix: 'pay/webhooks/', limit: 1000 });
        let applied = 0;
        for (const o of l.objects) { const m = await getJSON(env, o.key); if (m && await applyWebhook(env, m)) applied++; }
        return json({ ok: true, applied }, 200, h);
      }
      if (parts[1] === 'debug' && req.method === 'GET') {
        const out = {};
        for (const pre of ['pay/webhooks/', 'pay/webhook-rejected/', 'pay/checkouts/', 'pay/returns/', 'pay/errors/']) {
          const l = await env.STATE.list({ prefix: pre, limit: 1000 });
          const last = l.objects.slice(-6);
          out[pre] = [];
          for (const o of last) out[pre].push({ key: o.key.slice(pre.length), uploaded: o.uploaded, v: await getJSON(env, o.key) });
        }
        return json(out, 200, h);
      }
      if (parts[1] === 'events' && req.method === 'GET') {
        const since = Math.max(0, Number(url.searchParams.get('since') || 0));
        const l = await env.STATE.list({ prefix: 'pay/events/', startAfter: `pay/events/${String(since).padStart(13, '0')}`, limit: 100 });
        const out = [];
        for (const o of l.objects) { const e = await getJSON(env, o.key); if (e) out.push(e); }
        // a family only learns which of its own sessions were paid
        if (fam) return json(out.map(e => ({ at: e.at, keys: (e.keys || []).filter(k => fam.has(String(k).split(':')[2] || '')) })).filter(e => e.keys.length), 200, h);
        return json(out, 200, h);
      }
      return json({ error: 'not found' }, 404, h);
    }

    // Email notifications (see email.js). The app never names a recipient; the Worker looks it up.
    if (parts[0] === 'notify') {
      if (parts[1] === 'status' && req.method === 'GET') {
        const prov = smsProvider(env);
        const sms = { configured: !!prov, provider: prov };
        if (prov && !fam) { const d = await getJSON(env, ROW_MAIN); sms.enabled = smsSettings(d).enabled; }
        return json({ ok: true, email: !!env.RESEND_API_KEY, sms }, 200, h);
      }
      if (parts[1] === 'email' && req.method === 'POST') {
        let n; try { n = JSON.parse(await req.text()); } catch (_) { return json({ error: 'invalid json' }, 400, h); }
        if (!env.RESEND_API_KEY) return json({ ok: false, error: 'email not configured' }, 200, h);
        if (fam) {
          // a family phone may only send its own booking confirmation and the matching alerts to Gina
          const okFam = n && n.audience !== 'coach' && n.type === 'confirmation' && fam.has(String(n.athleteId || ''));
          const okCoach = n && n.audience === 'coach' && ['booking', 'athlete_cancel', 'athlete_reschedule', 'homework_video'].includes(n.type) && (!n.athleteId || fam.has(String(n.athleteId)));
          if (!okFam && !okCoach) return json({ error: 'forbidden' }, 403, h);
          n.manual = false;
        }
        return json(await emailForNotification(env, n || {}), 200, h);
      }
      if (parts[1] === 'test' && req.method === 'POST') return json(await sendTestEmail(env), 200, h);
      if (parts[1] === 'reminder-test' && req.method === 'POST') {
        const me = await staffFromReq(env, req);
        if (!me) return json({ ok: false, error: 'sign in as staff to send a test', signin: 1 }, 401, h);
        const b = await req.json().catch(() => ({}));
        return json(await sendTestReminder(env, b || {}, me.email), 200, h);
      }
      if (parts[1] === 'templates' && req.method === 'GET') return json({ ok: true, kinds: publicKinds() }, 200, h);
      if (parts[1] === 'template-test' && req.method === 'POST') {
        const me = await staffFromReq(env, req);
        if (!me) return json({ ok: false, error: 'sign in as staff to send a test', signin: 1 }, 401, h);
        const b = await req.json().catch(() => ({}));
        return json(await sendTestTemplate(env, b || {}, me.email), 200, h);
      }
      if (parts[1] === 'log' && req.method === 'GET') return json(await reminderLog(env, Number(url.searchParams.get('since') || 0)), 200, h);
      // Text data and sends are staff-only whatever the staff-lock switch says (a family phone must never reach them).
      if (parts[1] && parts[1].startsWith('sms-') && !isAdmin && !(await staffFromReq(env, req))) return json({ error: 'sign in required', signin: 1 }, 401, h);
      if (parts[1] === 'sms-test' && req.method === 'POST') return json(await sendTestText(env), 200, h);
      if (parts[1] === 'sms-log' && req.method === 'GET') return json(await smsLog(env, Number(url.searchParams.get('since') || 0)), 200, h);
      if (parts[1] === 'sms-optouts' && req.method === 'GET') return json(await smsOptouts(env), 200, h);
      if ((parts[1] === 'sms-audience' || parts[1] === 'sms-notice') && req.method === 'POST') {
        let b; try { b = JSON.parse(await req.text()) || {}; } catch (_) { return json({ error: 'invalid json' }, 400, h); }
        return json(parts[1] === 'sms-audience' ? await previewTextNotice(env, b.sessionIds) : await sendTextNotice(env, b), 200, h);
      }
      if ((parts[1] === 'sms-waitlist-audience' || parts[1] === 'sms-waitlist-send') && req.method === 'POST') {
        let b; try { b = JSON.parse(await req.text()) || {}; } catch (_) { return json({ error: 'invalid json' }, 400, h); }
        return json(parts[1] === 'sms-waitlist-audience' ? await previewWaitlistText(env, b) : await sendWaitlistText(env, b), 200, h);
      }
      // Admin only: what the text cron would send right now (sends nothing), or run it now.
      if (parts[1] === 'text-dry-run' && isAdmin && req.method === 'GET') return json(await sendDueTextReminders(env, { dryRun: true, now: Number(url.searchParams.get('at')) || Date.now() }), 200, h);
      if (parts[1] === 'text-now' && isAdmin && req.method === 'POST') return json(await sendDueTextReminders(env), 200, h);
      // Admin only: the "card payment due" emails (48 h before a lesson). dry-run sends nothing; ?at=<ms> pretends it is that time.
      if (parts[1] === 'carddue-dry-run' && isAdmin && req.method === 'GET') return json(await sendCardDueNotices(env, { dryRun: true, now: Number(url.searchParams.get('at')) || Date.now() }), 200, h);
      if (parts[1] === 'carddue-now' && isAdmin && req.method === 'POST') return json(await sendCardDueNotices(env), 200, h);
      if (parts[1] === 'remind-now' && isAdmin && req.method === 'POST') return json(await sendTomorrowReminders(env, { force: true }), 200, h);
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
