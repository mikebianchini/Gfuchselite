// "Say it" scheduling (Schedule page): turns Coach Gina's sentence into a list of schedule changes with Claude.
// The app only ever sends the sentence, today's date and the lesson names; nothing about families or athletes.
// The app checks every field of the answer and shows a preview before anything changes. Unset ANTHROPIC_API_KEY = off.
const MODEL = 'claude-haiku-5-5';

function nyToday() {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'long' }).formatToParts(new Date());
  const g = (t) => (parts.find(p => p.type === t) || {}).value || '';
  return { iso: `${g('year')}-${g('month')}-${g('day')}`, weekday: g('weekday') };
}

export async function aiSchedule(env, body) {
  if (!env.ANTHROPIC_API_KEY) return { status: 200, out: { ok: false, error: 'ai_off' } };
  const text = String((body && body.text) || '').slice(0, 600).trim();
  if (!text) return { status: 400, out: { ok: false, error: 'empty' } };
  const lessons = (Array.isArray(body.lessons) ? body.lessons : []).slice(0, 30).map(l => ({ id: String(l.id || '').slice(0, 60), title: String(l.title || '').slice(0, 80), type: String(l.type || '').slice(0, 40), minutes: Number(l.minutes) || 0 }));
  const dd = body && body.defaults || {};
  const ok = (v) => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
  const defaults = { start: ok(dd.start) ? dd.start : '18:00', end: ok(dd.end) ? dd.end : '21:00' };
  const t = nyToday();
  const system = `You turn a softball coach's plain-English scheduling request into JSON. Reply with JSON only, no prose.
Today is ${t.weekday} ${t.iso} (America/New_York). Weeks run Sunday to Saturday. "Next week" is the Sunday-to-Saturday week after the current one.
Lessons (use only these ids): ${JSON.stringify(lessons)}
Default open hours: ${JSON.stringify(defaults)}
Output: {"changes":[{"op":"open"|"slot"|"close"|"remove","dates":["YYYY-MM-DD"],"repeat":null|{"dows":[0-6 Sunday=0],"from":"YYYY-MM-DD","until":null|"YYYY-MM-DD"},"start":"HH:MM","end":"HH:MM","at":"HH:MM","lessonIds":["id"]}],"unclear":["short reason"]}
Rules:
- open = a window of hours families can book (start+end, 24h). slot = one exact start time (at). close = no lessons at all that day. remove = take away one lesson type's slots that day (lessonIds required).
- lessonIds empty means INDIVIDUAL (1-on-1) lessons only. Group, camp and clinic lessons are bookable only when the coach names them, so put their ids in lessonIds only when she mentions that lesson (or says all lessons). Match lesson names loosely ("group" = the group lesson, "private" or "one on one" = the 1-on-1 lessons). If two lessons fit equally, include both.
- A one-off request lists every date in "dates" (resolve weekdays and "next week" to real dates, never past dates). "Every Monday" style requests use repeat with dates empty; from = the first matching day on or after today.
- If they say they are open or available but give no hours, use "defaults" for start and end (the app tells the coach). "All next week" or "the whole week" means all seven days of that week unless days are named. "Monday-Friday" means Monday through Friday.
- Times with no am/pm are PM ("6-9" = 6pm to 9pm, "8-9" = 8pm to 9pm). Use AM only if she says am or morning. Do not invent times or days. If days or times are missing, add a short note in "unclear" and leave that change out.
- For close and remove omit times. Never output anything but the JSON object.`;
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: env.AI_MODEL || MODEL, max_tokens: 1500, temperature: 0, system, messages: [{ role: 'user', content: text }] })
  });
  if (!res.ok) return { status: 200, out: { ok: false, error: 'ai_failed', code: res.status } };
  const j = await res.json().catch(() => null);
  const raw = j && Array.isArray(j.content) ? j.content.map(c => c.text || '').join('') : '';
  const a = raw.indexOf('{'), b = raw.lastIndexOf('}');
  if (a < 0 || b < a) return { status: 200, out: { ok: false, error: 'ai_bad' } };
  try { return { status: 200, out: { ok: true, plan: JSON.parse(raw.slice(a, b + 1)) } }; } catch (_) { return { status: 200, out: { ok: false, error: 'ai_bad' } }; }
}

