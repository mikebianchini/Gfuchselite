// ---- Family links: each family only gets their own athlete's data ----
// A family link is https://app.gfuchselite.com/?f=<famToken>. The app (in family mode) reads and writes
// /family/<famToken> instead of the whole database (/row/main_v2):
//
//   GET  /family/:token  -> a "slice" of main_v2 shaped like the full document, holding only that family's
//                           athlete(s) and their sessions, recaps, clips, payments, messages, waitlist and
//                           notifications. Other athletes' upcoming sessions are kept only as anonymous
//                           "booked" placeholders so the booking calendar can still count open spots.
//   HEAD /family/:token  -> x-updated-at of main_v2 (cheap change check)
//   PUT  /family/:token  -> the app's slice after a change. The Worker never stores it as-is: it compares it with
//                           the stored data and applies only what a family is allowed to do (book, cancel,
//                           reschedule, join/leave a waitlist, add/remove homework videos, message Gina, edit most of the profile, notification
//                           settings, read marks). Everything else in the request is ignored.
//
// A family-made email change alerts Gina and the admin and tells the OLD address (approved Dec 2026).

const ROW = 'rows/main_v2.json';
export const FAM_TOKEN_RE = /^[a-z0-9]{8,40}$/;
// New family payment lines must be unpaid. 'Due' is the current status; the rest are older names still sent by phones on an old app version.
const UNPAID = new Set(['Due', 'Pending', 'Pending Cash', 'Unpaid', 'Scheduled']);
const LIVE = (s) => s && s.status !== 'Canceled';
const clip = (v, n) => String(v ?? '').slice(0, n);

// Profile fields a family may change (Gina-only fields like tags, coach notes, credits and archive are not here).
const ATH_FIELDS = ['firstName', 'lastName', 'name', 'initials', 'ageGroup', 'gradYear', 'height', 'position', 'batsThrows', 'team', 'school', 'college', 'schoolLevel', 'recruitStatus', 'collegeInterests',
  'birthday', 'playerPhone', 'playerEmail', 'parentName', 'parentPhone', 'parentEmail', 'parent2Name', 'parent2Phone', 'parent2Email', 'email', 'emergencyContact', 'medicalNotes',
  'avatar', 'photoUrl', 'picMode', 'notifPrefs', 'msgSeenAt', 'notifSeenAt', 'monthlyGoal', 'goals', 'hwChecks', 'waiverSigned', 'waiverDate'];
// Approved-athletes-only lessons: same rule as lessonNeedsApproval() in index.html. Family phones can never write
// athlete.approvedLessons (it is not in ATH_FIELDS), so only the coach can approve.
function needsApproval(evt) {
  if (!evt) return false;
  if (evt.approvedOnly === true) return true;
  if (evt.approvedOnly === false) return false;
  return evt.type === '1-on-1 Private' && Number(evt.duration) === 60;
}
// View only athletes (set by Gina, athlete.viewOnly; not in ATH_FIELDS so families can't change it) can't book, join, waitlist or reschedule.
const viewOnly = (ath) => !!ath && ath.viewOnly === true;
// Early access (see eaActive() in index.html): until opensAt (Eastern), only athletes tagged with one of the groups may book open times.
function etLocalToMs(str) {
  const m = String(str || '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/); if (!m) return 0;
  const utc = Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5]);
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(utc)).map(x => [x.type, x.value]));
  return utc - (Date.UTC(+p.year, p.month - 1, +p.day, (+p.hour) % 24, +p.minute) - utc);
}
const eaGroupsOf = (evt) => (evt && evt.earlyAccess && evt.earlyAccess.on && Array.isArray(evt.earlyAccess.groups)) ? evt.earlyAccess.groups.map(x => String(x).toLowerCase()) : [];
function earlyLocked(evt, ath, iso) {
  const g = eaGroupsOf(evt); const e = evt && evt.earlyAccess;
  if (!g.length || !e.opensAt || Date.now() >= etLocalToMs(e.opensAt)) return false;
  if (e.startsAt && Date.now() < etLocalToMs(e.startsAt)) return false; // not started yet
  if (e.month && iso && String(iso).slice(0, 7) !== e.month) return false; // only the early-access month is gated
  return !(ath && Array.isArray(ath.tags) && ath.tags.some(t => g.includes(String(t).toLowerCase())));
}
function approvedFor(ath, evt) { return !!ath && Array.isArray(ath.approvedLessons) && ath.approvedLessons.includes(evt.id); }
const EMAIL_FIELDS = ['parentEmail', 'parent2Email', 'playerEmail', 'email'];
// Fields a brand-new booking may carry.
const SES_FIELDS = ['id', 'lessonId', 'lessonTitle', 'dateIso', 'dayKey', 'day', 'time', 'durationMin', 'duration', 'type', 'location', 'focus',
  'athletes', 'athleteId', 'athleteIds', 'spotsMax', 'status', 'payment', 'price', 'img'];
