// ---- Text message (SMS) session reminders ----
// Scope (Mike, Dec 2026): session reminder texts only, sent 24 hours before each session.
// OFF by default. A text goes out only when ALL of these are true:
//   1. a provider is configured on the Worker (SMS_PROVIDER + that provider's secrets, see below)
//   2. Gina turned on Settings › Notifications › Text messages (data.cal.smsSettings.enabled === true)
//   3. the family hasn't turned texts off (athlete.notifPrefs.text !== false; on by default since Dec 14 2026)
//   4. the number hasn't replied STOP (sms/optout/<number> in R2)
// Like email, the app never names a recipient: the Worker reads numbers from the stored app data.
//
// Provider config (wrangler secret put … for secrets; plain vars in wrangler.toml or the dashboard):
//   SMS_PROVIDER = "twilio" | "telnyx"
//   Twilio: TWILIO_ACCOUNT_SID (var), TWILIO_AUTH_TOKEN (secret), and TWILIO_MESSAGING_SERVICE_SID or TWILIO_FROM (+1…)
//   Telnyx: TELNYX_API_KEY (secret), TELNYX_FROM (+1…), optional TELNYX_MESSAGING_PROFILE_ID, TELNYX_PUBLIC_KEY (webhook check)
// Inbound webhook (replies, STOP/START): POST https://data.gfuchselite.com/sms/inbound
//
//   GET  /notify/status         -> also { sms: { configured, provider, enabled } }
//   POST /notify/sms-test       -> one test text to the test number in Settings (else Gina's Business phone; needs a provider; ignores the app switch)
//   GET  /notify/sms-log?since= -> reminder texts sent + replies received (the app adds them to its sent log)
//   GET  /notify/sms-optouts    -> numbers that replied STOP (staff only)
//   POST /notify/sms-audience   { sessionIds }        -> who a day-of text would reach / who it wouldn't (staff only)
//   POST /notify/sms-notice     { id, sessionIds, text } -> Gina taps Send: one text to each opted-in family of those sessions (staff only)

const ROW = 'rows/main_v2.json';
const TZ = 'America/New_York';
const SKIP_STATUS = new Set(['Canceled', 'Completed', 'No-Show', 'Late Cancel']);
const HOUR = 3600000;
// Texts are held to 8 AM – 9 PM Eastern. A reminder that would land outside that goes at the nearest edge (same day).
const QUIET_START = 8 * 60, QUIET_END = 21 * 60 - 15;
const SEND_WINDOW = 2 * HOUR;   // a reminder that couldn't go within 2 h of its time is skipped (e.g. booked < 22 h ahead)
const STOP_WORDS = new Set(['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT', 'OPTOUT', 'REVOKE']);
const START_WORDS = new Set(['START', 'UNSTOP', 'YES', 'SUBSCRIBE']);
const HELP_WORDS = new Set(['HELP', 'INFO']);
export const DEFAULT_TEMPLATE = 'GF Elite: Reminder, {athlete} has {session} tomorrow ({date}) at {time}{location}. Reply STOP to opt out.';

const getJSON = async (env, key) => { const o = await env.STATE.get(key); return o ? o.json() : null; };
const putJSON = (env, key, obj) => env.STATE.put(key, JSON.stringify(obj), { httpMetadata: { contentType: 'application/json' } });
const clip = (v, n) => String(v ?? '').slice(0, n);
const pad13 = (n) => String(n).padStart(13, '0');

// ---------- config ----------
export function smsProvider(env) {
  const p = String(env.SMS_PROVIDER || '').trim().toLowerCase();
  if (p === 'twilio' && env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && (env.TWILIO_MESSAGING_SERVICE_SID || env.TWILIO_FROM)) return 'twilio';
  if (p === 'telnyx' && env.TELNYX_API_KEY && env.TELNYX_FROM) return 'telnyx';
  return '';
}
export function smsSettings(data) {
  const s = (data && data.cal && data.cal.smsSettings) || {};
  return { enabled: s.enabled === true, reminders: s.reminders !== false, template: String(s.template || '').trim() || DEFAULT_TEMPLATE, toAthlete: s.toAthlete === true };
}

