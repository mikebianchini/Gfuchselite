// ---- Read-only MCP endpoint (POST /mcp) ----
// Lets Claude / Gemini CLI ask questions about the app's data. READ ONLY: no tool writes, sends or changes anything.
// Auth: header "Authorization: Bearer <MCP_TOKEN>" (Worker secret). Secret unset = endpoint is off (404).
// Privacy: tools return only an allowlist of fields. Athletes appear as first name + last initial. Never returned:
// phone numbers, emails, addresses, birthdays, medical/emergency info, notes, family link tokens, anything from Clover or card data.
// Stateless Streamable HTTP (JSON replies, no sessions), hand-rolled so the Worker needs no extra packages.
import { oauthAccessEmail, resourceMetaUrl } from './mcpauth.js';
const ROW = 'rows/main_v2.json';
const PROTOCOL = '2025-03-26';
const todayIso = (ms = Date.now()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(ms));
const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;
const OPEN = new Set(['Due', 'Upcoming', 'Pending', 'Pending Cash', 'Unpaid', 'Scheduled']);
const LIVE = (s) => s && s.status !== 'Canceled' && !s.isBlock && !s._test;
const idsOf = (s) => [...new Set([...(Array.isArray(s.athleteIds) ? s.athleteIds : []), s.athleteId].filter(Boolean))];