const PAY_FIELDS = ['id', 'createdAt', 'sessionId', 'athleteId', 'dateIso', 'date', 'family', 'item', 'amount', 'method', 'status'];
const WL_FIELDS = ['id', 'lessonId', 'lessonTitle', 'iso', 'time24', 'timeDisplay', 'dayNice', 'athleteId', 'athleteName', 'status', 'createdAt', 'scope'];
const NTF_COACH_TYPES = new Set(['booking', 'athlete_cancel', 'athlete_reschedule', 'homework_video']);
const NTF_FAMILY_TYPES = new Set(['confirmation']);

const pick = (o, keys) => { const out = {}; for (const k of keys) if (o[k] !== undefined) out[k] = o[k]; return out; };
const idsOf = (s) => [...new Set([...(Array.isArray(s.athleteIds) ? s.athleteIds : []), s.athleteId].filter(Boolean))];
function todayEt() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
function to24(t) {
  const m = String(t || '').match(/(\d{1,2})(?::(\d{2}))?\s*([AaPp])?/);
  if (!m) return '';
  let h = Number(m[1]) % 12; if (!m[3] ? Number(m[1]) >= 12 : /p/i.test(m[3])) h += 12;
  return `${String(h).padStart(2, '0')}:${m[2] || '00'}`;
}
const slotKey = (s) => (s && s.dateIso ? `${s.dateIso}@${to24(s.time)}` : '');

// App sign-in ("Email me my link") needs Gina or an admin to turn it on: athlete.appAccess === true.
// Everyone starts off, family link or not (Mike, Dec 8 2026). Family links themselves work without it.
export function athleteApproved(a) {
  return !!a && !a.archived && !a._test && a.appAccess === true;
}
export function familyAthletes(data, token) {
  return (data.athletes || []).filter(a => a && !a.archived && !a._test && a.famToken && a.famToken === token);
}
function threadIsOwn(t, aths) {
  return aths.some(a => t.athleteId === a.id || (t.parent && t.parent === (a.parentName || a.name)) || (a.name && String(t.athletes || '').includes(a.name)));
}