// ---------- numbers ----------
// US numbers only, stored as +1XXXXXXXXXX. Anything else is ignored.
export function toE164(v) {
  let d = String(v || '').replace(/\D/g, '');
  if (d.length === 11 && d[0] === '1') d = d.slice(1);
  if (d.length !== 10 || /^[01]/.test(d)) return '';
  return '+1' + d;
}
// Parent's phone first. The athlete's own phone only when there's no parent phone, or when Gina allows both
// (smsSettings.toAthlete). Many athletes are minors, so the parent is the default.
export function athletePhones(ath, settings) {
  const parent = toE164(ath && ath.parentPhone), parent2 = toE164(ath && ath.parent2Phone), player = toE164(ath && ath.playerPhone), other = toE164(ath && ath.phone);
  const out = [];
  if (parent) out.push(parent);
  if (parent2) out.push(parent2);
  if (player && (!(parent || parent2) || (settings && settings.toAthlete))) out.push(player);
  if (!out.length && other) out.push(other);
  return [...new Set(out)];
}
// Default ON (Mike, Dec 14 2026): only an explicit text:false turns a family off. STOP replies are still honoured per number.
export const wantsText = (ath) => !!ath && !(ath.notifPrefs && ath.notifPrefs.text === false);
const optKey = (num) => `sms/optout/${num.replace('+', '')}`;
export async function isOptedOut(env, num) { return !!(await env.STATE.head(optKey(num))); }

// ---------- time (America/New_York) ----------
function etOffsetMs(ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000;
}
// Eastern wall-clock date + minutes -> epoch ms
export function etToMs(iso, minutes) {
  const [y, m, d] = String(iso).split('-').map(Number);
  if (!y || !m || !d || !(minutes >= 0 && minutes < 1440)) return NaN;
  const wall = Date.UTC(y, m - 1, d, Math.floor(minutes / 60), minutes % 60);
  let t = wall - etOffsetMs(wall);
  t = wall - etOffsetMs(t);
  return t;
}
export function etMinutesOf(ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return (+p.hour % 24) * 60 + (+p.minute);
}
export function minutesOf(t) {
  const m = String(t || '').match(/(\d{1,2})(?::(\d{2}))?\s*([AaPp])?/);
  if (!m) return -1;
  let h = Number(m[1]) % 12; if (!m[3] ? Number(m[1]) >= 12 : /p/i.test(m[3])) h += 12;
  return h * 60 + Number(m[2] || 0);
}
// When the reminder for a session should go: 24 h before, moved inside 8 AM – 8:45 PM Eastern.
export function reminderDueMs(startMs) {
  let due = startMs - 24 * HOUR;
  const mins = etMinutesOf(due);
  if (mins < QUIET_START) due += (QUIET_START - mins) * 60000;
  else if (mins > QUIET_END) due -= (mins - QUIET_END) * 60000;
  return due;
}
const shortDate = (iso) => new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'numeric', day: 'numeric', timeZone: 'UTC' });

// ---------- message text ----------
// Plain GSM characters only (curly quotes, emoji etc. would double the cost), aiming for one 160-char segment.
export function gsmSafe(s) {
  return String(s || '').replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...')
    .replace(/[^\x0A\x0D\x20-\x7E£¥èéùìòÇØøÅåÄÖÑÜ§äöñüà¿¡]/g, '').replace(/\s+/g, ' ').trim();
}
export function reminderText(template, { athlete, session, iso, time, location }) {
  const t = String(template || DEFAULT_TEMPLATE);
  const out = t.replace(/\{athlete\}/g, athlete || 'your athlete').replace(/\{session\}/g, session || 'a session')
    .replace(/\{date\}/g, shortDate(iso)).replace(/\{time\}/g, time || 'the scheduled time')
    .replace(/\{location\}/g, location ? ` at ${location}` : '');
  let msg = gsmSafe(out);
  if (!/\bSTOP\b/i.test(msg)) msg += ' Reply STOP to opt out.';
  return clip(msg, 320);
}

