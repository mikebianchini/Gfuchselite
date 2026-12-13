// ---- Email notifications (Resend) ----
// Families get: the 6 PM reminder for tomorrow's sessions (cron), new-recap and moved/canceled notices,
// booking confirmations and payment receipts (approved Dec 2026; each has an on/off switch in the app).
// Gina gets: booking / athlete-cancel alerts. Approved Dec 2026 (see CLAUDE.md "Nothing should ever send automatically").
//
// The app never chooses who an email goes to. It only says "notification X is for athlete Y (or coach)";
// this Worker looks up the address and the family's Email switch in the stored app data (rows/main_v2.json),
// so a forged request can't use it to mail anyone else. Each notification id / session reminder sends once.
//
// Secret: RESEND_API_KEY (unset = email off, nothing sends). Vars: EMAIL_DOMAIN, EMAIL_REPLY_TO, COACH_EMAIL, APP_URL.
// Senders / alert address / reply-to come from the app's Settings › Email (state.cal.emailSettings) first.
//   POST /notify/email   { id, athleteId | audience:'coach', type, title, body }  -> { ok, sent }
//   GET  /notify/status  -> { email: bool, from }
//   POST /notify/test    { to?: 'coach' }  -> sends a test email to Gina
//   GET  /notify/log?since=<ms> -> reminder emails the cron sent (the app adds them to its sent log)

const ROW = 'rows/main_v2.json';
const TZ = 'America/New_York';
export const SKIP_STATUS = new Set(['Canceled', 'Completed', 'No-Show', 'Late Cancel']);
const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

const getJSON = async (env, key) => { const o = await env.STATE.get(key); return o ? o.json() : null; };
const putJSON = (env, key, obj) => env.STATE.put(key, JSON.stringify(obj), { httpMetadata: { contentType: 'application/json' } });
const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const clip = (v, n) => String(v ?? '').slice(0, n);

export function etParts(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(d).map(x => [x.type, x.value]));
  return { iso: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
}
function addDaysIso(iso, n) {
  const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10);
}
function niceDate(iso) {
  return new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
}

function minutesOf(t) {
  const m = String(t || '').match(/(\d{1,2})(?::(\d{2}))?\s*([AaPp])?/);
  if (!m) return 9999;
  let h = Number(m[1]) % 12; if (!m[3] ? Number(m[1]) >= 12 : /p/i.test(m[3])) h += 12;
  return h * 60 + Number(m[2] || 0);
}

