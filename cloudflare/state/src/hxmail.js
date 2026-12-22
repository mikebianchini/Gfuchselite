// ---- HitTrax forwarding inbox ----
// Email Routing sends hitrax@gfuchselite.com to this Worker (dashboard: Email > Email Routing > Routes > Send to a Worker > gf-elite-state).
// A HitTrax email (CSV, report picture, swing videos) is read here, its files go to private storage (hitrax.js) and the session waits in
// hitrax/inbox/<id>.json. Gina's app imports it the next time she opens it (matches the athlete by name, hidden until she approves), then deletes the inbox copy.
// Nothing is sent to anyone.
import { readReportImage } from './hxvision.js';
import PostalMime from 'postal-mime';

const norm = (e) => String(e || '').trim().toLowerCase();
const hxNum = (v) => { const n = parseFloat(String(v).trim()); return isFinite(n) ? n : 0; };
const iso = (m, d, y) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const rid = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), b => (b % 36).toString(36)).join('');
const MAX_FILE = 60 * 1024 * 1024, MAX_FILES = 12;

function csvRows(text) {
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
    else if (c !== '\r') cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows.filter(r => r.some(x => String(x).trim() !== ''));
}
export function summarize(swings) {
  const hit = swings.filter(s => s[0] > 0);
  const avg = (a) => a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0;
  const r1 = (n) => Math.round(n * 10) / 10;
  const typed = swings.filter(s => s[4]);
  const pct = (t) => typed.length ? Math.round(100 * typed.filter(s => s[4] === t).length / typed.length) : 0;
  return { swings: swings.length, tracked: hit.length, avgVelo: r1(avg(hit.map(s => s[0]))), maxVelo: hit.length ? Math.max(...hit.map(s => s[0])) : 0,
    avgLA: r1(avg(hit.map(s => s[1]))), maxDist: swings.length ? Math.max(0, ...swings.map(s => s[2])) : 0, avgDist: Math.round(avg(hit.map(s => s[2]))), gb: pct('GB'), ld: pct('LD'), fb: pct('FB') };
}
// Same format the app reads: [velo, launch, dist, result, type, horizAngle, sprayX, sprayZ]
export function parseCsv(text) {
  const rows = csvRows(String(text || '').replace(/^\uFEFF/, ''));
  if (rows.length < 2) return null;
  const head = rows[0].map(h => h.trim());
  const ix = (n) => head.indexOf(n);
  if (['Date', 'Velo', 'LA', 'Dist', 'Res', 'Type', 'User'].some(n => ix(n) < 0)) return null;
  const g = (r, n) => { const i = ix(n); return i < 0 ? '' : String(r[i] == null ? '' : r[i]).trim(); };
  const swings = []; let name = '', date = '', time = '';
  for (const r of rows.slice(1)) {
    if (!name) name = g(r, 'User');
    const dm = g(r, 'Date').match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})/);
    if (dm && !date) { date = iso(dm[1], dm[2], dm[3]); time = `${dm[4].padStart(2, '0')}:${dm[5]}`; }
    swings.push([Math.round(hxNum(g(r, 'Velo')) * 10) / 10, Math.round(hxNum(g(r, 'LA')) * 10) / 10, Math.round(hxNum(g(r, 'Dist'))), g(r, 'Res'), g(r, 'Type'),
      Math.round(hxNum(g(r, 'Horiz. Angle'))), Math.round(hxNum(g(r, 'Spray Chart X')) * 10) / 10, Math.round(hxNum(g(r, 'Spray Chart Z')) * 10) / 10]);
  }
  return { name, date, time, swings, summary: summarize(swings) };
}
export function fromVideoName(fn) {
  const m = String(fn || '').match(/^(.+?)_(\d{3,6}-\d{2,6})_(\d{1,2})_(\d{1,2})_(\d{4})_(\d{1,2})_(\d{1,2})_(\d{1,2})/);
  if (!m) return null;
  return { name: m[1].replace(/_/g, ' ').trim(), key: m[2], date: iso(m[3], m[4], m[5]), time: `${m[6].padStart(2, '0')}:${m[7]}` };
}
const timeNice = (t) => { const m = String(t || '').match(/^(\d{1,2}):(\d{2})/); if (!m) return ''; const h = Number(m[1]); return `${h % 12 || 12}:${m[2]} ${h >= 12 ? 'PM' : 'AM'}`; };
// Subject fallback: "Reports, Kenzie Morgan, Created ..." or "Video Side By Side Report, Julia Ripley"
export function nameFromSubject(s) {
  const m = String(s || '').replace(/^\s*(fwd?|re):\s*/ig, '').match(/Reports?,\s*([^,]+?)(?:,|$)/i);
  return m ? m[1].trim() : '';
}
export function allowedSender(env, ...addrs) {
  const ok = new Set(['info@hittrax.com', norm(env.ADMIN_EMAIL), ...String(env.STAFF_EMAILS || '').split(',').map(norm), ...String(env.HITRAX_SENDERS || '').split(',').map(norm)].filter(Boolean));
  return addrs.map(norm).some(a => ok.has(a));
}
async function sha(text) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