// "Maya R." — the only form of a name that leaves the Worker.
export function shortName(a) {
  const full = String((a && (a.name || `${a.firstName || ''} ${a.lastName || ''}`)) || '').trim();
  if (!full) return 'Unknown';
  const parts = full.split(/\s+/);
  return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.` : parts[0];
}
const cleanAth = (a) => !!a && !a.archived && !a._test;
const money = (n) => Math.round(Number(n || 0) * 100) / 100;

function ctx(data) {
  const aths = new Map((data.athletes || []).filter(a => a && a.id).map(a => [a.id, a]));
  return { aths, nameOf: (id) => (aths.has(id) ? shortName(aths.get(id)) : 'Unknown') };
}

const TOOLS = {
  schedule: {
    description: 'Lessons on the schedule for a date range (default: today through the next 7 days). Shows time, lesson, status, how many athletes and their first name + last initial. Canceled lessons are labeled.',
    inputSchema: { type: 'object', properties: { from: { type: 'string', description: 'YYYY-MM-DD (default today)' }, to: { type: 'string', description: 'YYYY-MM-DD (default 7 days after from; max range 62 days)' } } },
    run(data, a) {
      const from = ISO_RE.test(a.from || '') ? a.from : todayIso();
      let to = ISO_RE.test(a.to || '') ? a.to : addDays(from, 7);
      if (to < from) to = from; if (to > addDays(from, 62)) to = addDays(from, 62);
      const { nameOf } = ctx(data);
      const rows = (data.sessions || []).filter(s => s && !s.isBlock && !s._test && s.dateIso >= from && s.dateIso <= to)
        .sort((x, y) => (x.dateIso + String(x.time)).localeCompare(y.dateIso + String(y.time)))
        .slice(0, 200)
        .map(s => ({ date: s.dateIso, time: s.time, lesson: s.lessonTitle || s.focus || 'Session', status: s.status === 'Canceled' ? 'Canceled' : 'On', athleteCount: idsOf(s).length, athletes: idsOf(s).slice(0, 12).map(nameOf) }));
      return { from, to, count: rows.length, sessions: rows };
    }
  },
  athlete_lookup: {
    description: 'Find athletes by name (partial ok) and summarize each: grad year, tags, lesson counts, last lesson, next lesson, amount owed. Up to 5 matches. No contact details.',
    inputSchema: { type: 'object', properties: { name: { type: 'string', description: 'Part of the athlete name' } }, required: ['name'] },
    run(data, a) {
      const q = String(a.name || '').trim().toLowerCase().slice(0, 60);
      if (q.length < 2) return { error: 'Give at least 2 letters of a name.' };
      const today = todayIso();
      const hits = (data.athletes || []).filter(x => cleanAth(x) && String(x.name || '').toLowerCase().includes(q)).slice(0, 5);
      return {
        matches: hits.map(x => {
          const mine = (data.sessions || []).filter(s => LIVE(s) && idsOf(s).includes(x.id));
          const past = mine.filter(s => s.dateIso < today).sort((p, q2) => q2.dateIso.localeCompare(p.dateIso));
          const next = mine.filter(s => s.dateIso >= today).sort((p, q2) => p.dateIso.localeCompare(q2.dateIso));
          const owed = (data.payments || []).filter(p => p && p.athleteId === x.id && OPEN.has(p.status) && !p.paidAt).reduce((n, p) => n + Number(p.amount || 0), 0);
          return { name: shortName(x), gradYear: x.gradYear || null, tags: Array.isArray(x.tags) ? x.tags.slice(0, 12).map(t => String(t).slice(0, 30)) : [], lessonsTotal: past.length, lastLesson: past[0] ? past[0].dateIso : null, nextLesson: next[0] ? `${next[0].dateIso} ${next[0].time || ''}`.trim() : null, upcomingCount: next.length, owedDollars: money(owed) };
        })
      };
    }
  },
  roster_summary: {
    description: 'Headcount of active athletes and who can sign in to the app (portal access, athlete.appAccess === true). Returns counts plus the athletes without access (first name + last initial, grad year). Archived and test athletes are not counted.',
    inputSchema: { type: 'object', properties: { list: { type: 'boolean', description: 'Include the names of athletes without access (default true)' } } },
    run(data, a) {
      const active = (data.athletes || []).filter(cleanAth);
      const withAccess = active.filter(x => x.appAccess === true), without = active.filter(x => x.appAccess !== true);
      const out = { activeAthletes: active.length, withAppAccess: withAccess.length, withoutAppAccess: without.length };
      if (a.list !== false) out.withoutAccess = without.slice(0, 300).map(x => ({ name: shortName(x), gradYear: x.gradYear || null }));
      return out;
    }
  },
  who_owes: {
    description: 'Families with unpaid lesson balances (status Due). Per athlete: amount owed, number of lessons, oldest unpaid date. Sorted by amount.',
    inputSchema: { type: 'object', properties: {} },
    run(data) {
      const { nameOf } = ctx(data); const by = new Map(); const today = todayIso();
      const sess = new Map((data.sessions || []).filter(s => s && s.id).map(s => [s.id, s]));
      for (const p of data.payments || []) {
        if (!p || !OPEN.has(p.status) || p.paidAt || !p.athleteId) continue;
        const s = sess.get(p.sessionId); if (s && s.status === 'Canceled') continue;
        const day = (s && s.dateIso) || p.dateIso || p.iso || '';
        const g = by.get(p.athleteId) || { athlete: nameOf(p.athleteId), owedDollars: 0, lessons: 0, oldest: '', pastDueDollars: 0 };
        g.owedDollars += Number(p.amount || 0); g.lessons++;
        if (day && (!g.oldest || day < g.oldest)) g.oldest = day;
        if (day && day < today) g.pastDueDollars += Number(p.amount || 0);
        by.set(p.athleteId, g);
      }
      const rows = [...by.values()].map(g => ({ ...g, owedDollars: money(g.owedDollars), pastDueDollars: money(g.pastDueDollars) })).sort((a, b) => b.owedDollars - a.owedDollars).slice(0, 100);
      return { families: rows.length, totalOwedDollars: money(rows.reduce((n, g) => n + g.owedDollars, 0)), rows };
    }
  },
  waitlist: {
    description: 'Open waitlist entries: who is waiting, for which lesson and time (or any time that day/week), and when they joined.',
    inputSchema: { type: 'object', properties: {} },
    run(data) {
      const { nameOf } = ctx(data); const today = todayIso();
      const rows = (data.waitlist || []).filter(w => w && w.status !== 'Booked' && (!w.iso || w.iso >= today)).sort((a, b) => String(a.iso).localeCompare(String(b.iso)) || (a.createdAt || 0) - (b.createdAt || 0)).slice(0, 100)
        .map(w => ({ athlete: nameOf(w.athleteId), lesson: w.lessonTitle || 'Any lesson', date: w.iso || null, time: w.timeDisplay || null, scope: w.scope || 'time', joined: w.createdAt ? todayIso(w.createdAt) : null }));
      return { count: rows.length, rows };
    }
  },
  payments_summary: {
    description: 'Money totals by month: paid vs still due (dollars, counts, paid by cash vs card). Default: last 6 months. Amounts are lesson prices as recorded in the app; no card numbers or processor details.',
    inputSchema: { type: 'object', properties: { months: { type: 'number', description: 'How many months back, 1-24 (default 6)' } } },
    run(data, a) {
      const n = Math.min(24, Math.max(1, Math.floor(Number(a.months) || 6)));
      const cutoff = addDays(todayIso(), -31 * n).slice(0, 7);
      const sess = new Map((data.sessions || []).filter(s => s && s.id).map(s => [s.id, s]));
      const months = {};
      for (const p of data.payments || []) {
        if (!p || p.status === 'Waived') continue;
        const paid = !OPEN.has(p.status);
        let day = '';
        if (paid && p.paidAt) { const d = new Date(/^\d+$/.test(String(p.paidAt)) ? Number(p.paidAt) : p.paidAt); if (!isNaN(d)) day = todayIso(d.getTime()); }
        if (!day) day = p.iso || p.dateIso || (sess.get(p.sessionId) || {}).dateIso || '';
        const mo = String(day).slice(0, 7); if (!/^\d{4}-\d{2}$/.test(mo) || mo < cutoff) continue;
        const m = months[mo] || (months[mo] = { month: mo, paidDollars: 0, paidCount: 0, dueDollars: 0, dueCount: 0, paidCashDollars: 0, paidCardDollars: 0 });
        const amt = Number(p.amount || 0);
        if (paid) { m.paidDollars += amt; m.paidCount++; if (/cash/i.test(String(p.method || ''))) m.paidCashDollars += amt; else if (/card|clover/i.test(String(p.method || ''))) m.paidCardDollars += amt; }
        else { m.dueDollars += amt; m.dueCount++; }
      }
      const years = {};
      for (const m of Object.values(months)) { const y = years[m.month.slice(0, 4)] || (years[m.month.slice(0, 4)] = { year: m.month.slice(0, 4), paidDollars: 0, dueDollars: 0 }); y.paidDollars += m.paidDollars; y.dueDollars += m.dueDollars; }
      return { note: 'Paid months use the paid date; due items use the lesson date. Each amount is the price recorded when booked (2026 and 2027 lesson prices differ); years rolls up the months shown.', years: Object.values(years).sort((x, y) => y.year.localeCompare(x.year)).map(y => ({ year: y.year, paidDollars: money(y.paidDollars), dueDollars: money(y.dueDollars) })), months: Object.values(months).sort((x, y) => y.month.localeCompare(x.month)).map(m => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, typeof v === 'number' ? money(v) : v]))) };
    }
  }
};

// Who is calling? 'token' (the static MCP_TOKEN, e.g. Claude Code), an OAuth staff email (Claude app), or '' (refused).
const callerOf = async (env, req) => {
  const got = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  const want = String(env.MCP_TOKEN || '');
  if (want.length < 20 || !got) return '';
  const enc = new TextEncoder(), [a, b] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(got)), crypto.subtle.digest('SHA-256', enc.encode(want))]);
  const x = new Uint8Array(a), y = new Uint8Array(b); let d = 0; for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
  if (d === 0) return 'token';
  return await oauthAccessEmail(env, got);
};

const reply = (id, result) => ({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

async function handleOne(env, msg, who) {
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return fail(msg && msg.id != null ? msg.id : null, -32600, 'Invalid request');
  const id = msg.id;
  if (id === undefined) return null;                                  // notification: no reply
  switch (msg.method) {
    case 'initialize': return reply(id, { protocolVersion: PROTOCOL, capabilities: { tools: {} }, serverInfo: { name: 'gfe-readonly', version: '1.0.0' }, instructions: 'Read-only view of the Gina Fuchs Elite coaching app. Athletes are shown as first name + last initial. Dates are America/New_York.' });
    case 'ping': return reply(id, {});
    case 'tools/list': return reply(id, { tools: Object.entries(TOOLS).map(([name, t]) => ({ name, description: t.description, inputSchema: t.inputSchema, annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } })) });
    case 'tools/call': {
      const name = msg.params && msg.params.name, tool = Object.prototype.hasOwnProperty.call(TOOLS, name) ? TOOLS[name] : null;
      if (!tool) return fail(id, -32602, 'Unknown tool');
      const args = (msg.params && msg.params.arguments && typeof msg.params.arguments === 'object') ? msg.params.arguments : {};
      const o = await env.STATE.get(ROW); if (!o) return reply(id, { isError: true, content: [{ type: 'text', text: 'No data yet.' }] });
      let out; try { out = tool.run(await o.json(), args); } catch (e) { return reply(id, { isError: true, content: [{ type: 'text', text: 'Tool failed.' }] }); }
      try { await env.STATE.put(`mcp/log/${String(Date.now()).padStart(13, '0')}-${Math.random().toString(36).slice(2, 6)}.json`, JSON.stringify({ at: Date.now(), who, tool: name, args: JSON.stringify(args).slice(0, 200) })); } catch (_) {}
      return reply(id, { content: [{ type: 'text', text: JSON.stringify(out, null, 1) }] });
    }
    default: return fail(id, -32601, 'Method not found');
  }
}

export async function mcpRoute(env, req, h) {
  const url = new URL(req.url);
  const J = (obj, status = 200) => new Response(obj === null ? null : JSON.stringify(obj), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  if (!env.MCP_TOKEN) return new Response('Not found', { status: 404 });
  const who = await callerOf(env, req);
  if (!who) return new Response('{"error":"unauthorized"}', { status: 401, headers: { 'content-type': 'application/json', 'WWW-Authenticate': `Bearer resource_metadata="${resourceMetaUrl(url)}"` } });
  if (req.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
  let body; try { body = JSON.parse(await req.text()); } catch (_) { return J(fail(null, -32700, 'Parse error'), 400); }
  if (Array.isArray(body)) {
    const outs = (await Promise.all(body.slice(0, 20).map(m => handleOne(env, m, who)))).filter(Boolean);
    return outs.length ? J(outs) : new Response(null, { status: 202 });
  }
  const out = await handleOne(env, body, who);
  return out ? J(out) : new Response(null, { status: 202 });
}
export const _tools = TOOLS;