function ntfDefaults(data) { return Object.assign({ inapp: true, email: true, push: true }, (data.cal && data.cal.notifDefaults) || {}); }
export function wantsEmail(data, ath) { return !!Object.assign({}, ntfDefaults(data), (ath && ath.notifPrefs) || {}).email; }
export function athleteEmails(ath) {
  return [...new Set([ath.parentEmail, ath.playerEmail, ath.email].map(e => String(e || '').trim().toLowerCase()).filter(e => EMAIL_RE.test(e)))];
}
function business(data) { return (data.cal && data.cal.business) || {}; }
// Settings › Email in the app (state.cal.emailSettings): which @gfuchselite.com address sends each kind of email,
// where Gina's alerts go, and where family replies go. Senders must be on the verified domain (EMAIL_DOMAIN).
const SENDER_DEFAULTS = { reminder: 'notifications', recap: 'notifications', schedule: 'notifications', alert: 'notifications', confirmation: 'confirmation', receipt: 'receipt' };
const TYPE_KIND = { reminder: 'reminder', recap: 'recap', moved: 'schedule', canceled: 'schedule', booking: 'alert', athlete_cancel: 'alert', athlete_reschedule: 'alert', homework_video: 'alert', confirmation: 'confirmation', portal_access: 'confirmation', receipt: 'receipt', payment_due: 'receipt', test: 'alert' };
export function emailSettings(data) { return (data && data.cal && data.cal.emailSettings) || {}; }
export function senderFor(env, data, type) {
  const domain = String(env.EMAIL_DOMAIN || 'gfuchselite.com').toLowerCase();
  const es = emailSettings(data), kind = TYPE_KIND[type] || 'reminder';
  const name = String(es.fromName || 'Coach Gina').replace(/["<>\r\n]/g, '').slice(0, 60) || 'Coach Gina';
  let local = String(((es.senders || {})[kind]) || SENDER_DEFAULTS[kind] || 'notifications').trim().toLowerCase();
  if (local.includes('@')) local = local.endsWith('@' + domain) ? local.split('@')[0] : '';
  if (!/^[a-z0-9][a-z0-9._+-]{0,40}$/.test(local)) local = SENDER_DEFAULTS[kind] || 'notifications';
  return `${name} <${local}@${domain}>`;
}
export function coachEmail(env, data) {
  const e = String(emailSettings(data).alertsTo || env.COACH_EMAIL || business(data).email || '').trim();
  return EMAIL_RE.test(e) ? e : '';
}
export function famLink(env, ath) {
  const base = String(env.APP_URL || 'https://app.gfuchselite.com/').replace(/\/?$/, '/');
  return ath && ath.famToken ? `${base}?f=${encodeURIComponent(ath.famToken)}` : base;
}

export function layout(title, bodyHtml, cta) {
  return `<!doctype html><html><body style="margin:0;background:#f4f4f2;font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#111">
<div style="max-width:520px;margin:0 auto;padding:24px 16px">
<div style="background:#0a0a0a;color:#D5FF5F;font-weight:800;letter-spacing:.04em;font-size:13px;padding:14px 20px;border-radius:16px 16px 0 0">GINA FUCHS ELITE</div>
<div style="background:#fff;padding:22px 20px;border-radius:0 0 16px 16px">
<h1 style="font-size:20px;margin:0 0 12px">${esc(title)}</h1>
${bodyHtml}
${cta ? `<p style="margin:22px 0 4px"><a href="${esc(cta.url)}" style="display:inline-block;background:#D5FF5F;color:#0a0a0a;font-weight:800;text-decoration:none;padding:12px 18px;border-radius:12px">${esc(cta.label)}</a></p>` : ''}
</div>
<p style="font-size:12px;color:#777;margin:14px 4px">You get these because you train with Coach Gina. To stop emails, open the Athlete Hub, tap the bell, then Notification settings, or just reply to this email.</p>
</div></body></html>`;
}
export const para = (t) => String(t || '').split('\n').filter(Boolean).map(l => `<p style="margin:0 0 8px;font-size:15px;line-height:1.45">${esc(l)}</p>`).join('');

export async function sendEmail(env, data, { to, subject, html, text, key, type }) {
  if (!env.RESEND_API_KEY) return { ok: false, error: 'email not configured' };
  const list = (Array.isArray(to) ? to : [to]).filter(Boolean);
  if (!list.length) return { ok: false, error: 'no address' };
  const replyTo = String(emailSettings(data).replyTo || env.EMAIL_REPLY_TO || business(data || {}).email || '').trim();
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json', ...(key ? { 'Idempotency-Key': clip(key, 250) } : {}) },
    body: JSON.stringify({ from: senderFor(env, data, type), to: list, subject: clip(subject, 200), html, text, ...(EMAIL_RE.test(replyTo) ? { reply_to: replyTo } : {}) })
  });
  if (!res.ok) {
    const err = clip(await res.text().catch(() => ''), 500);
    try { await putJSON(env, `email/errors/${Date.now()}.json`, { status: res.status, err, subject: clip(subject, 120) }); } catch (_) {}
    return { ok: false, error: `resend ${res.status}` };
  }
  return { ok: true };
}

// One app notification (recap, moved, canceled, booking, athlete cancel) -> email, if that person wants it.
export async function emailForNotification(env, n) {
  const id = clip(n.id, 80);
  if (!/^[A-Za-z0-9_-]{4,80}$/.test(id)) return { ok: false, error: 'bad id' };
  const mark = `email/sent/${id}.json`;
  if (await env.STATE.head(mark)) return { ok: true, sent: 0, dup: true };
  const data = await getJSON(env, ROW);
  if (!data) return { ok: false, error: 'no data' };
  let to = [], cta = null;
  if (n.audience === 'coach') {
    const c = coachEmail(env, data);
    if (!c || (data.cal && data.cal.coachEmailAlerts === false)) return { ok: true, sent: 0 };
    to = [c]; cta = { label: 'Open the app', url: String(env.APP_URL || 'https://app.gfuchselite.com/') };
  } else {
    const ath = (data.athletes || []).find(a => a && a.id === n.athleteId);
    // A receipt Gina sends by tapping Email goes out even if the family's Email switch is off.
    const tapped = n.manual === true && n.type === 'receipt';
    if (!ath || (!tapped && !wantsEmail(data, ath))) return { ok: true, sent: 0 };
    // Portal welcome: only for an athlete who really has Portal access, and only once ever (the id mark above plus this check).
    if (n.type === 'portal_access' && (ath.appAccess !== true || ath.archived || emailSettings(data).autoPortal === false)) return { ok: true, sent: 0 };
    to = athleteEmails(ath); cta = n.type === 'portal_access' ? { label: 'Sign in to the Portal', url: String(env.APP_URL || 'https://app.gfuchselite.com/').replace(/\/?$/, '/') + '?athlete=1' } : { label: n.type === 'recap' ? 'See the recap' : 'Open the Athlete Hub', url: famLink(env, ath) };
  }
  if (!to.length) return { ok: true, sent: 0 };
  const title = clip(n.title || 'Update from Coach Gina', 120), body = clip(n.body, 4000);
  const r = await sendEmail(env, data, { to, subject: title, html: layout(title, para(body), cta), text: `${title}\n\n${body}\n\n${cta.url}`, key: `ntf-${id}`, type: n.audience === 'coach' ? 'booking' : n.type });
  if (r.ok) await putJSON(env, mark, { at: Date.now(), to: to.length });
  return r.ok ? { ok: true, sent: to.length } : r;
}