// Email Routing handler. Returns { ok, id } or { ok:false, why }.
export async function handleHitraxEmail(message, env, parsedOverride) {
  const parsed = parsedOverride || await PostalMime.parse(message.raw);
  const fromHdr = parsed.from && parsed.from.address;
  if (!allowedSender(env, message.from, fromHdr)) return { ok: false, why: 'sender not allowed' };
  const atts = (parsed.attachments || []).filter(a => a && a.content && (a.content.byteLength || a.content.length));
  const csvAtt = atts.find(a => /\.csv$/i.test(a.filename || '') || /csv/i.test(a.mimeType || ''));
  const vids = atts.filter(a => /^video\//i.test(a.mimeType || '') || /\.(mp4|mov)$/i.test(a.filename || '')).sort((a, b) => String(a.filename).localeCompare(String(b.filename)));
  // Only HitTrax report pages (page1.png ...); signature pictures and logos in a forwarded email are ignored.
  const pages = atts.filter(a => /^image\//i.test(a.mimeType || '') && /^page\d+\.(png|jpe?g)$/i.test(a.filename || '')).sort((a, b) => String(a.filename).localeCompare(String(b.filename)));
  if (!csvAtt && !vids.length && !pages.length) return { ok: false, why: 'no HitTrax files' };
  if (vids.length + pages.length > MAX_FILES) return { ok: false, why: 'too many files' };
  if ([...vids, ...pages].some(a => (a.content.byteLength || a.content.length) > MAX_FILE)) return { ok: false, why: 'file too large' };
  let csv = null;
  if (csvAtt) { try { csv = parseCsv(new TextDecoder().decode(csvAtt.content)); } catch (_) { csv = null; } }
  // No CSV but a report picture: read its results table (hxvision.js). Marked fromPicture so Gina checks the numbers before approving.
  let picSwings = null;
  if (!csv && pages.length) { try { const r = await readReportImage(env, pages[0].content, pages[0].mimeType); if (r.ok) picSwings = r.swings; } catch (_) { picSwings = null; } }
  const vi = vids.map(v => fromVideoName(v.filename)).filter(Boolean);
  const name = (csv && csv.name) || (vi[0] && vi[0].name) || nameFromSubject(parsed.subject) || '';
  const date = (csv && csv.date) || (vi[0] && vi[0].date) || '';
  const time = (csv && csv.time) || (vi.length ? vi.map(v => v.time).sort()[0] : '');
  // The same email forwarded twice must not make two sessions.
  const dupKey = 'hitrax/seen/' + await sha([name.toLowerCase(), date, time, csv ? csv.swings.length : 0, ...[...vids, ...pages].map(a => a.content.byteLength || a.content.length)].join('|'));
  if (await env.STATE.head(dupKey)) return { ok: true, duplicate: true };
  const sid = 'hx_' + rid(), files = [];
  const put = async (a, kind, label) => {
    const fid = 'f' + rid();
    await env.STATE.put(`hitrax/${sid}/${fid}`, a.content, { httpMetadata: { contentType: a.mimeType || (kind === 'video' ? 'video/mp4' : 'image/png') } });
    files.push({ id: fid, kind, name: String(a.filename || '').slice(0, 120), size: a.content.byteLength || a.content.length, label });
  };
  for (let i = 0; i < vids.length; i++) { const v = fromVideoName(vids[i].filename); await put(vids[i], 'video', `Swing ${i + 1}` + (v ? ' · ' + timeNice(v.time) : '')); }
  for (let i = 0; i < pages.length; i++) await put(pages[i], 'report', pages.length > 1 ? `Report page ${i + 1}` : 'Report');
  const key = (vi[0] && vi[0].key) || '';
  const s = { id: sid, athleteId: '', hxName: name, hxKey: key, date: date || new Date().toISOString().slice(0, 10), time, kind: (csv || picSwings) ? 'report' : 'video',
    summary: csv ? csv.summary : picSwings ? summarize(picSwings) : null, swings: csv ? csv.swings : picSwings || [], fromPicture: !csv && !!picSwings, files, approved: false, approvedAt: 0, createdAt: Date.now(), _modifiedAt: Date.now(), source: 'email' };
  await env.STATE.put(`hitrax/inbox/${sid}.json`, JSON.stringify(s), { httpMetadata: { contentType: 'application/json' } });
  await env.STATE.put(dupKey, JSON.stringify({ sid, at: Date.now() }));
  return { ok: true, id: sid };
}

// Staff: GET /hitrax-inbox -> { items:[session] }   DELETE /hitrax-inbox/<id> (after the app saved it)
export async function hxInboxRoute(env, req, parts, h, json) {
  if (parts[1] === undefined && req.method === 'GET') {
    const l = await env.STATE.list({ prefix: 'hitrax/inbox/', limit: 50 });
    const items = [];
    for (const o of l.objects) { const f = await env.STATE.get(o.key); if (f) items.push(await f.json()); }
    return json({ ok: true, items }, 200, { ...h, 'Cache-Control': 'no-store' });
  }
  if (/^hx_[a-z0-9]{4,20}$/.test(parts[1] || '') && req.method === 'DELETE') { await env.STATE.delete(`hitrax/inbox/${parts[1]}.json`); return json({ ok: true }, 200, h); }
  return null;
}