// ---------- provider adapter ----------
export async function sendSms(env, to, body) {
  const provider = smsProvider(env);
  if (!provider) return { ok: false, error: 'text not configured' };
  if (!toE164(to)) return { ok: false, error: 'bad number' };
  let res;
  try {
    if (provider === 'twilio') {
      const form = new URLSearchParams({ To: to, Body: body });
      if (env.TWILIO_MESSAGING_SERVICE_SID) form.set('MessagingServiceSid', env.TWILIO_MESSAGING_SERVICE_SID); else form.set('From', env.TWILIO_FROM);
      res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(env.TWILIO_ACCOUNT_SID)}/Messages.json`, {
        method: 'POST',
        headers: { authorization: 'Basic ' + btoa(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`), 'content-type': 'application/x-www-form-urlencoded' },
        body: form.toString()
      });
    } else {
      res = await fetch('https://api.telnyx.com/v2/messages', {
        method: 'POST',
        headers: { authorization: `Bearer ${env.TELNYX_API_KEY}`, 'content-type': 'application/json' },
        body: JSON.stringify({ from: env.TELNYX_FROM, to, text: body, ...(env.TELNYX_MESSAGING_PROFILE_ID ? { messaging_profile_id: env.TELNYX_MESSAGING_PROFILE_ID } : {}) })
      });
    }
  } catch (e) { return { ok: false, error: 'network' }; }
  const txt = await res.text().catch(() => '');
  if (!res.ok) {
    try { await putJSON(env, `sms/errors/${Date.now()}.json`, { provider, status: res.status, err: clip(txt, 500), to: to.slice(-4) }); } catch (_) {}
    // Twilio 21610 / Telnyx 40300: the number replied STOP at the provider. Remember it here too.
    if (/21610|40300|opted out|blocked by STOP/i.test(txt)) { try { await env.STATE.put(optKey(to), JSON.stringify({ at: Date.now(), via: 'provider' })); } catch (_) {} }
    return { ok: false, error: `${provider} ${res.status}` };
  }
  let id = ''; try { const j = JSON.parse(txt); id = j.sid || (j.data && j.data.id) || ''; } catch (_) {}
  return { ok: true, id };
}

// ---------- 24-hour reminders (cron, every 15 minutes) ----------
export async function sendDueTextReminders(env, { now = Date.now(), dryRun = false } = {}) {
  if (!smsProvider(env) && !dryRun) return { ok: true, skipped: 'text not configured' }; // no R2 reads while off
  const data = await getJSON(env, ROW);
  if (!data) return { ok: false, error: 'no data' };
  const st = smsSettings(data);
  if (!dryRun && (!st.enabled || !st.reminders)) return { ok: true, skipped: 'text switched off in the app' };
  const athletes = new Map((data.athletes || []).filter(a => a && a.id).map(a => [a.id, a]));
  const plan = [];
  for (const s of data.sessions || []) {
    if (!s || !s.dateIso || SKIP_STATUS.has(s.status) || s._test || s.isBlock) continue;
    const startMs = etToMs(s.dateIso, minutesOf(s.time));
    if (!(startMs > now) || startMs - now > 26 * HOUR) continue;
    const due = reminderDueMs(startMs);
    if (now < due || now > due + SEND_WINDOW) continue;
    const ids = new Set([...(Array.isArray(s.athleteIds) ? s.athleteIds : []), s.athleteId].filter(Boolean));
    for (const aid of ids) {
      const ath = athletes.get(aid);
      if (!ath || ath.archived || !wantsText(ath)) continue;
      const body = reminderText(st.template, { athlete: String(ath.name || '').split(' ')[0], session: s.lessonTitle || s.focus || 'a session', iso: s.dateIso, time: s.time, location: s.location });
      for (const num of athletePhones(ath, st)) plan.push({ s, ath, num, body, mark: `sms/rem/${s.id}_${aid}_${num.replace('+', '')}` });
    }
  }
  if (dryRun) return { ok: true, dryRun: true, would: plan.map(p => ({ session: p.s.id, athlete: p.ath.name, to: '…' + p.num.slice(-4), body: p.body, segments: p.body.length <= 160 ? 1 : Math.ceil(p.body.length / 153) })) };
  let sent = 0;
  const logged = new Map();
  for (const p of plan) {
    if (await env.STATE.head(p.mark)) continue;
    if (await isOptedOut(env, p.num)) continue;
    const r = await sendSms(env, p.num, p.body);
    if (!r.ok) continue;
    await env.STATE.put(p.mark, JSON.stringify({ at: Date.now(), id: r.id }));
    sent++;
    const k = `${p.s.id}_${p.ath.id}`;
    if (!logged.has(k)) logged.set(k, { p, n: 0 });
    logged.get(k).n++;
  }
  for (const { p, n } of logged.values()) {
    const at = Date.now();
    await putJSON(env, `sms/log/${pad13(at)}_${p.ath.id}.json`, { id: `ntf-txt-${p.s.id}-${p.ath.id}`, at, type: 'reminder', audience: 'family', athleteId: p.ath.id, athleteName: p.ath.name || '',
      title: `Text reminder: ${String(p.ath.name || '').split(' ')[0]} has a session tomorrow`, body: p.body, tab: 'home', channels: { inapp: false, email: false, push: false, text: true }, textSent: n });
  }
  return { ok: true, sent };
}