// ---- Reminder email controls (Settings › Email addresses › Session reminder email; state.cal.emailSettings.reminder) ----
export const REMINDER_DEFAULTS = {
  enabled: true, hour: 18, leadDays: 1,
  subject: 'Reminder: {athlete} {verb} {when}',
  body: 'See you {date}!\n{sessions}\nNeed to cancel or move it? Use the Athlete Hub or reply to this email.'
};
export function reminderCfg(data) {
  const r = emailSettings(data).reminder || {};
  const hour = Number.isInteger(Number(r.hour)) && r.hour !== '' && r.hour !== null ? Number(r.hour) : REMINDER_DEFAULTS.hour;
  const lead = Number.isInteger(Number(r.leadDays)) && r.leadDays !== '' && r.leadDays !== null ? Number(r.leadDays) : REMINDER_DEFAULTS.leadDays;
  return {
    enabled: r.enabled !== false,
    hour: hour >= 0 && hour <= 23 ? hour : REMINDER_DEFAULTS.hour,
    leadDays: lead >= 0 && lead <= 3 ? lead : REMINDER_DEFAULTS.leadDays,
    subject: clip(String(r.subject || '').trim() || REMINDER_DEFAULTS.subject, 150),
    body: clip(String(r.body || '').trim() || REMINDER_DEFAULTS.body, 1500)
  };
}
const whenWord = (n) => n === 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n} days`;
// {athlete} {verb} {when} {date} {sessions} {count}; anything else is left as typed.
export function fillReminder(tpl, vals) {
  return String(tpl || '').replace(/\{(athlete|verb|when|date|sessions|count)\}/g, (_, k) => String(vals[k] ?? ''));
}
export function reminderVals({ firsts, lines, day, leadDays }) {
  return { athlete: firsts.length ? firsts.join(' & ') : 'your athlete', verb: firsts.length > 1 ? 'have sessions' : 'has a session', when: whenWord(leadDays), date: niceDate(day), sessions: lines.join('\n'), count: lines.length };
}

// At the chosen hour (default 6 PM Eastern): email each family about their upcoming sessions (one email per address, every session listed).
export async function sendTomorrowReminders(env, { force = false } = {}) {
  const now = etParts();
  if (!env.RESEND_API_KEY) return { ok: true, skipped: 'email not configured' };
  const data = await getJSON(env, ROW);
  if (!data) return { ok: false, error: 'no data' };
  const cfg = reminderCfg(data);
  if (!force && !cfg.enabled) return { ok: true, skipped: 'reminder emails switched off' };
  if (!force && now.hour !== cfg.hour) return { ok: true, skipped: 'not the send hour' };
  const day = addDaysIso(now.iso, cfg.leadDays);
  const athletes = new Map((data.athletes || []).filter(a => a && a.id).map(a => [a.id, a]));
  const byAddr = new Map(); // email -> { aths:Set, items:[] }
  for (const s of data.sessions || []) {
    if (!s || s.dateIso !== day || SKIP_STATUS.has(s.status) || s._test) continue;
    const ids = new Set([...(Array.isArray(s.athleteIds) ? s.athleteIds : []), s.athleteId].filter(Boolean));
    for (const aid of ids) {
      const ath = athletes.get(aid);
      if (!ath || !wantsEmail(data, ath)) continue;
      const mark = `email/rem/${day}/${s.id}_${aid}`;
      if (await env.STATE.head(mark)) continue;
      for (const addr of athleteEmails(ath)) {
        if (!byAddr.has(addr)) byAddr.set(addr, { aths: new Map(), items: [], marks: new Set() });
        const g = byAddr.get(addr);
        g.aths.set(aid, ath); g.marks.add(mark);
        g.items.push({ ath, s });
      }
    }
  }
  const log = [];
  for (const [addr, g] of byAddr) {
    const firsts = [...g.aths.values()].map(a => String(a.name || '').split(' ')[0]).filter(Boolean);
    const lines = g.items.sort((a, b) => minutesOf(a.s.time) - minutesOf(b.s.time)).map(({ ath, s }) =>
      `${String(ath.name || '').split(' ')[0]}: ${s.lessonTitle || s.focus || 'Session'} at ${s.time || 'the scheduled time'}${s.location ? ` (${s.location})` : ''}`);
    const vals = reminderVals({ firsts, lines, day, leadDays: cfg.leadDays });
    const title = fillReminder(cfg.subject, vals), bodyText = fillReminder(cfg.body, vals);
    const firstAth = [...g.aths.values()][0];
    const cta = { label: 'Open the Athlete Hub', url: famLink(env, firstAth) };
    const r = await sendEmail(env, data, { to: addr, subject: title, html: layout(title, para(bodyText), cta), text: [title, '', bodyText, cta.url].join('\n'), key: `rem-${day}-${addr}`, type: 'reminder' });
    if (r.ok) {
      for (const m of g.marks) await env.STATE.put(m, '1');
      for (const [aid, ath] of g.aths) log.push({ athleteId: aid, athleteName: ath.name || '', title: `Reminder: ${String(ath.name || '').split(' ')[0]} has a session ${whenWord(cfg.leadDays)}`, body: g.items.filter(x => x.ath.id === aid).map(({ s }) => `${s.lessonTitle || s.focus || 'Session'} · ${s.time || ''}`).join('\n') });
    }
  }
  // Merge per athlete so a family with two addresses shows once in Gina's log.
  const seen = new Set();
  for (const e of log) {
    if (seen.has(e.athleteId)) continue; seen.add(e.athleteId);
    const at = Date.now();
    await putJSON(env, `email/log/${String(at).padStart(13, '0')}_${e.athleteId}.json`, { id: `ntf-rem-${day}-${e.athleteId}`, at, type: 'reminder', audience: 'family', ...e, tab: 'home', channels: { inapp: false, email: true, push: false } });
  }
  return { ok: true, day, emails: byAddr.size, athletes: seen.size };
}

// Sends ONE sample reminder (made-up athlete and session) to the signed-in staff member who asked, never to a family.
// Uses the wording typed in the app (unsaved draft) when given, else what is saved.
export async function sendTestReminder(env, draft = {}, to = '') {
  if (!env.RESEND_API_KEY) return { ok: false, error: 'email not configured' };
  const data = (await getJSON(env, ROW)) || {};
  to = String(to || '').trim();
  if (!EMAIL_RE.test(to)) return { ok: false, error: 'no signed-in email to send the test to' };
  const cfg = reminderCfg(data);
  const subject = clip(String(draft.subject || '').trim() || cfg.subject, 150), body = clip(String(draft.body || '').trim() || cfg.body, 1500);
  const lead = Number.isInteger(Number(draft.leadDays)) && Number(draft.leadDays) >= 0 && Number(draft.leadDays) <= 3 ? Number(draft.leadDays) : cfg.leadDays;
  const day = addDaysIso(etParts().iso, lead);
  const vals = reminderVals({ firsts: ['Ava'], lines: ['Ava: Private Hitting Lesson at 4:30 PM (GFE Training Center)'], day, leadDays: lead });
  const title = 'TEST: ' + fillReminder(subject, vals), text = fillReminder(body, vals);
  const cta = { label: 'Open the Athlete Hub', url: String(env.APP_URL || 'https://app.gfuchselite.com/') };
  const r = await sendEmail(env, data, { to, subject: title, html: layout(title, para(text), cta), text: [title, '', text, cta.url].join('\n'), type: 'reminder' });
  return r.ok ? { ok: true, to } : r;
}

export async function sendTestEmail(env) {
  const data = (await getJSON(env, ROW)) || {};
  const to = coachEmail(env, data);
  if (!to) return { ok: false, error: 'no coach email (Settings > Business email, or COACH_EMAIL)' };
  const title = 'Test email from the GF Elite app';
  const r = await sendEmail(env, data, { to, subject: title, html: layout(title, para('Email is working. Families will get the 6 PM reminder for tomorrow\'s sessions, new recaps, and moved or canceled sessions.')), text: `${title}\n\nEmail is working.`, type: 'test' });
  return r.ok ? { ok: true, to, from: senderFor(env, data, 'test') } : r;
}

export async function reminderLog(env, since) {
  const l = await env.STATE.list({ prefix: 'email/log/', startAfter: `email/log/${String(Math.max(0, since)).padStart(13, '0')}`, limit: 200 });
  const out = [];
  for (const o of l.objects) { const e = await getJSON(env, o.key); if (e) out.push(e); }
  return out;
}