// ---- read ----
export function buildFamilySlice(data, token) {
  const aths = familyAthletes(data, token);
  if (!aths.length) return null;
  const own = new Set(aths.map(a => a.id));
  const mine = (x) => x && (own.has(x.athleteId) || (Array.isArray(x.athleteIds) && x.athleteIds.some(id => own.has(id))));
  const today = todayEt();
  const sessions = [];
  for (const s of data.sessions || []) {
    if (!s || s._test) continue;
    if (mine(s)) {
      // group session: hide the other athletes' names
      const others = idsOf(s).filter(id => !own.has(id));
      if (!others.length) { sessions.push(s); continue; }
      const ownIds = idsOf(s).filter(id => own.has(id));
      const ownNames = aths.filter(a => ownIds.includes(a.id)).map(a => a.name);
      const headcount = Math.max(idsOf(s).length, Array.isArray(s.athletes) ? s.athletes.length : 0, 1);
      sessions.push({ ...s, athleteId: ownIds[0], athleteIds: ownIds, athletes: [...ownNames, ...Array(Math.max(0, headcount - ownNames.length)).fill('Another athlete')] });
    } else if (LIVE(s) && s.dateIso && s.dateIso >= today) {
      // someone else's upcoming session: only what the booking calendar needs
      const headcount = Math.max(idsOf(s).length, Array.isArray(s.athletes) ? s.athletes.length : 0, 1);
      sessions.push({ id: s.id, lessonId: s.lessonId, lessonTitle: s.lessonTitle, dateIso: s.dateIso, dayKey: s.dayKey, day: s.day, time: s.time,
        durationMin: s.durationMin, duration: s.duration, type: s.type, location: s.location, spotsMax: s.spotsMax, status: s.status,
        athletes: Array(headcount).fill('Booked'), athleteIds: [], athleteId: '', _other: true, _modifiedAt: s._modifiedAt });
    }
  }
  const cal = data.cal || {};
  const del = data.deletedIds || {};
  return {
    athletes: aths.map(a => { const { tags, ...rest } = a; const eg = new Set(); ((cal.eventTypes) || []).forEach(e => eaGroupsOf(e).forEach(g => eg.add(g))); rest.eaGroups = (Array.isArray(tags) ? tags : []).filter(t => eg.has(String(t).toLowerCase())); return rest; }),
    sessions,
    sessionRecaps: (data.sessionRecaps || []).filter(r => mine(r) && !r.isDraft),
    videos: (data.videos || []).filter(mine),
    payments: (data.payments || []).filter(mine),
    threads: (data.threads || []).filter(t => t && threadIsOwn(t, aths)),
    waitlist: (data.waitlist || []).filter(mine),
    hwVideos: (data.hwVideos || []).filter(mine),
    notifications: (data.notifications || []).filter(n => n && n.audience !== 'coach' && own.has(n.athleteId)),
    deletedIds: Object.fromEntries(Object.entries(del).map(([k, v]) => [k, Array.isArray(v) ? v.slice(-500) : []])),
    cal: {
      bookedSlots: cal.bookedSlots || [],
      availability: cal.availability,
      locations: (cal.locations || []).map(l => ({ id: l.id, name: l.name, address: l.address, _modifiedAt: l._modifiedAt })),
      coachProfile: cal.coachProfile,
      clover: cal.clover,
      eventTypes: cal.eventTypes,
      business: cal.business || null,
      notifDefaults: cal.notifDefaults || null,
      smsSettings: cal.smsSettings ? { enabled: cal.smsSettings.enabled === true } : null, // so the Hub knows to show the Text switch
      sessionMode: cal.sessionMode || null,
      groupNames: cal.groupNames || [],
      customCues: cal.customCues || null
    },
    _family: true,
    _syncVersion: 2,
    _updatedAt: data._updatedAt
  };
}

