// ---- Waitlist opening texts ----
// Gina taps Send in the app when a spot opens; this Worker works out who is eligible and texts them. Never automatic.
// Eligible = on the waitlist for that lesson in a way that matches the opening (this time / any time that day / any day that week),
// not already booked there, not archived, approved for the lesson if it is approved-only, opted in to WAITLIST texts
// (athlete.notifPrefs.waitlistText === true, a separate consent from session reminders), has a number, hasn't replied STOP.
// First tap wins: the link opens the booking, and family.js refuses a booking once the spot is gone.
// Until smsSettings.waitlistLive === true every text goes ONLY to the test number in Settings (testPhone).
import { smsProvider, smsSettings, athletePhones, toE164, isOptedOut, sendSms, gsmSafe, etMinutesOf } from './sms.js';

const ROW = 'rows/main_v2.json';
const APP = 'https://app.gfuchselite.com';
const QUIET_START = 8 * 60, QUIET_END = 21 * 60;
const LIVE = (s) => s && s.status !== 'Canceled';
const to24 = (t) => { const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i.exec(String(t || '').trim()); if (!m) return String(t || ''); let h = +m[1]; const p = (m[3] || '').toUpperCase(); if (p === 'PM' && h < 12) h += 12; if (p === 'AM' && h === 12) h = 0; return `${String(h).padStart(2, '0')}:${m[2]}`; };
const idsOf = (s) => [...new Set([...(Array.isArray(s.athleteIds) ? s.athleteIds : []), s.athleteId].filter(Boolean))];
const headcount = (s) => Math.max(idsOf(s).length, Array.isArray(s.athletes) ? s.athletes.length : 0, 1);
const capOf = (evt) => { if (!evt) return 1; if (evt.type === '1-on-1 Private') return 1; const c = Math.floor(Number(evt.capacity)); return c >= 1 ? c : (evt.type === 'Camp / Clinic' ? 16 : 6); };
const needsApproval = (evt) => !!evt && (evt.approvedOnly === true || (evt.approvedOnly !== false && evt.type === '1-on-1 Private' && Number(evt.duration) === 60));
const earlyLocked = (evt, ath, iso) => { const e = evt && evt.earlyAccess; const g = e && e.on && Array.isArray(e.groups) ? e.groups.map(x => String(x).toLowerCase()) : []; if (!g.length || !e.opensAt) return false; if (e.month && iso && String(iso).slice(0, 7) !== e.month) return false; const _ms = (v) => { const q = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/); if (!q) return 0; const u = Date.UTC(+q[1], q[2] - 1, +q[3], +q[4], +q[5]); const r = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(u)).map(x => [x.type, x.value])); return u - (Date.UTC(+r.year, r.month - 1, +r.day, (+r.hour) % 24, +r.minute) - u); }; if (e.startsAt && Date.now() < _ms(e.startsAt)) return false; const m = String(e.opensAt).match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/); if (!m) return false; const utc = Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5]); const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(utc)).map(x => [x.type, x.value])); const ms = utc - (Date.UTC(+p.year, p.month - 1, +p.day, (+p.hour) % 24, +p.minute) - utc); return Date.now() < ms && !(ath && Array.isArray(ath.tags) && ath.tags.some(t => g.includes(String(t).toLowerCase()))); };
const approvedFor = (ath, evt) => !!ath && Array.isArray(ath.approvedLessons) && ath.approvedLessons.includes(evt && evt.id);
const todayIso = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(ms));
// Monday of the week an ISO date falls in
const weekStart = (iso) => { const d = new Date(iso + 'T12:00:00Z'); const k = (d.getUTCDay() + 6) % 7; d.setUTCDate(d.getUTCDate() - k); return d.toISOString().slice(0, 10); };
const nice = (iso) => new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const nice12 = (t24) => { const [h, m] = t24.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`; };

export const entryMatches = (w, o) => {
  if (!w || w.status === 'Booked') return false;
  const scope = w.scope === 'day' || w.scope === 'week' || w.scope === 'any' ? w.scope : 'time';
  if (scope === 'any') return !w.lessonId || w.lessonId === o.lessonId;
  if (w.lessonId !== o.lessonId) return false;
  if (scope === 'time') return w.iso === o.iso && w.time24 === o.time24;
  if (scope === 'day') return w.iso === o.iso;
  return weekStart(w.iso) === weekStart(o.iso);
};

export async function waitlistAudience(env, data, o, now = Date.now()) {
  const evt = ((data.cal || {}).eventTypes || []).find(e => e.id === o.lessonId);
  if (!evt || !/^\d{4}-\d{2}-\d{2}$/.test(o.iso || '') || !/^\d{2}:\d{2}$/.test(o.time24 || '')) return { ok: false, error: 'bad opening' };
  if (o.iso < todayIso(now)) return { ok: false, error: 'that time has passed' };
  const here = (data.sessions || []).filter(s => LIVE(s) && s.lessonId === o.lessonId && s.dateIso === o.iso && to24(s.time) === o.time24);
  const spots = Math.max(0, capOf(evt) - here.reduce((n, s) => n + headcount(s), 0));
  const st = smsSettings(data);
  const athletes = new Map((data.athletes || []).filter(a => a && a.id).map(a => [a.id, a]));
  const will = [], skipped = [], seen = new Set();
  const list = (data.waitlist || []).filter(w => entryMatches(w, o) && w.iso >= todayIso(now)).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  for (const w of list) {
    if (seen.has(w.athleteId)) continue; seen.add(w.athleteId);
    const ath = athletes.get(w.athleteId);
    const first = String((ath && ath.name) || w.athleteName || '').split(' ')[0] || 'Athlete';
    const skip = (why) => skipped.push({ athleteId: w.athleteId, first, why });
    if (!ath || ath.archived) { skip('not active'); continue; }
    if (here.some(s => idsOf(s).includes(ath.id))) { skip('already booked'); continue; }
    if (needsApproval(evt) && !approvedFor(ath, evt)) { skip('not approved for this lesson'); continue; }
    if (earlyLocked(evt, ath, o.iso)) { skip('early access not open to them yet'); continue; }
    if (!(ath.notifPrefs && ath.notifPrefs.waitlistText === true)) { skip('no text consent'); continue; }
    if (!ath.famToken) { skip('no family link'); continue; }
    const nums = [];
    for (const n of athletePhones(ath, st)) if (!(await isOptedOut(env, n))) nums.push(n);
    if (!nums.length) { skip('no number or replied STOP'); continue; }
    will.push({ w, ath, first, nums, entryId: w.id, athleteId: ath.id });
  }
  return { ok: true, spots, will, skipped, evt };
}

const pub = (a) => ({ ok: true, spots: a.spots, will: a.will.map(x => ({ entryId: x.entryId, athleteId: x.athleteId, first: x.first, scope: x.w.scope || 'time' })), skipped: a.skipped, live: !!a.live });

export async function previewWaitlistText(env, o) {
  const data = await env.STATE.get(ROW).then(r => r && r.json());
  if (!data) return { ok: false, error: 'no data' };
  const a = await waitlistAudience(env, data, o || {});
  if (!a.ok) return a;
  return { ...pub({ ...a, live: smsSettings(data).enabled && ((data.cal.smsSettings || {}).waitlistLive === true) }), configured: !!smsProvider(env), testPhone: !!toE164((data.cal.smsSettings || {}).testPhone) };
}

export const waitlistText = (evt, o, token) =>
  gsmSafe(`GF Elite: A spot opened ${nice(o.iso)} at ${nice12(o.time24)} (${evt.title}). Book it before it's gone: ${APP}/?f=${token}&claim=${encodeURIComponent(`${o.lessonId}~${o.iso}~${o.time24}`)} Reply STOP to opt out.`);

export async function sendWaitlistText(env, o, now = Date.now()) {
  if (!smsProvider(env)) return { ok: false, error: 'text not configured' };
  const key = String(o.id || '');
  if (!/^[A-Za-z0-9_-]{6,60}$/.test(key)) return { ok: false, error: 'bad id' };
  const data = await env.STATE.get(ROW).then(r => r && r.json());
  if (!data) return { ok: false, error: 'no data' };
  const set = (data.cal || {}).smsSettings || {};
  const live = smsSettings(data).enabled && set.waitlistLive === true;
  const test = toE164(set.testPhone);
  if (!live && !test) return { ok: false, error: 'Waitlist texts are in test mode: add a test number in Settings > Text reminders.' };
  const mins = etMinutesOf(now);
  if (mins < QUIET_START || mins > QUIET_END) return { ok: false, error: 'Texts can only go out between 8 AM and 9 PM Eastern.' };
  const a = await waitlistAudience(env, data, o, now);
  if (!a.ok) return a;
  if (a.spots < 1) return { ok: false, error: 'That spot is already taken.' };
  const pick = new Set((Array.isArray(o.entryIds) ? o.entryIds : []).map(String));
  const targets = a.will.filter(x => !pick.size || pick.has(String(x.entryId)));
  let sent = 0, failed = 0;
  for (const x of targets) {
    const mark = `sms/wl/${key}_${x.athleteId}`;
    if (await env.STATE.head(mark)) continue; // double tap
    const body = waitlistText(a.evt, o, x.ath.famToken);
    const to = live ? x.nums : [test];
    let ok = false;
    for (const n of to) { const r = await sendSms(env, n, live ? body : `[TEST for ${x.first}] ${body}`); if (r.ok) ok = true; }
    if (ok) { await env.STATE.put(mark, JSON.stringify({ at: now })); sent++; } else failed++;
  }
  return { ...pub(a), live, sent, failed, sentAt: now };
}
