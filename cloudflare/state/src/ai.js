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
