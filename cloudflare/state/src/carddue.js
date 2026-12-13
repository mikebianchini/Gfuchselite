// ---- "Card payment due" emails, 48 hours before a lesson (v3.198.0) ----
// Rule (Mike, Dec 12 2026): paying by card isn't required until 48 h before the lesson. A family that chose Card at
// booking and hasn't paid gets ONE email when the lesson is 48 h away, with the amount and a Pay button (Clover).
// Cash / pay-at-lesson bookings get nothing. Nothing goes out once paid, waived, canceled or completed.
// Booked inside 48 h = card payment was due at booking (checkout sent them to Clover), so no reminder follows.
// A payment gets at most one of these, ever (marker carddue/sent/<payId>), so a reschedule can't cause a repeat.
// Runs from the */15 cron. Email only (the approved text scope is session reminders only). Switch: emailSettings.autoCardDue.
import { sendEmail, layout, para, athleteEmails, famLink, wantsEmail, emailSettings, SKIP_STATUS } from './email.js';
import { etToMs, minutesOf, etMinutesOf } from './sms.js';
import { inAppReady, feePct, feeCentsFor } from './inappcfg.js';

const ROW = 'rows/main_v2.json';
const HOUR = 3600000;
const LEAD = 48 * HOUR;
// Go-live cutoff (Dec 12 2026, 2 PM ET): only lessons whose 48 h mark comes after this get an email, so nothing already inside 48 h is back-filled.
const START_MS = Date.UTC(2026, 11, 12, 19, 0, 0);
const QUIET_START = 8 * 60, QUIET_END = 21 * 60 - 15;   // same 8 AM - 8:45 PM Eastern window as the text reminders
const getJSON = async (env, key) => { const o = await env.STATE.get(key); return o ? o.json() : null; };
const putJSON = (env, key, obj) => env.STATE.put(key, JSON.stringify(obj), { httpMetadata: { contentType: 'application/json' } });
const pad13 = (n) => String(n).padStart(13, '0');
const money = (cents) => '$' + (cents / 100).toFixed(2).replace(/\.00$/, '');
const shortDay = (iso) => new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });

export const cardDueEnabled = (data) => emailSettings(data).autoCardDue !== false;

// 48 h before the start, nudged into 8 AM - 8:45 PM Eastern (earlier when it lands late at night, later when it lands before 8 AM).
export function cardDueMs(startMs) {
  let due = startMs - LEAD;
  const mins = etMinutesOf(due);
  if (mins < QUIET_START) due += (QUIET_START - mins) * 60000;
  else if (mins > QUIET_END) due -= (mins - QUIET_END) * 60000;
  return due;
}

const OPEN = /^(due|pending|unpaid|scheduled)$/i;
// Family chose card at booking: checkout stores method "Card" (cash is "Cash at Session"). Coach-made rows use other methods.
const isCardChoice = (p) => /^card$/i.test(String(p.method || '').trim());

// Same math as the app's payRowPrices(): cash amount + the lesson's card fee (or the one fee all lessons share).
function cardFeeFor(data, s) {
  const types = (data.cal && data.cal.eventTypes) || [];
  const norm = (v) => String(v || '').trim().toLowerCase();
  const names = [s.lessonTitle, s.focus, s.type].map(norm).filter(Boolean);
  const les = types.find(t => t.id === s.lessonId) || types.find(t => t.title && names.includes(norm(t.title)));
  const diff = (t) => Math.max(0, Number(t.cardPrice ?? t.price ?? 0) - Number(t.cashPrice ?? t.price ?? 0));
  if (les) return diff(les);
  const fees = [...new Set(types.map(diff).filter(f => f > 0))];
  return fees.length === 1 ? fees[0] : 0;
}

// feeInfo { cents, pct } (in-app payments): lines show lesson prices, then one processing fee line on the total, so the email matches the charge.
export function buildCardDueText(items, feeInfo) {
  const firsts = [...new Set(items.map(i => i.first))];
  const total = items.reduce((n, i) => n + i.cents, 0) + (feeInfo ? feeInfo.cents : 0);
  const one = items.length === 1;
  const title = one ? `Payment due: ${items[0].first}'s ${items[0].lesson}` : `Payment due for ${items.length} upcoming lessons`;
  const lines = items.map(i => `${i.first}: ${i.lesson}, ${i.when} - ${money(i.cents)}`);
  const body = one
    ? [`Hi! ${items[0].first}'s ${items[0].lesson} is coming up on ${items[0].when}, and your card payment of ${money(total)}${feeInfo ? ` (${money(items[0].cents)} + ${money(feeInfo.cents)} card processing fee)` : ''} is now due.`,
       `You can pay online in under a minute: card, Apple Pay and Google Pay all work.`,
       `Questions? Just reply to this email. See you soon!`]
    : [`Hi! Card payment is now due for ${firsts.length > 1 ? 'these upcoming lessons' : `${firsts[0]}'s upcoming lessons`}:`, ...lines, ...(feeInfo ? [`Card processing fee (${feeInfo.pct}%): ${money(feeInfo.cents)}`] : []), `Total: ${money(total)}`,
       `You can pay it all online in one go: card, Apple Pay and Google Pay all work.`,
       `Questions? Just reply to this email. See you soon!`];
  return { title, body: body.join('\n'), cta: `Pay ${money(total)} now` };
}

