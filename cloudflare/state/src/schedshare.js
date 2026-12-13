// Shareable "open times" page (Dec 2026).
// Gina's app builds a snapshot of her open lesson times (the app knows her hours, lesson rules and bookings) and PUTs it to
// /sched-share/<token> (staff/app only). Anyone with the link can open GET /schedule/<token>: a read-only list of open times.
// No athlete names, prices, notes or contact details are ever in the snapshot. Gina can turn it off (DELETE) or make a new token.
//
// R2 key: share/schedule/<token>.json
import { SHELL, note, esc } from './intake.js';

const TOK = /^[a-z0-9]{24,40}$/;
const KEY = (t) => `share/schedule/${t}.json`;
const clip = (v, n) => String(v ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, n);
const APP = (env) => String(env.APP_URL || 'https://app.gfuchselite.com/').replace(/\/?$/, '/');
const ISO = /^\d{4}-\d{2}-\d{2}$/, HM = /^\d{2}:\d{2}$/;

export const schedShareValidToken = (t) => TOK.test(t || '');

// Staff / app only: PUT stores the snapshot, DELETE turns the link off.
export async function schedShareAdmin(env, req, token, h) {
  const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...h, 'Content-Type': 'application/json' } });
  if (!TOK.test(token)) return J({ error: 'bad token' }, 400);
  if (req.method === 'DELETE') { await env.STATE.delete(KEY(token)); return J({ ok: true }); }
  if (req.method !== 'PUT') return J({ error: 'method' }, 405);
  let b; try { b = JSON.parse(await req.text()); } catch (_) { return J({ error: 'invalid json' }, 400); }
  const items = (Array.isArray(b && b.items) ? b.items : []).slice(0, 1500).map(i => ({
    d: clip(i.d, 10), t: clip(i.t, 5), len: Math.max(0, Math.min(480, Math.round(Number(i.len) || 0))),
    lesson: clip(i.lesson, 60), lid: /^[\w-]{1,60}$/.test(String(i.lid || '')) ? String(i.lid) : '', place: clip(i.place, 80), kind: clip(i.kind, 20),
    left: i.left == null ? null : Math.max(0, Math.min(99, Math.round(Number(i.left) || 0))),
    cap: Math.max(0, Math.min(99, Math.round(Number(i.cap) || 0))),
  })).filter(i => ISO.test(i.d) && HM.test(i.t) && i.lesson);
  await env.STATE.put(KEY(token), JSON.stringify({ at: Date.now(), items, note: clip(b.note, 300) }), { httpMetadata: { contentType: 'application/json' } });
  return J({ ok: true, count: items.length });
}

const CSS = `
body{padding:12px}.c{padding:18px 12px}
.day{margin-top:20px}.day h2{margin:0 0 8px}
.row{display:flex;gap:12px;align-items:center;background:var(--soft);border:1px solid var(--line);border-radius:16px;padding:11px 12px;margin-top:8px}
.tm{min-width:74px;font-weight:800;font-size:15px}.tm small{display:block;font-weight:600;color:var(--mut);font-size:12px}
.mn{flex:1;min-width:0}.mn b{display:block;font-size:15px}.mn span{display:block;color:var(--mut);font-size:13px;margin-top:1px}
.row{text-decoration:none;color:inherit}.row.off{opacity:.62}.go{font-style:normal;font-size:22px;color:var(--mut);margin-left:-2px}
.tag{flex:none;font-size:11.5px;white-space:nowrap;font-weight:800;border-radius:999px;padding:4px 10px;background:#D5FF5F;color:#010101}.tag.full{background:var(--line);color:var(--mut)}
.cta{display:block;text-align:center;text-decoration:none;margin-top:22px;height:54px;line-height:54px;border-radius:16px;background:#010101;color:#D5FF5F;font-size:16px;font-weight:800}
@media (prefers-color-scheme:dark){.cta{background:#D5FF5F;color:#010101}}
.up{margin-top:14px;font-size:12.5px;color:var(--mut);text-align:center}
`;

const fmt = (hm) => { const [h, m] = hm.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`; };
const addMin = (hm, n) => { const [h, m] = hm.split(':').map(Number); const t = h * 60 + m + n; return `${String(Math.floor(t / 60) % 24).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; };
const dayLabel = (iso) => new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
const todayEt = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());

const toMin = (hm) => { const [h, m] = String(hm).split(':').map(Number); return h * 60 + m; };
function to24(t) { const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i.exec(String(t || '').trim()); if (!m) return ''; let h = +m[1]; const p = (m[3] || '').toUpperCase(); if (p === 'PM' && h < 12) h += 12; if (p === 'AM' && h === 12) h = 0; return `${String(h).padStart(2, '0')}:${m[2]}`; }

