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

import { LOGO_B64, LOGO_W, LOGO_H } from './logo.js';
import { renderKind, kindById, sampleVals, stripMarkup, LINE_RE } from './emailtpl.js';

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
  return [...new Set([ath.parentEmail, ath.parent2Email, ath.playerEmail, ath.email].map(e => String(e || '').trim().toLowerCase()).filter(e => EMAIL_RE.test(e)))];
}
function business(data) { return (data.cal && data.cal.business) || {}; }
// Contact line for the footer of family emails. layout()/plainText() leave a token; sendEmail fills it from Settings > Business info
// (phone). The footer email is fixed to gina@gfuchselite.com (Mike, Dec 14 2026).
export const CONTACT_HTML = '<!--GFE_CONTACT-->', CONTACT_TEXT = '{{GFE_CONTACT}}';
const fmtPhone = (p) => { const d = String(p || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, ''); return d.length === 10 ? `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}` : String(p || '').trim(); };
export function contactInfo(data) {
  const b = business(data || {});
  const o = { name: String(b.name || 'Gina Fuchs Elite').trim(), email: 'gina@gfuchselite.com', phone: fmtPhone(b.phone || '412-420-9160') };
  return o;
}
export function fillContact(data, html, text) {
  const c = contactInfo(data), mail = EMAIL_RE.test(c.email) ? c.email : '';
  const tel = c.phone ? c.phone.replace(/[^\d+]/g, '') : '';
  const h = `<br><strong style="color:#111">${esc(c.name)}</strong>${c.phone ? ` · Text/Call Gina - <a class="gfe-link" href="sms:${esc(tel)}" style="color:inherit;text-decoration:underline">${esc(c.phone)}</a>` : ''}${mail ? ` · <a class="gfe-link" href="mailto:${esc(mail)}" style="color:inherit;text-decoration:underline">${esc(mail)}</a>` : ''}`;
  const t = [c.name, c.phone ? 'Text/Call Gina - ' + c.phone : '', mail].filter(Boolean).join(' · ');
  return { html: String(html).split(CONTACT_HTML).join(h), text: String(text).split(CONTACT_TEXT).join(t) };
}
// Settings › Email in the app (state.cal.emailSettings): which @gfuchselite.com address sends each kind of email,
// where Gina's alerts go, and where family replies go. Senders must be on the verified domain (EMAIL_DOMAIN).
const SENDER_DEFAULTS = { reminder: 'notifications', recap: 'notifications', schedule: 'notifications', alert: 'notifications', confirmation: 'confirmation', receipt: 'receipt' };
const TYPE_KIND = { reminder: 'reminder', recap: 'recap', moved: 'schedule', canceled: 'schedule', booking: 'alert', athlete_cancel: 'alert', athlete_reschedule: 'alert', homework_video: 'alert', confirmation: 'confirmation', portal_access: 'confirmation', receipt: 'receipt', invoice: 'receipt', payment_reminder: 'receipt', payment_due: 'receipt', test: 'alert' };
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

// ---- The one shared email design (Dec 2026 redesign, direction A "black header, with depth") ----
// Every email goes through layout(). Table-based and inline-styled so Gmail, Apple Mail and Outlook all render it.
// Gradients always sit on a solid bgcolor, so a client that drops gradients shows plain black / flat volt.
// The logo is an inline attachment (cid:gfe-logo) added by sendEmail, so it never depends on a hosted image.
// Dark mode: prefers-color-scheme (Apple Mail, iOS Mail, Outlook.com, Gmail app on most phones).
const BRAND = { volt: '#D5FF5F', voltTop: '#E4FF8C', voltEdge: '#B9E03F', black: '#0a0a0a', slate: '#2a3340' };
const LOGO_CID = 'gfe-logo';
const EMAIL_FOOTER = 'You get these because you train with Coach Gina. To change which emails you get, open the Portal, tap the bell, then Notification settings, or just reply to this email.';
export const COACH_FOOTER = 'This is an alert for Coach Gina. You can turn these off in the Portal under Settings, then Notifications.';
const CSS = `
:root{color-scheme:light dark;supported-color-schemes:light dark}
@media only screen and (max-width:600px){.gfe-pad{padding:24px 18px !important}.gfe-h1{font-size:24px !important}.gfe-wrap{padding:12px 8px !important}}
@media (prefers-color-scheme:dark){
.gfe-bg{background:#000000 !important}
.gfe-card{background:#19202A !important;color:#F8FAFC !important}
.gfe-h1,.gfe-p{color:#F8FAFC !important}
.gfe-box{background:#232c38 !important;color:#F8FAFC !important;box-shadow:none !important}
.gfe-hd{background-image:linear-gradient(160deg,#2c3644 0%,#010101 62%) !important}
.gfe-foot{color:#94A3B8 !important}
.gfe-link{color:#D5FF5F !important}
.gfe-c-red{color:#FF8A80 !important}.gfe-c-green{color:#8BE28B !important}.gfe-c-blue{color:#8AB4FF !important}.gfe-c-gray{color:#A7B2C2 !important}
.gfe-shadow{box-shadow:0 0 0 1px #232c38 !important}
}`;