export async function sendCardDueNotices(env, { now = Date.now(), dryRun = false } = {}) {
  if (!env.RESEND_API_KEY && !dryRun) return { ok: true, skipped: 'email not configured' };
  const data = await getJSON(env, ROW);
  if (!data) return { ok: false, error: 'no data' };
  if (!dryRun && !cardDueEnabled(data)) return { ok: true, skipped: 'card payment emails switched off' };
  const athletes = new Map((data.athletes || []).filter(a => a && a.id).map(a => [a.id, a]));
  const sessions = new Map((data.sessions || []).filter(s => s && s.id).map(s => [s.id, s]));
  const byAddr = new Map();   // email -> { items: [], payIds: [], aths: Map }
  const skipped = [];
  for (const p of data.payments || []) {
    if (!p || !p.id || !p.sessionId || !p.athleteId) continue;
    if (!OPEN.test(String(p.status || '')) || p.paidAt || !isCardChoice(p)) continue;
    const s = sessions.get(p.sessionId), ath = athletes.get(p.athleteId);
    if (!s || !ath || ath.archived || s._test || s.isBlock || SKIP_STATUS.has(s.status) || !s.dateIso) continue;
    if (/paid/i.test(String(s.payment || '')) && !/unpaid/i.test(String(s.payment || ''))) continue;
    const startMs = etToMs(s.dateIso, minutesOf(s.time));
    if (!(startMs > now + HOUR) || startMs - now > LEAD + 8 * HOUR) continue;   // past / about to start / still far off
    const due = cardDueMs(startMs);
    if (now < due || due < START_MS) continue;
    // Booked after the 48 h mark: card payment was due at booking, so the checkout already asked. No reminder.
    if (Number(p.createdAt) > due) { skipped.push({ pay: p.id, why: 'booked inside 48 h' }); continue; }
    const key = `s:${s.id}:${ath.id}`;
    if (await env.STATE.head(`pay/paidkeys/${encodeURIComponent(key)}`)) continue;   // Clover confirmed, app hasn't recorded it yet
    if (await env.STATE.head(`carddue/sent/${p.id}`)) continue;
    const ia = inAppReady(env, data);
    const cents = ia ? Math.round(Number(p.amount || 0) * 100) : Math.round((Number(p.amount || 0) + cardFeeFor(data, s)) * 100);   // in-app: the lesson price; the fee % is added once on the total
    if (cents < 50) continue;
    if (!wantsEmail(data, ath)) continue;
    const first = String(ath.name || '').split(' ')[0] || 'Your athlete';
    const item = { key, pay: p.id, first, athleteId: ath.id, athleteName: ath.name || '', cents, startMs, lesson: s.lessonTitle || s.focus || 'session', date: shortDay(s.dateIso), when: `${shortDay(s.dateIso)} at ${s.time}` };
    for (const addr of athleteEmails(ath)) {
      if (!byAddr.has(addr)) byAddr.set(addr, { items: [], aths: new Map(), ath });
      const g = byAddr.get(addr);
      g.items.push(item); g.aths.set(ath.id, ath);
    }
  }
  const iaOn = inAppReady(env, data), pct = feePct(data);
  const feeFor = (its) => iaOn ? { pct, cents: feeCentsFor(its.reduce((n, i) => n + i.cents, 0), pct) } : null;
  const plan = [...byAddr].map(([addr, g]) => ({ addr, g, items: g.items.sort((a, b) => a.startMs - b.startMs), text: buildCardDueText(g.items.slice().sort((a, b) => a.startMs - b.startMs), feeFor(g.items)) }));
  if (dryRun) return { ok: true, dryRun: true, skipped, would: plan.map(({ addr, items, text }) => ({ to: addr.replace(/^(.).*(@.*)$/, '$1…$2'), subject: text.title, body: text.body, button: text.cta, pays: items.map(i => i.pay) })) };
  let sent = 0;
  const logged = new Set();
  for (const { addr, g, items, text } of plan) {
    const total = items.reduce((n, i) => n + i.cents, 0) + (iaOn ? feeFor(items).cents : 0);
    const token = Array.from(crypto.getRandomValues(new Uint8Array(14)), b => b.toString(36).padStart(2, '0')).join('').slice(0, 28);
    const first = items[0];
    await putJSON(env, `pay/intents/${token}.json`, {
      ...(iaOn ? { mode: 'inapp' } : {}), token, athleteId: first.athleteId, athleteName: [...new Set(items.map(i => i.athleteName))].join(' & ').slice(0, 80),
      payerName: String(g.ath.parentName || '').replace(/\s+family$/i, '').trim().slice(0, 120), payerEmail: addr,
      items: items.map(i => ({ key: i.key, title: String(i.lesson).slice(0, 80), date: i.date, amountCents: i.cents })), totalCents: iaOn ? total - feeFor(items).cents : total, paidKeys: [], created: Date.now(), updated: Date.now()
    });
    const payUrl = `https://data.gfuchselite.com/pay/${token}`;
    const r = await sendEmail(env, data, { to: addr, subject: text.title, html: layout(text.title, para(text.body), { label: text.cta, url: payUrl }), text: [text.title, '', text.body, '', payUrl].join('\n'), key: `carddue-${items.map(i => i.pay).sort().join('-')}`.slice(0, 200), type: 'payment_due' });
    if (!r.ok) { await env.STATE.delete(`pay/intents/${token}.json`); continue; }
    sent++;
    for (const i of items) {
      await putJSON(env, `carddue/sent/${i.pay}`, { at: Date.now(), to: addr.replace(/^(.).*(@.*)$/, '$1…$2'), startMs: i.startMs });
      if (logged.has(i.pay)) continue; logged.add(i.pay);
      const at = Date.now();
      await putJSON(env, `email/log/${pad13(at)}_${i.athleteId}.json`, { id: `ntf-carddue-${i.pay}`, at, type: 'reminder', audience: 'family', athleteId: i.athleteId, athleteName: i.athleteName,
        title: `Payment due email: ${i.first}'s ${i.lesson}`, body: `${i.when} · ${money(i.cents)} by card`, tab: 'home', channels: { inapp: false, email: true, push: false } });
    }
  }
  return { ok: true, sent };
}