// ---------- Gina's test text ----------
export async function sendTestText(env) {
  if (!smsProvider(env)) return { ok: false, error: 'text not configured' };
  const data = (await getJSON(env, ROW)) || {};
  const biz = (data.cal && data.cal.business) || {};
  // A test number saved in Settings › Text reminders wins; otherwise Gina's Business phone.
  const testTo = toE164(data.cal && data.cal.smsSettings && data.cal.smsSettings.testPhone);
  const to = testTo || toE164(biz.phone);
  if (!to) return { ok: false, error: 'no coach phone (Settings > Business phone)' };
  const r = await sendSms(env, to, 'GF Elite: Test text from the app. Session reminders by text are working. Reply STOP to opt out.');
  return r.ok ? { ok: true, to: '…' + to.slice(-4) } : r;
}

// ---------- log + opt-outs for the app ----------
export async function smsLog(env, since) {
  const out = [];
  for (const pre of ['sms/log/', 'sms/inbound/']) {
    const l = await env.STATE.list({ prefix: pre, startAfter: `${pre}${pad13(Math.max(0, since))}`, limit: 200 });
    for (const o of l.objects) { const e = await getJSON(env, o.key); if (e) out.push(e); }
  }
  return out.sort((a, b) => (a.at || 0) - (b.at || 0));
}
export async function smsOptouts(env) {
  const l = await env.STATE.list({ prefix: 'sms/optout/', limit: 1000 });
  return l.objects.map(o => '+' + o.key.split('/').pop());
}

// ---------- inbound webhook: replies, STOP / START / HELP ----------
async function hmacSha1B64(key, msg) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(key), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(msg));
  return btoa(String.fromCharCode(...new Uint8Array(sig)));
}
const b64bytes = (s) => Uint8Array.from(atob(s), c => c.charCodeAt(0));
function safeEq(a, b) { if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }

// Twilio: X-Twilio-Signature = base64(HMAC-SHA1(authToken, fullUrl + sorted(key+value)))
async function twilioInbound(env, req, raw) {
  const params = new URLSearchParams(raw);
  const keys = [...new Set(params.keys())].sort();
  const signed = req.url + keys.map(k => k + params.getAll(k).join('')).join('');
  const expect = await hmacSha1B64(env.TWILIO_AUTH_TOKEN, signed);
  if (!safeEq(expect, req.headers.get('x-twilio-signature') || '')) return null;
  return { from: params.get('From') || '', text: params.get('Body') || '', id: params.get('MessageSid') || '' };
}
// Telnyx: ed25519 over `${telnyx-timestamp}|${rawBody}` with the account's public key (TELNYX_PUBLIC_KEY, base64)
async function telnyxInbound(env, req, raw) {
  if (!env.TELNYX_PUBLIC_KEY) return null;
  const ts = req.headers.get('telnyx-timestamp') || '', sig = req.headers.get('telnyx-signature-ed25519') || '';
  if (!ts || !sig || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return null;
  try {
    const key = await crypto.subtle.importKey('raw', b64bytes(env.TELNYX_PUBLIC_KEY), { name: 'Ed25519' }, false, ['verify']);
    if (!(await crypto.subtle.verify('Ed25519', key, b64bytes(sig), new TextEncoder().encode(`${ts}|${raw}`)))) return null;
  } catch (_) { return null; }
  let j; try { j = JSON.parse(raw); } catch (_) { return null; }
  const d = j && j.data;
  if (!d || d.event_type !== 'message.received') return { ignore: true };
  const p = d.payload || {};
  return { from: (p.from && p.from.phone_number) || '', text: p.text || '', id: p.id || '' };
}

// The provider answers STOP / HELP itself (Twilio Advanced Opt-Out, Telnyx auto-response); we just remember it.
export async function smsInbound(env, req) {
  const provider = smsProvider(env);
  const ok = (provider === 'twilio') ? new Response('<Response/>', { headers: { 'content-type': 'text/xml' } }) : new Response('ok');
  if (!provider) return new Response('not configured', { status: 404 });
  const raw = clip(await req.text(), 20000);
  const m = provider === 'twilio' ? await twilioInbound(env, req, raw) : await telnyxInbound(env, req, raw);
  if (!m) return new Response('bad signature', { status: 403 });
  if (m.ignore) return ok;
  const from = toE164(m.from);
  if (!from) return ok;
  const word = String(m.text || '').trim().toUpperCase().replace(/[^A-Z]/g, '');
  const at = Date.now();
  let kind = 'reply';
  if (STOP_WORDS.has(word)) { kind = 'stop'; await env.STATE.put(optKey(from), JSON.stringify({ at, via: 'reply' })); }
  else if (START_WORDS.has(word)) { kind = 'start'; await env.STATE.delete(optKey(from)); }
  else if (HELP_WORDS.has(word)) kind = 'help';
  // Who is it? (for Gina's log). Match on any phone on file.
  const data = await getJSON(env, ROW);
  const ath = data && (data.athletes || []).find(a => a && [a.parentPhone, a.parent2Phone, a.playerPhone, a.phone].some(p => toE164(p) === from));
  const name = ath ? String(ath.name || '') : '';
  const title = kind === 'stop' ? `${name || 'A family'} turned off texts (replied STOP)` : kind === 'start' ? `${name || 'A family'} turned texts back on` : kind === 'help' ? `${name || 'Someone'} texted HELP` : `Text reply from ${name || '…' + from.slice(-4)}`;
  await putJSON(env, `sms/inbound/${pad13(at)}_${(m.id || Math.random().toString(36).slice(2)).replace(/[^A-Za-z0-9]/g, '').slice(0, 40)}.json`, {
    id: `ntf-txtin-${at}`, at, type: 'text_reply', audience: 'coach', athleteId: ath ? ath.id : '', athleteName: name, title, body: clip(m.text, 300), tab: 'home', channels: { inapp: true, email: false, push: false, text: false }
  });
  return ok;
}

// ---------- day-of notices Gina sends by tapping Send (cancellations, delays, parking/entrance changes) ----------
// Never automatic. Gina picks the sessions and types the message in the app; the Worker finds the families
// (opted in to Text, not STOPped) from the stored data, so the app never names a recipient or a number.
export const NOTICE_MAX = 300;
export function noticeText(text) {
  let msg = gsmSafe(text).replace(/^GF Elite:\s*/i, '');
  msg = clip(msg, NOTICE_MAX);
  if (!msg) return '';
  msg = `GF Elite: ${msg}`;
  if (!/\bSTOP\b/i.test(msg)) msg += ' Reply STOP to opt out.';
  return msg;
}
export async function textAudience(env, data, sessionIds) {
  const ids = new Set((Array.isArray(sessionIds) ? sessionIds : []).map(String).slice(0, 200));
  const st = smsSettings(data);
  const athletes = new Map((data.athletes || []).filter(a => a && a.id).map(a => [a.id, a]));
  const seen = new Set(), will = [], notOptedIn = [], noPhone = [], optedOut = [];
  for (const s of data.sessions || []) {
    if (!s || !ids.has(String(s.id)) || s._test) continue;
    const aids = new Set([...(Array.isArray(s.athleteIds) ? s.athleteIds : []), s.athleteId].filter(Boolean));
    for (const aid of aids) {
      if (seen.has(aid)) continue; seen.add(aid);
      const ath = athletes.get(aid); if (!ath || ath.archived) continue;
      const first = String(ath.name || '').split(' ')[0] || 'Athlete';
      if (!wantsText(ath)) { notOptedIn.push(first); continue; }
      const nums = athletePhones(ath, st);
      if (!nums.length) { noPhone.push(first); continue; }
      const ok = [];
      for (const n of nums) { if (await isOptedOut(env, n)) continue; ok.push(n); }
      if (!ok.length) { optedOut.push(first); continue; }
      will.push({ athlete: ath, first, nums: ok });
    }
  }
  return { will, notOptedIn, noPhone, optedOut };
}
const pubAudience = (a) => ({ will: a.will.map(w => w.first), notOptedIn: a.notOptedIn, noPhone: a.noPhone, optedOut: a.optedOut });

export async function previewTextNotice(env, sessionIds) {
  const data = await getJSON(env, ROW);
  if (!data) return { ok: false, error: 'no data' };
  return { ok: true, configured: !!smsProvider(env), enabled: smsSettings(data).enabled, ...pubAudience(await textAudience(env, data, sessionIds)) };
}

export async function sendTextNotice(env, { id, sessionIds, text, now = Date.now() }) {
  if (!smsProvider(env)) return { ok: false, error: 'text not configured' };
  const key = String(id || '');
  if (!/^[A-Za-z0-9_-]{6,60}$/.test(key)) return { ok: false, error: 'bad id' };
  const data = await getJSON(env, ROW);
  if (!data) return { ok: false, error: 'no data' };
  if (!smsSettings(data).enabled) return { ok: false, error: 'text switched off in the app' };
  const body = noticeText(text);
  if (!body) return { ok: false, error: 'write a message first' };
  const mins = etMinutesOf(now);
  if (mins < QUIET_START || mins > 21 * 60) return { ok: false, error: 'Texts can only go out between 8 AM and 9 PM Eastern.' };
  const aud = await textAudience(env, data, sessionIds);
  let sent = 0, failed = 0;
  const who = [];
  for (const w of aud.will) {
    let fresh = 0;
    for (const num of w.nums) {
      const mark = `sms/bc/${key}_${w.athlete.id}_${num.replace('+', '')}`;
      if (await env.STATE.head(mark)) continue; // double tap / retry: already sent
      const r = await sendSms(env, num, body);
      if (r.ok) { await env.STATE.put(mark, JSON.stringify({ at: Date.now(), id: r.id })); fresh++; sent++; } else failed++;
    }
    if (fresh) who.push(w);
  }
  for (const w of who) {
    const at = Date.now();
    await putJSON(env, `sms/log/${pad13(at)}_${w.athlete.id}.json`, { id: `ntf-txtn-${key}-${w.athlete.id}`, at, type: 'text_notice', audience: 'family', athleteId: w.athlete.id, athleteName: w.athlete.name || '',
      title: `Text sent to ${w.first}'s family`, body, tab: 'home', channels: { inapp: false, email: false, push: false, text: true }, textSent: w.nums.length });
  }
  return { ok: true, sent, failed, ...pubAudience(aud) };
}