export function layout(title, bodyHtml, cta, opts = {}) {
  const foot = esc(opts.footer || EMAIL_FOOTER) + (opts.footer ? '' : CONTACT_HTML);
  const pre = esc(clip(opts.preheader || '', 120));
  const btn = cta && cta.url ? `
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:26px 0 4px"><tr><td align="center" bgcolor="${BRAND.volt}" style="border-radius:14px;background-color:${BRAND.volt};background-image:linear-gradient(${BRAND.voltTop},${BRAND.volt});border-bottom:3px solid ${BRAND.voltEdge};box-shadow:0 4px 12px rgba(150,190,20,.35)">
<a href="${esc(cta.url)}" target="_blank" style="display:block;padding:17px 20px;font-family:-apple-system,'Segoe UI',Helvetica,Arial,sans-serif;font-size:17px;font-weight:800;line-height:1.2;color:${BRAND.black};text-decoration:none;border-radius:14px">${esc(cta.label)}</a>
</td></tr></table>` : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>${esc(title)}</title><style>${CSS}</style></head>
<body style="margin:0;padding:0;background:#e6e9ec;font-family:-apple-system,'Segoe UI',Helvetica,Arial,sans-serif;color:#111">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;mso-hide:all">${pre}&#8199;&#847;&#8199;&#847;&#8199;&#847;</div>
<table role="presentation" class="gfe-bg" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#e6e9ec" style="background:#e6e9ec"><tr><td align="center" class="gfe-wrap" style="padding:24px 12px">
<table role="presentation" class="gfe-shadow" width="560" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:560px;border-radius:18px;overflow:hidden;box-shadow:0 8px 28px rgba(10,20,30,.16),0 1px 3px rgba(10,20,30,.10)">
<tr><td class="gfe-hd" align="center" bgcolor="${BRAND.black}" style="background-color:${BRAND.black};background-image:linear-gradient(160deg,${BRAND.slate} 0%,${BRAND.black} 62%);padding:30px 20px 26px;border-bottom:4px solid ${BRAND.volt}">
<img src="cid:${LOGO_CID}" width="${Math.round(LOGO_W * 64 / LOGO_H)}" height="64" alt="Gina Fuchs Elite Fastpitch" style="display:block;margin:0 auto;border:0;height:64px;width:auto;color:${BRAND.volt};font-weight:800;font-size:14px">
</td></tr>
<tr><td class="gfe-card gfe-pad" bgcolor="#ffffff" style="background-color:#ffffff;padding:28px 24px;color:#111">
<h1 class="gfe-h1" style="margin:0 0 16px;font-size:26px;line-height:1.15;letter-spacing:-.02em;font-weight:800;color:#111">${esc(title)}</h1>
${bodyHtml}${btn}
</td></tr></table>
<table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:560px"><tr><td class="gfe-foot" style="padding:16px 8px;font-size:13px;line-height:1.55;color:#3E4B5B">${foot}</td></tr></table>
</td></tr></table></body></html>`;
}
// **bold**, *italic*, ==highlight==, {red}colored{/}, [text](https://link) -> HTML (the text is escaped first, links must be http(s) or mailto).
const COLORS = { red: '#C0261B', green: '#1B7F3B', blue: '#1D4ED8', gray: '#5B6676' };
export const inline = (raw) => esc(raw)
  .replace(/\[([^\]]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)/g, (m, t, u) => `<a class="gfe-link" href="${u}" target="_blank" style="color:#0a0a0a;font-weight:700;text-decoration:underline">${t}</a>`)
  .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\*(.+?)\*/g, '<em>$1</em>')
  .replace(/==(.+?)==/g, `<span style="background-color:${BRAND.volt};color:#0a0a0a;padding:0 3px;border-radius:3px">$1</span>`)
  .replace(/\{(red|green|blue|gray)\}(.+?)\{\/\}/g, (m, c, t) => `<span class="gfe-c-${c}" style="color:${COLORS[c]}">${t}</span>`);
// Body text -> HTML. Lines starting with "• " go in one highlighted box (session lists); the rest are paragraphs.
export const para = (t) => {
  const out = []; let box = [];
  const flush = () => { if (box.length) { out.push(`<div class="gfe-box" style="background-color:#f4f6f0;background-image:linear-gradient(#fafcf5,#f1f4ea);border-left:4px solid ${BRAND.volt};border-radius:8px;padding:12px 16px;margin:0 0 16px;box-shadow:0 1px 2px rgba(10,20,30,.08);font-size:16px;line-height:1.5;color:#111">${box.join('<br>')}</div>`); box = []; } };
  for (const l of String(t || '').split('\n').filter(Boolean)) {
    if (/^•\s/.test(l)) { box.push(inline(l.replace(/^•\s*/, ''))); continue; }
    flush();
    const m = l.match(LINE_RE), center = !!m[1], size = m[2] ? m[2].trim() : '', txt = l.slice(m[0].length);
    const st = (size === '#' ? 'font-size:22px;font-weight:800;line-height:1.25;' : size === '-#' ? 'font-size:13px;line-height:1.45;' : 'font-size:16px;line-height:1.5;') + (center ? 'text-align:center;' : '');
    out.push(`<p class="gfe-p${size === '-#' ? ' gfe-foot' : ''}" style="margin:0 0 14px;${st}color:${size === '-#' ? '#5B6676' : '#111'}">${inline(txt)}</p>`);
  }
  flush(); return out.join('');
};
// Plain-text twin of a layout() email (the "text" part every email carries).
export const plainText = (title, bodyText, cta, opts = {}) => [title, '', String(bodyText || '').split('\n').map(l => /^•\s/.test(l) ? l : l.replace(LINE_RE, '')).join('\n').replace(/==(.+?)==/g, '$1').replace(/\{(?:red|green|blue|gray)\}/g, '').replace(/\{\/\}/g, '').replace(/\[([^\]]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)/g, '$1 ($2)').replace(/\*\*(.+?)\*\*/g, '$1').replace(/\*(.+?)\*/g, '$1').replace(/^•\s/gm, '- '), ...(cta && cta.url ? ['', `${cta.label}: ${cta.url}`] : []), '', '--', opts.footer || EMAIL_FOOTER, ...(opts.footer ? [] : [CONTACT_TEXT])].join('\n');

export async function sendEmail(env, data, { to, subject, html, text, key, type }) {
  if (!env.RESEND_API_KEY) return { ok: false, error: 'email not configured' };
  const list = (Array.isArray(to) ? to : [to]).filter(Boolean);
  if (!list.length) return { ok: false, error: 'no address' };
  ({ html, text } = fillContact(data, html, text));
  const replyTo = String(emailSettings(data).replyTo || env.EMAIL_REPLY_TO || business(data || {}).email || '').trim();
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json', ...(key ? { 'Idempotency-Key': clip(key, 250) } : {}) },
    body: JSON.stringify({ from: senderFor(env, data, type), to: list, subject: clip(subject, 200), html, text,
      ...(String(html).includes('cid:' + LOGO_CID) ? { attachments: [{ filename: 'logo.png', content: LOGO_B64, content_type: 'image/png', content_id: LOGO_CID }] } : {}), ...(EMAIL_RE.test(replyTo) ? { reply_to: replyTo } : {}) })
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
    to = [c]; cta = { label: 'Open the Portal', url: String(env.APP_URL || 'https://app.gfuchselite.com/') };
  } else {
    const ath = (data.athletes || []).find(a => a && a.id === n.athleteId);
    // A receipt Gina sends by tapping Email goes out even if the family's Email switch is off.
    const tapped = n.manual === true && (n.type === 'receipt' || n.type === 'invoice' || n.type === 'payment_reminder');
    if (!ath || (!tapped && !wantsEmail(data, ath))) return { ok: true, sent: 0 };
    // Portal welcome: only for an athlete who really has Portal access, and only once ever (the id mark above plus this check).
    if (n.type === 'portal_access' && (ath.appAccess !== true || ath.archived || emailSettings(data).autoPortal === false)) return { ok: true, sent: 0 };
    to = athleteEmails(ath); cta = n.type === 'portal_access' ? { label: 'Sign in to the Portal', url: String(env.APP_URL || 'https://app.gfuchselite.com/').replace(/\/?$/, '/') + '?athlete=1' } : { label: n.type === 'recap' ? 'See the recap' : 'Open the Portal', url: famLink(env, ath) };
    if (n.type === 'invoice' && n.payId && ath.famToken) cta = { ...cta, label: cta.label, url: `${cta.url}&pay=${encodeURIComponent(String(n.payId).slice(0, 60))}` };
  }
  if (!to.length) return { ok: true, sent: 0 };
  let title = clip(n.title || 'Update from Coach Gina', 120), body = clip(n.body, 4000);
  // Editable wording (Settings › Email wording): when the app sent fill-in values, the saved or default template decides the words.
  const rk = n.vals && typeof n.vals === 'object' && kindById(n.type) ? renderKind(data, n.type, n.vals) : null;
  if (rk && rk.title && rk.body) { title = rk.title; body = rk.body; if (rk.button) cta = { ...cta, label: rk.button }; }
  const opts = n.audience === 'coach' ? { footer: COACH_FOOTER, preheader: body.split('\n')[0] } : { preheader: body.split('\n')[0] };
  const r = await sendEmail(env, data, { to, subject: title, html: layout(title, para(body), cta, opts), text: plainText(title, body, cta, opts), key: `ntf-${id}`, type: n.audience === 'coach' ? 'booking' : n.type });
  if (r.ok) await putJSON(env, mark, { at: Date.now(), to: to.length });
  return r.ok ? { ok: true, sent: to.length } : r;
}

// ---- Reminder email controls (Settings › Email addresses › Session reminder email; state.cal.emailSettings.reminder) ----
export const REMINDER_DEFAULTS = {
  enabled: true, hour: 18, leadDays: 1,
  subject: 'Reminder: {athlete} {verb} {when}',
  body: 'See you {date}!\n{sessions}\nNeed to cancel or move it? Use the Portal or reply to this email.'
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
export async function sendTomorrowReminders(env, { force = false, pushed = new Set() } = {}) {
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
    const vals = reminderVals({ firsts, lines: lines.map(l => '• ' + l), day, leadDays: cfg.leadDays });
    const title = fillReminder(cfg.subject, vals), bodyText = fillReminder(cfg.body, vals);
    const firstAth = [...g.aths.values()][0];
    const cta = { label: 'Open the Portal', url: famLink(env, firstAth) };
    const r = await sendEmail(env, data, { to: addr, subject: title, html: layout(title, para(bodyText), cta, { preheader: bodyText.split('\n')[0] }), text: plainText(title, bodyText, cta), key: `rem-${day}-${addr}`, type: 'reminder' });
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
    await putJSON(env, `email/log/${String(at).padStart(13, '0')}_${e.athleteId}.json`, { id: `ntf-rem-${day}-${e.athleteId}`, at, type: 'reminder', audience: 'family', ...e, tab: 'home', channels: { inapp: false, email: true, push: pushed.has(e.athleteId) } });
  }
  return { ok: true, day, emails: byAddr.size, athletes: seen.size, logged: seen };
}

// The same reminder as a phone alert, same hour and on/off switch as the email, for families with Push on.
// Returns the athletes alerted and a function that logs the ones the email run didn't.
export async function sendPushReminders(env) {
  const none = { pushed: new Set(), log: async () => {} };
  if (!env.PUSH) return none;
  const now = etParts();
  const data = await getJSON(env, ROW);
  if (!data) return none;
  const cfg = reminderCfg(data);
  if (!cfg.enabled || now.hour !== cfg.hour) return none;
  const day = addDaysIso(now.iso, cfg.leadDays);
  const athletes = new Map((data.athletes || []).filter(a => a && a.id && !a.archived).map(a => [a.id, a]));
  const byAth = new Map();
  for (const s of data.sessions || []) {
    if (!s || s.dateIso !== day || SKIP_STATUS.has(s.status) || s._test) continue;
    for (const aid of new Set([...(Array.isArray(s.athleteIds) ? s.athleteIds : []), s.athleteId].filter(Boolean))) {
      const ath = athletes.get(aid);
      if (!ath || !Object.assign({}, ntfDefaults(data), ath.notifPrefs || {}).push) continue;
      if (await env.STATE.head(`push/rem/${day}/${s.id}_${aid}`)) continue;
      if (!byAth.has(aid)) byAth.set(aid, []);
      byAth.get(aid).push(s);
    }
  }
  const done = [];
  for (const [aid, list] of byAth) {
    const ath = athletes.get(aid), first = String(ath.name || '').split(' ')[0] || 'Your athlete';
    list.sort((a, b) => minutesOf(a.time) - minutesOf(b.time));
    const lines = list.map(s => `${s.lessonTitle || s.focus || 'Session'} at ${s.time || 'the scheduled time'}${s.location ? ` (${s.location})` : ''}`);
    const title = `Reminder: ${first} has ${list.length > 1 ? 'sessions' : 'a session'} ${whenWord(cfg.leadDays)}`;
    try {
      const r = await env.PUSH.notify([aid], { title, body: lines.join('\n'), tag: 'reminder', cat: 'gfe-change', go: 'home' });
      if (!r || !r.sent) continue;
      for (const s of list) await env.STATE.put(`push/rem/${day}/${s.id}_${aid}`, '1');
      done.push({ athleteId: aid, athleteName: ath.name || '', title, body: lines.join('\n'), pushSent: r.sent });
    } catch (e) { try { await putJSON(env, `email/errors/${Date.now()}.json`, { cron: 'push reminder ' + String(e && e.message || e) }); } catch (_) {} }
  }
  return {
    pushed: new Set(done.map(d => d.athleteId)),
    log: async (skip) => {
      for (const e of done) {
        if (skip && skip.has(e.athleteId)) continue;
        const at = Date.now();
        await putJSON(env, `email/log/${String(at).padStart(13, '0')}_${e.athleteId}.json`, { id: `ntf-rem-${day}-${e.athleteId}`, at, type: 'reminder', audience: 'family', ...e, tab: 'home', channels: { inapp: false, email: false, push: true } });
      }
    }
  };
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
  const cta = { label: 'Open the Portal', url: String(env.APP_URL || 'https://app.gfuchselite.com/') };
  const r = await sendEmail(env, data, { to, subject: title, html: layout(title, para(text), cta), text: plainText(title, text, cta), type: 'reminder' });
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

// "Email me a test" from Settings › Email wording: renders the typed (unsaved) wording with sample values and sends it only to the signed-in staff member.
export async function sendTestTemplate(env, draft = {}, to = '') {
  if (!env.RESEND_API_KEY) return { ok: false, error: 'email not configured' };
  const id = String(draft.kind || ''); const k = kindById(id);
  if (!k) return { ok: false, error: 'unknown email' };
  to = String(to || '').trim();
  if (!EMAIL_RE.test(to)) return { ok: false, error: 'no signed-in email to send the test to' };
  const data = (await getJSON(env, ROW)) || {};
  const fake = { ...data, cal: { ...(data.cal || {}), emailSettings: { ...emailSettings(data), templates: { ...(emailSettings(data).templates || {}), [id]: { subject: clip(draft.subject, 150), body: clip(draft.body, 1500), button: clip(draft.button, 40) } } } } };
  const rk = renderKind(fake, id, sampleVals(id));
  const title = 'TEST: ' + rk.title, coach = k.who === 'coach';
  const cta = { label: rk.button || 'Open the Portal', url: String(env.APP_URL || 'https://app.gfuchselite.com/') };
  const opts = coach ? { footer: COACH_FOOTER, preheader: rk.body.split('\n')[0] } : { preheader: rk.body.split('\n')[0] };
  const r = await sendEmail(env, data, { to, subject: title, html: layout(title, para(rk.body), cta, opts), text: plainText(title, rk.body, cta, opts), type: coach ? 'booking' : (id === 'receipt' || id === 'invoice' || id === 'payment_reminder') ? 'receipt' : 'confirmation' });
  return r.ok ? { ok: true, to } : r;
}
