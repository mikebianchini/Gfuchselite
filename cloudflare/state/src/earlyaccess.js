// Early access ("Groups first", Dec 2026). A block of open hours (a day's hours in availability.dateOverrides, or a lesson time in
// availability.rules) can carry ea = { groups: [tag names], until: ms }. Until then only athletes tagged with one of the groups may
// book times that block offers. A time offered by any block without a hold is public. Mirrors calSlotsInfo() in index.html.
const mins = (hm) => { const m = String(hm || '').match(/^(\d{1,2}):(\d{2})/); return m ? Number(m[1]) * 60 + Number(m[2]) : -1; };
const live = (b, now) => !!(b && b.ea && Array.isArray(b.ea.groups) && b.ea.groups.length && Number(b.ea.until) > now);

function ruleMatches(r, iso) {
  if (!r || !iso) return false;
  if (Array.isArray(r.skip) && r.skip.includes(iso)) return false;
  if (r.repeat === 'none') return iso === r.from;
  if (r.from && iso < r.from) return false;
  if (r.until && iso > r.until) return false;
  const [y, m, d] = iso.split('-').map(Number);
  const dow = new Date(y, m - 1, d).getDay();
  if (r.repeat === 'daily') return true;
  if (r.repeat === 'weekly') return Array.isArray(r.dows) && r.dows.includes(dow);
  if (r.repeat === 'monthly') {
    if (r.monthMode === 'nth') {
      if (dow !== Number(r.nthDow)) return false;
      const dim = new Date(y, m, 0).getDate();
      return r.nth === 'last' ? d + 7 > dim : Math.ceil(d / 7) === Number(r.nth);
    }
    return d === Number(r.dom);
  }
  return false;
}

function blocksFor(data, iso) {
  const av = ((data.cal || {}).availability) || {};
  const ov = av.dateOverrides || {};
  let blocks;
  if (Object.prototype.hasOwnProperty.call(ov, iso)) { const o = ov[iso] || {}; blocks = o.off ? [] : (Array.isArray(o.blocks) ? o.blocks : []); }
  else { const [y, m, d] = iso.split('-').map(Number); const dow = new Date(y, m - 1, d).getDay(); blocks = (av.days || []).includes(dow) ? ((av.weeklyBlocks || {})[dow] || []) : []; }
  const rules = (av.rules || []).filter(r => ruleMatches(r, iso)).map(r => r.mode === 'exact' ? { at: r.at, lessons: r.lessons, ea: r.ea } : { start: r.start, end: r.end, lessons: r.lessons, ea: r.ea });
  return blocks.concat(rules);
}

// Tags that appear in any live hold: the only tags a family phone is told about.
export function holdGroups(data, now = Date.now()) {
  const av = ((data.cal || {}).availability) || {}, out = new Set();
  const add = (b) => { if (live(b, now)) b.ea.groups.forEach(g => out.add(String(g).toLowerCase())); };
  Object.values(av.dateOverrides || {}).forEach(o => ((o && o.blocks) || []).forEach(add));
  (av.rules || []).forEach(add);
  return out;
}

// true when this athlete may NOT book the time yet because every block offering it is held for groups they are not in
export function slotHeldFrom(data, lessonId, iso, t24, ath, now = Date.now()) {
  const t = mins(t24); if (t < 0 || !iso) return false;
  const cover = blocksFor(data, iso).filter(b => {
    const ls = Array.isArray(b.lessons) ? b.lessons : [];
    if (ls.length && !ls.includes(lessonId)) return false;
    return b.at ? mins(b.at) === t : (mins(b.start) <= t && t < mins(b.end));
  });
  if (!cover.length || !cover.every(b => live(b, now))) return false;
  const groups = new Set(); cover.forEach(b => b.ea.groups.forEach(g => groups.add(String(g).toLowerCase())));
  return !(ath && Array.isArray(ath.tags) && ath.tags.some(x => groups.has(String(x).toLowerCase())));
}