// ---- write ----
// Returns { data, changed, emailChanges:[{ athlete, field, from, to }] }. `data` is mutated in place.
export function applyFamilyPut(data, token, inc) {
  const aths = familyAthletes(data, token);
  if (!aths.length) return null;
  const own = new Set(aths.map(a => a.id));
  const now = Date.now();
  const today = todayEt();
  let changed = false;
  const emailChanges = [];
  const touch = (x) => { x._modifiedAt = now; changed = true; };
  const freed = new Set(), taken = new Set();
  const acceptedSes = new Set(); // sessions this request booked or joined (payments may point at them)

  // athletes: own records, allowed fields only
  for (const a of Array.isArray(inc.athletes) ? inc.athletes : []) {
    if (!a || !own.has(a.id)) continue;
    const cur = data.athletes.find(x => x.id === a.id);
    let diff = false;
    for (const k of ATH_FIELDS) {
      if (!(k in a)) continue;
      if (JSON.stringify(a[k]) === JSON.stringify(cur[k])) continue;
      if (EMAIL_FIELDS.includes(k)) {
        const from = String(cur[k] || '').trim(), to = clip(a[k], 160).trim();
        if (from.toLowerCase() !== to.toLowerCase()) emailChanges.push({ athlete: cur, field: k, from, to });
        cur[k] = to;
      } else cur[k] = a[k];
      diff = true;
    }
    if (diff) touch(cur);
  }

  const sessions = data.sessions || (data.sessions = []);
  const byId = new Map(sessions.map(s => [s.id, s]));
  const events = new Map(((data.cal || {}).eventTypes || []).map(e => [e.id, e]));
  const capOf = (evt) => { if (!evt) return 1; if (evt.type === '1-on-1 Private') return 1; const c = Math.floor(Number(evt.capacity)); return c >= 1 ? c : (evt.type === 'Camp / Clinic' ? 16 : 6); };
  const headcount = (s) => Math.max(idsOf(s).length, Array.isArray(s.athletes) ? s.athletes.length : 0, 1);
  const slotBusy = (iso, t24, exceptId) => sessions.some(x => LIVE(x) && x.id !== exceptId && x.dateIso === iso && to24(x.time) === t24);
  const ownName = (id) => (aths.find(a => a.id === id) || {}).name || '';

  for (const s of Array.isArray(inc.sessions) ? inc.sessions : []) {
    if (!s || !s.id || s._other && !byId.has(s.id)) continue;
    const cur = byId.get(s.id);
    if (!cur) {
      // new booking
      const ids = idsOf(s);
      if (!ids.length || !ids.every(id => own.has(id))) continue;
      if (ids.some(id => viewOnly(data.athletes.find(x => x.id === id)))) continue; // view only
      if (s.status !== 'Confirmed' || !s.dateIso || s.dateIso < today || !events.has(s.lessonId)) continue;
      const evt = events.get(s.lessonId);
      if (needsApproval(evt) && !ids.every(id => approvedFor(data.athletes.find(x => x.id === id), evt))) continue; // not approved for this lesson
      if (ids.some(id => earlyLocked(evt, data.athletes.find(x => x.id === id), s.dateIso))) continue; // early access not open to this athlete yet
      const t24 = to24(s.time);
      const at = sessions.filter(x => LIVE(x) && x.lessonId === s.lessonId && x.dateIso === s.dateIso && to24(x.time) === t24);
      if (capOf(evt) <= 1 ? slotBusy(s.dateIso, t24) : at.length > 0) continue; // taken meanwhile (group: the app joins the existing session)
      const ns = { ...pick(s, SES_FIELDS), athleteIds: ids, athleteId: ids[0], athletes: ids.map(ownName), _modifiedAt: now };
      sessions.unshift(ns); byId.set(ns.id, ns); acceptedSes.add(ns.id); changed = true;
      if (capOf(evt) <= 1) taken.add(slotKey(ns));
      continue;
    }
    const curIds = idsOf(cur);
    const ownIn = curIds.filter(id => own.has(id));
    const others = curIds.filter(id => !own.has(id));
    const incOwn = idsOf(s).filter(id => own.has(id));
    // join a group session
    const joining = incOwn.filter(id => !ownIn.includes(id));
    if (joining.length && LIVE(cur) && LIVE(s) && cur.dateIso >= today) {
      if (joining.some(id => viewOnly(data.athletes.find(x => x.id === id)))) continue; // view only
      const evt = events.get(cur.lessonId);
      if (needsApproval(evt) && !incOwn.every(id => approvedFor(data.athletes.find(x => x.id === id), evt))) continue;
      if (incOwn.some(id => earlyLocked(evt, data.athletes.find(x => x.id === id), cur.dateIso))) continue; // early access
      if (capOf(evt) > 1) {
        const room = capOf(evt) - sessions.filter(x => LIVE(x) && x.lessonId === cur.lessonId && x.dateIso === cur.dateIso && to24(x.time) === to24(cur.time)).reduce((n, x) => n + headcount(x), 0);
        const add = joining.slice(0, Math.max(0, room));
        if (add.length) {
          cur.athleteIds = [...new Set([...curIds, ...add])];
          cur.athleteId = cur.athleteId || add[0];
          cur.athletes = [...new Set([...(Array.isArray(cur.athletes) ? cur.athletes : []), ...add.map(ownName)])];
          if (cur.type !== 'Camp / Clinic') cur.type = 'Small Group';
          acceptedSes.add(cur.id); touch(cur);
        }
      }
      continue;
    }
    if (!ownIn.length || !LIVE(cur)) continue;
    // cancel
    if (s.status === 'Canceled') {
      if (others.length) {
        // a group session: only this family leaves, the session stays on for everyone else
        cur.athleteIds = others;
        cur.athleteId = others[0];
        const drop = new Set(ownIn.map(ownName));
        cur.athletes = (Array.isArray(cur.athletes) ? cur.athletes : []).filter(n => !drop.has(n));
      } else {
        cur.status = 'Canceled';
        freed.add(slotKey(cur));
      }
      touch(cur);
      continue;
    }
    // reschedule (only a session that is all theirs, to a free time)
    if (!others.length && !ownIn.some(id => viewOnly(data.athletes.find(x => x.id === id))) && s.dateIso && (s.dateIso !== cur.dateIso || to24(s.time) !== to24(cur.time))) {
      const t24 = to24(s.time);
      if (s.dateIso < today || !t24 || slotBusy(s.dateIso, t24, cur.id)) continue;
      freed.add(slotKey(cur));
      cur.movedFrom = { iso: cur.dateIso, time24: to24(cur.time), at: now };
      cur.dateIso = s.dateIso; cur.day = clip(s.day, 40); cur.dayKey = clip(s.dayKey, 20); cur.time = clip(s.time, 12);
      taken.add(slotKey(cur));
      for (const p of data.payments || []) if (p.sessionId === cur.id) { p.dateIso = cur.dateIso; if (s.day) p.date = clip(String(s.day).replace(/^\w+,?\s*/, ''), 20); p._modifiedAt = now; }
      touch(cur);
    }
  }
  if (freed.size || taken.size) {
    const cal = data.cal || (data.cal = {});
    const still = (k) => sessions.some(x => LIVE(x) && slotKey(x) === k);
    cal.bookedSlots = [...new Set([...(cal.bookedSlots || []).filter(k => !freed.has(k) || still(k)), ...[...taken].filter(Boolean)])];
  }

  // payments: new "due" lines for sessions booked or joined in this request
  const payments = data.payments || (data.payments = []);
  const payIds = new Set(payments.map(p => p.id));
  for (const p of Array.isArray(inc.payments) ? inc.payments : []) {
    if (!p || !p.id || payIds.has(p.id)) continue;
    if (!own.has(p.athleteId) || !acceptedSes.has(p.sessionId) || !UNPAID.has(p.status)) continue;
    payments.unshift({ ...pick(p, PAY_FIELDS), status: 'Due', amount: Math.max(0, Number(p.amount) || 0), paidAt: null, _modifiedAt: now });
    payIds.add(p.id); changed = true;
  }

  // waitlist: join (new entries for own athletes) and leave (own entries listed in deletedIds)
  const waitlist = data.waitlist || (data.waitlist = []);
  const wlIds = new Set(waitlist.map(w => w.id));
  for (const w of Array.isArray(inc.waitlist) ? inc.waitlist : []) {
    if (!w || !w.id || wlIds.has(w.id) || !own.has(w.athleteId) || w.status !== 'Waiting') continue;
    if (viewOnly(data.athletes.find(x => x.id === w.athleteId))) continue; // view only
    { const we = events.get(w.lessonId); if (needsApproval(we) && !approvedFor(data.athletes.find(x => x.id === w.athleteId), we)) continue; if (earlyLocked(we, data.athletes.find(x => x.id === w.athleteId), w.iso)) continue; }
    waitlist.push({ ...pick(w, WL_FIELDS), athleteName: ownName(w.athleteId), _modifiedAt: now });
    wlIds.add(w.id); changed = true;
  }
  const incDel = (inc.deletedIds && Array.isArray(inc.deletedIds.waitlist)) ? new Set(inc.deletedIds.waitlist) : new Set();
  const leaving = waitlist.filter(w => incDel.has(w.id) && own.has(w.athleteId)).map(w => w.id);
  if (leaving.length) {
    data.waitlist = waitlist.filter(w => !leaving.includes(w.id));
    const d = data.deletedIds || (data.deletedIds = {});
    d.waitlist = [...new Set([...(d.waitlist || []), ...leaving])].slice(-500);
    changed = true;
  }

  // homework videos: a family may add a video for its own athlete's recap (file already on the media Worker under
  // homework/<athleteId>/) and remove its own. Reviewed marks are Gina's alone and are never taken from a family.
  const hwv = data.hwVideos || (data.hwVideos = []);
  const hwIds = new Set(hwv.map(v => v.id));
  for (const v of Array.isArray(inc.hwVideos) ? inc.hwVideos : []) {
    if (!v || !v.id || hwIds.has(v.id) || !own.has(v.athleteId)) continue;
    if (!/^https:\/\/[a-z0-9.-]+\/homework\/([A-Za-z0-9._-]+)\/[A-Za-z0-9._%-]+$/.test(String(v.url || ''))) continue;
    if (String(v.url).split('/homework/')[1].split('/')[0] !== v.athleteId) continue;
    const rec = (data.sessionRecaps || []).find(r => r.id === v.recapId && r.athleteId === v.athleteId && !r.isDraft);
    if (!rec || hwv.filter(x => x.recapId === v.recapId).length >= 3 || hwv.filter(x => x.athleteId === v.athleteId).length >= 60) continue;
    hwv.push({ id: clip(v.id, 60), athleteId: v.athleteId, recapId: v.recapId, url: clip(v.url, 400), fileName: clip(v.fileName, 120),
      size: Math.max(0, Number(v.size) || 0), type: 'video', at: Number(v.at) || now, reviewedAt: 0, _modifiedAt: now });
    hwIds.add(v.id); changed = true;
  }
  const hwDel = (inc.deletedIds && Array.isArray(inc.deletedIds.hwVideos)) ? new Set(inc.deletedIds.hwVideos) : new Set();
  const hwGone = hwv.filter(v => hwDel.has(v.id) && own.has(v.athleteId)).map(v => v.id);
  if (hwGone.length) {
    data.hwVideos = hwv.filter(v => !hwGone.includes(v.id));
    const d = data.deletedIds || (data.deletedIds = {});
    d.hwVideos = [...new Set([...(d.hwVideos || []), ...hwGone])].slice(-500);
    changed = true;
  }

  // messages: new messages from the family in their own threads
  const threads = data.threads || (data.threads = []);
  for (const t of Array.isArray(inc.threads) ? inc.threads : []) {
    if (!t || !t.id || !Array.isArray(t.messages)) continue;
    const fromFam = t.messages.filter(m => m && m.from === 'parent' && m.text);
    let cur = threads.find(x => x.id === t.id);
    if (!cur) {
      if (!threadIsOwn(t, aths) || !fromFam.length) continue;
      cur = { id: clip(t.id, 60), parent: clip(t.parent, 120), athletes: clip(t.athletes, 200), athleteId: aths[0].id, unread: 0, messages: [] };
      threads.unshift(cur);
    } else if (!threadIsOwn(cur, aths)) continue;
    const have = new Set((cur.messages || []).map(m => `${m.at}|${m.text}`));
    const add = fromFam.filter(m => !have.has(`${m.at}|${m.text}`)).map(m => ({ at: Number(m.at) || now, from: 'parent', time: clip(m.time, 20), text: clip(m.text, 4000) }));
    if (add.length) { cur.messages = [...(cur.messages || []), ...add]; cur.unread = (Number(cur.unread) || 0) + add.length; touch(cur); }
  }

  // notifications: alerts to Gina about this family's own actions, their booking confirmations, and read marks
  const ntfs = data.notifications || (data.notifications = []);
  const nIds = new Map(ntfs.map(n => [n.id, n]));
  for (const n of Array.isArray(inc.notifications) ? inc.notifications : []) {
    if (!n || !n.id) continue;
    const cur = nIds.get(n.id);
    if (cur) {
      if (cur.audience !== 'coach' && own.has(cur.athleteId)) {
        if (n.read && !cur.read) { cur.read = true; touch(cur); }
        else if (!n.read && cur.read && Number(n._modifiedAt) > (Number(cur._modifiedAt) || 0)) { cur.read = false; touch(cur); } // marked unread again on a newer edit
      }
      continue;
    }
    const okCoach = n.audience === 'coach' && NTF_COACH_TYPES.has(n.type) && (!n.athleteId || own.has(n.athleteId));
    const okFam = n.audience === 'family' && NTF_FAMILY_TYPES.has(n.type) && own.has(n.athleteId);
    if (!okCoach && !okFam) continue;
    ntfs.unshift({ id: clip(n.id, 80), at: Number(n.at) || now, type: n.type, audience: n.audience, athleteId: n.athleteId || '', athleteName: clip(n.athleteName, 200),
      title: clip(n.title, 200), body: clip(n.body, 2000), tab: clip(n.tab || 'home', 20), channels: n.channels && typeof n.channels === 'object' ? { inapp: !!n.channels.inapp, email: !!n.channels.email, push: !!n.channels.push } : { inapp: true, email: false, push: false }, _modifiedAt: now });
    nIds.set(n.id, ntfs[0]); changed = true;
  }

  // a family can delete its own notifications (never Gina's alerts)
  const ntfDel = (inc.deletedIds && Array.isArray(inc.deletedIds.notifications)) ? new Set(inc.deletedIds.notifications) : new Set();
  const ntfGone = ntfs.filter(n => ntfDel.has(n.id) && n.audience !== 'coach' && own.has(n.athleteId)).map(n => n.id);
  if (ntfGone.length) {
    data.notifications = ntfs.filter(n => !ntfGone.includes(n.id));
    const d = data.deletedIds || (data.deletedIds = {});
    d.notifications = [...new Set([...(d.notifications || []), ...ntfGone])].slice(-500);
    changed = true;
  }

  if (changed) { data._updatedAt = new Date().toISOString(); data._clientId = 'family-link'; }
  return { data, changed, emailChanges };
}