// The snapshot is only as fresh as Gina's last publish, so on every view the page re-checks it against the live bookings:
// a time that a session now overlaps is hidden, and a group time's spots left are recounted. Only counts are used; nothing about
// the athletes leaves this function.
async function applyLiveBookings(env, items, today) {
  let data = null; try { const o = await env.STATE.get('rows/main_v2.json'); data = o ? await o.json() : null; } catch (_) {}
  if (!data || !Array.isArray(data.sessions)) return items;
  const lens = {}; items.forEach(i => { if (i.lid) lens[i.lid] = i.len; });
  const byDate = {};
  for (const s of data.sessions) {
    if (!s || s.status === 'Canceled' || !s.dateIso || s.dateIso < today) continue;
    const t = to24(s.time); if (!t) continue;
    const len = Number(s.durationMin) || lens[s.lessonId] || 30;
    const ids = Array.isArray(s.athleteIds) ? s.athleteIds.length : 0;
    (byDate[s.dateIso] = byDate[s.dateIso] || []).push({ st: toMin(t), en: toMin(t) + len, lid: s.lessonId, n: Math.max(ids, Array.isArray(s.athletes) ? s.athletes.length : 0, 1) });
  }
  const out = [];
  for (const i of items) {
    const st = toMin(i.t), en = st + (i.len || 30);
    const hit = (byDate[i.d] || []).filter(x => st < x.en && en > x.st);
    const group = i.left != null;
    if (!group) { if (hit.length) continue; out.push(i); continue; }
    if (hit.some(x => !(x.lid === i.lid && x.st === st))) continue; // something else overlaps this group time
    const taken = hit.reduce((n, x) => n + x.n, 0);
    out.push(i.cap ? { ...i, left: Math.max(0, i.cap - taken) } : i);
  }
  return out;
}

export async function schedSharePublic(env, req, token) {
  if (!TOK.test(token)) return note('Link not found', 'Check the link Coach Gina sent you.', 404);
  if (req.method !== 'GET') return note('Not allowed', '', 405);
  const o = await env.STATE.get(KEY(token));
  if (!o) return note('Link not available', 'This link is turned off or has been replaced. Ask Coach Gina for the new one.', 404);
  const snap = await o.json();
  const today = todayEt();
  const nowHm = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit' }).format(new Date());
  const upcoming = (snap.items || []).filter(i => i.d > today || (i.d === today && i.t > nowHm));
  const items = (await applyLiveBookings(env, upcoming, today)).sort((a, b) => a.d < b.d ? -1 : a.d > b.d ? 1 : a.t < b.t ? -1 : a.t > b.t ? 1 : 0);
  const days = [];
  for (const i of items) { let d = days[days.length - 1]; if (!d || d.iso !== i.d) { d = { iso: i.d, list: [] }; days.push(d); } d.list.push(i); }
  const body = days.length ? days.map(d => `<div class="day"><h2>${esc(dayLabel(d.iso))}</h2>${d.list.map(i => {
    const full = i.left === 0;
    const tag = full ? '<span class="tag full">Full</span>' : (i.left != null ? `<span class="tag">${i.left} spot${i.left === 1 ? '' : 's'} left</span>` : '<span class="tag">Open</span>');
    const rng = i.len ? `${fmt(i.t)}<small>to ${fmt(addMin(i.t, i.len))}</small>` : fmt(i.t);
    const inner = `<div class="tm">${rng}</div><div class="mn"><b>${esc(i.lesson)}</b>${i.place ? `<span>${esc(i.place)}</span>` : ''}</div>${tag}`;
    // Open times link into the Portal booking flow (sign in first if needed). Full times are not tappable.
    if (full || !i.lid) return `<div class="row off">${inner}</div>`;
    return `<a class="row" href="${esc(APP(env) + '?book=' + encodeURIComponent(i.lid + '~' + i.d + '~' + i.t).replace(/%7E/gi, '~'))}">${inner}<i class="go">›</i></a>`;
  }).join('')}</div>`).join('') : '<p class="lead" style="margin-top:22px">No open times are posted right now. Check back soon.</p>';
  const upd = new Date(snap.at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' });
  return SHELL('Open lesson times', `<h1>Open lesson times</h1><p class="lead">Coach Gina Fuchs · Fastpitch softball. Tap an open time to book it in the Portal.</p>${snap.note ? `<p class="lead">${esc(snap.note)}</p>` : ''}${body}
<a class="cta" href="${esc(APP(env))}">Sign in to the Portal to book</a><p class="up">Times change as lessons are booked. Updated ${esc(upd)} ET.</p>`, 200, CSS);
}