// "Ask AI" search on the coach Athletes list: sentence in, a small list of filters out. The app does the filtering on the phone.
// Only the sentence, today's date, class-year map, group names and position codes are sent; no athlete or family data.
export async function aiRoster(env, body) {
  if (!env.ANTHROPIC_API_KEY) return { status: 200, out: { ok: false, error: 'ai_off' } };
  const text = String((body && body.text) || '').slice(0, 300).trim();
  if (!text) return { status: 400, out: { ok: false, error: 'empty' } };
  const t = nyToday();
  const cl = (body && body.classLevels) || {};
  const levels = {};
  ['senior', 'junior', 'sophomore', 'freshman'].forEach(k => { const y = Number(cl[k]); if (y >= 2020 && y <= 2040) levels[k] = y; });
  const tags = (Array.isArray(body.tags) ? body.tags : []).slice(0, 60).map(x => String(x).slice(0, 40));
  const system = `You turn a softball coach's plain-English search of her athlete list into JSON filters. Reply with JSON only, no prose.
Today is ${t.weekday} ${t.iso} (America/New_York). Class years by grad year: ${JSON.stringify(levels)}. "Seniors" = that senior grad year. "2029 grads" = 2029.
Group (tag) names that exist: ${JSON.stringify(tags)}
Output: {"filters":{...},"unclear":["short reason"]}. Use only these optional keys in "filters", and omit keys that are not asked for:
- gradYears: [integers]
- portal: "yes" (has app/portal access) | "no" (no portal access)
- owes: true (owes money / has a balance) | false (all paid up); owesOver: number of dollars
- seenWithinDays: integer (came in within the last N days); notSeenDays: integer (has not come in for more than N days; includes never seen)
- notBookedDays: integer (no lesson in the last N days AND nothing upcoming booked; use for "haven't booked in 30 days")
- hasUpcoming: true (has a lesson booked ahead) | false (nothing booked)
- minLessons: integer (completed lessons at least N); maxLessons: integer
- tags: [group names from the list above, exact spelling]
- positions: any of "P","C","1B","2B","3B","SS","OF","IF","UT"
- bats: "L"|"R"|"S"; throws: "L"|"R"
- contains: [{"field":"college"|"school"|"team"|"name","value":"text"}]
- schoolLevel: "elementary"|"middle"|"high"|"college" (what school they currently attend)
- recruiting: "any" (has any college recruiting status)|"none"|"exploring"|"talking" (talking with coaches)|"committed" (verbally committed)|"signed"
- noPhone: true; noEmail: true; hasDraft: true (has unfinished draft notes)
Rules: months are 30 days, weeks 7. Do not invent fields. If part of the request cannot be expressed with these keys (for example message history or payment method), leave it out and add a short note to "unclear". Never output anything but the JSON object.`;
  const call = (extra) => fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify(Object.assign({ model: env.AI_MODEL || MODEL, max_tokens: 800, system, messages: [{ role: 'user', content: text }] }, extra))
  });
  let res = await call({ temperature: 0 });
  if (res.status === 400) res = await call({}); // some models reject the temperature setting
  if (!res.ok) {
    let detail = ''; try { const e = await res.json(); detail = String((e && e.error && e.error.message) || '').slice(0, 120); } catch (_) {}
    return { status: 200, out: { ok: false, error: 'ai_failed', code: res.status, detail } };
  }
  const j = await res.json().catch(() => null);
  const raw = j && Array.isArray(j.content) ? j.content.map(c => c.text || '').join('') : '';
  const a = raw.indexOf('{'), b = raw.lastIndexOf('}');
  if (a < 0 || b < a) return { status: 200, out: { ok: false, error: 'ai_bad' } };
  try { return { status: 200, out: { ok: true, plan: JSON.parse(raw.slice(a, b + 1)) } }; } catch (_) { return { status: 200, out: { ok: false, error: 'ai_bad' } }; }
}
