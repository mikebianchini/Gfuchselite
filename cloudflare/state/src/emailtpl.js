// ---- Editable email wording (Settings › Email addresses › Email wording) ----
// Every email below has a subject (also the big headline), a message and a button label that Gina can edit.
// Edits live in state.cal.emailSettings.templates[kind] = { subject, body, button } ('' / missing = default).
// {fill-ins} are replaced when the email goes out; list fill-ins ({details}, {sessions}) become bullet lines in a highlighted box.
// Not editable on purpose: sign-in / security emails (staff sign-in, Portal link, "your email was changed").
// The app reads this list from GET /notify/templates so the defaults live in exactly one place.
export const KINDS = [
  { id: 'confirmation', who: 'family', label: 'Booking confirmation', when: 'Right after a family books.',
    subject: 'Booking confirmed for {athlete}', body: "You're booked with Coach Gina:\n{details}\nNeed to change it? Use the Portal or reply to this email.", button: 'Open the Portal',
    fields: [['athlete', 'first name', 'Ava'], ['details', 'one line per session', ['Ava: Private Hitting Lesson, Mon, Dec 15 at 4:30 PM'], true]] },
  { id: 'intake_confirm', who: 'family', label: 'Website request received', when: 'Right after someone sends the training request form on the website.',
    subject: 'We got your request', body: "Thank you for reaching out to Gina Fuchs Elite Fastpitch. Coach Gina has your information.\n# What happens next\n• Coach Gina reviews your request.\n• She will get in touch to talk about your athlete and training options.\n• If it is a fit, you will get an email welcoming you to the Portal, where you can book sessions.\nSending the form does not book a session or hold a spot.\nQuestions? Just reply to this email.", button: 'Visit our website',
    fields: [] },
  { id: 'portal_access', who: 'family', label: 'Portal access welcome', when: 'Once, the first time Gina gives an athlete Portal access.',
    subject: 'Welcome to the Gina Fuchs Elite Portal!', body: "Hi! We're so glad {athlete} is training with Coach Gina, and we're excited to welcome your family to the Gina Fuchs Elite Portal.\nIt's your home base for everything {athlete} does with Gina. You can see the schedule, recaps and homework, book lessons from the Book tab, and pay for lessons from the Billing tab with card, Apple Pay or Google Pay.\nTo get started, tap the button below and enter the email address this message came to. We'll send you a private sign-in link.\nQuestions? Just reply to this email. See you soon!", button: 'Sign in to the Portal',
    fields: [['athlete', 'first name', 'Ava']] },
  { id: 'card_due_one', who: 'family', label: 'Card payment due (one lesson)', when: '48 hours before a lesson paid by card.',
    subject: "Payment due: {athlete}'s {lesson}", body: "Hi! {athlete}'s {lesson} is coming up on {when}, and your card payment of {total}{feeNote} is now due.\nYou can pay online in under a minute: card, Apple Pay and Google Pay all work.\nQuestions? Just reply to this email. See you soon!", button: 'Pay {total} now',
    fields: [['athlete', 'first name', 'Ava'], ['lesson', 'lesson name', 'Private Hitting Lesson'], ['when', 'day and time', 'Mon, Dec 15 at 4:30 PM'], ['total', 'amount due', '$72.59'], ['feeNote', 'card fee note, blank if none', ' ($70 + $2.59 card processing fee)']] },
  { id: 'card_due_many', who: 'family', label: 'Card payment due (several lessons)', when: '48 hours before the first of several lessons paid by card.',
    subject: 'Payment due for {count} upcoming lessons', body: 'Hi! Card payment is now due for {lessonsOf}:\n{details}\n{feeLine}\nTotal: {total}\nYou can pay it all online in one go: card, Apple Pay and Google Pay all work.\nQuestions? Just reply to this email. See you soon!', button: 'Pay {total} now',
    fields: [['count', 'number of lessons', '2'], ['lessonsOf', "\"these upcoming lessons\" or \"Ava's upcoming lessons\"", "Ava's upcoming lessons"], ['details', 'one line per lesson with price', ['Ava: Private Hitting Lesson, Mon, Dec 15 at 4:30 PM - $70', 'Ava: Private Hitting Lesson, Wed, Dec 17 at 4:30 PM - $70'], true], ['feeLine', 'card fee line, blank if none', 'Card processing fee (3.7%): $5.18'], ['total', 'amount due', '$145.18']] },
  { id: 'receipt', who: 'family', label: 'Receipt', when: 'When a payment is marked paid, or Gina taps Email on a receipt.',
    subject: 'Receipt #{receiptNo}: {total} paid', body: '{details}', button: 'Open the Portal',
    fields: [['receiptNo', 'receipt number', '1042'], ['total', 'amount paid', '$70'], ['details', 'the receipt (date, lines, total)', 'Gina Fuchs Elite — Payment Receipt\nReceipt #1042\nPaid Dec 15, 4:50 PM · Cash\n\n• Dec 15 — Private Hitting Lesson: $70\n\nTotal paid: $70\nBalance due: $0.00']] },
  { id: 'invoice', who: 'family', label: 'Invoice', when: 'When Gina taps Send on an invoice (a charge that is not tied to a lesson).',
    subject: 'Invoice from Coach Gina: {amount}', body: "Hi! Coach Gina sent an invoice for {athlete}:\n{details}\n{note}\nYou can pay it in the Portal from the Billing tab with card, Apple Pay or Google Pay (card adds a small processing fee), or pay cash at your next lesson.\nQuestions? Just reply to this email.", button: 'Pay in the Portal',
    fields: [['athlete', 'first name', 'Ava'], ['details', 'what it is for, with the amount', ['Extra cage time: $40'], true], ['amount', 'amount due (cash price)', '$40'], ['invoiceNo', 'invoice number', 'INV-20261217-4F2A'], ['note', 'note from Gina, blank if none', 'Note from Coach Gina: Thanks for the extra work!']] },
  { id: 'payment_reminder', who: 'family', label: 'Payment reminder', when: 'When Gina taps Email on a payment reminder. The message is what she typed in the reminder sheet.',
    subject: 'Payment reminder for {athlete}', body: '{message}', button: 'Open the Portal',
    fields: [['athlete', 'first name', 'Ava'], ['message', "Gina's reminder message (editable in the reminder sheet)", "Hi! Ava has 1 session unpaid:\n• Private Hitting Lesson on Mon, Dec 15 - $70 cash / $72.59 card\nTotal due: $70 cash or $72.59 by card.\nPay by card online: https://data.gfuchselite.com/pay/abc123"]] },
  { id: 'recap', who: 'family', label: 'New recap', when: 'When Gina posts a session recap.',
    subject: 'New session recap', body: "Coach Gina posted {athlete}'s recap.", button: 'See the recap',
    fields: [['athlete', 'first name', 'Ava']] },
  { id: 'moved', who: 'family', label: 'Session moved', when: 'When Gina moves a session.',
    subject: 'Session moved', body: "{athlete}'s session moved from {oldDay} at {oldTime} to {newDay} at {newTime}.", button: 'Open the Portal',
    fields: [['athlete', 'first name', 'Ava'], ['oldDay', 'old day', 'Mon, Dec 15'], ['oldTime', 'old time', '4:30 PM'], ['newDay', 'new day', 'Tue, Dec 16'], ['newTime', 'new time', '5:00 PM']] },
  { id: 'canceled', who: 'family', label: 'Session canceled', when: 'When Gina cancels a session.',
    subject: 'Session canceled', body: 'Coach Gina canceled {session}.', button: 'Open the Portal',
    fields: [['session', 'the session', 'Private Hitting Lesson · Mon, Dec 15 at 4:30 PM']] },
  { id: 'waitlist_open', who: 'family', label: 'Waitlist spot opened', when: 'When a full time opens up for someone on the waitlist.',
    subject: 'A spot opened up', body: '{lesson} · {when} has an opening. Book it before someone else does.', button: 'Open the Portal',
    fields: [['lesson', 'lesson name', 'Private Hitting Lesson'], ['when', 'day and time', 'Mon, Dec 15 at 4:30 PM']] },
  { id: 'waitlist_booked', who: 'family', label: 'Booked from waitlist', when: 'When Gina books someone from the waitlist.',
    subject: "You're booked", body: 'Coach Gina booked {lesson} · {day} at {time} from the waitlist.', button: 'Open the Portal',
    fields: [['lesson', 'lesson name', 'Private Hitting Lesson'], ['day', 'day', 'Mon, Dec 15'], ['time', 'time', '4:30 PM']] },
  { id: 'booking', who: 'coach', label: 'New booking alert', when: 'When a family books.',
    subject: 'New booking: {names}', body: '{details}', button: 'Open the Portal',
    fields: [['names', 'athlete names', 'Ava S.'], ['details', 'one line per session', ['Private Hitting Lesson, Mon, Dec 15 at 4:30 PM'], true]] },
  { id: 'athlete_cancel', who: 'coach', label: 'Family canceled alert', when: 'When a family cancels a session.',
    subject: '{names} canceled a session', body: '{session}', button: 'Open the Portal',
    fields: [['names', 'athlete names', 'Ava S.'], ['session', 'the session', 'Private Hitting Lesson · Mon, Dec 15 at 4:30 PM']] },
  { id: 'athlete_reschedule', who: 'coach', label: 'Family rescheduled alert', when: 'When a family moves a session.',
    subject: '{names} rescheduled a session', body: '{lesson}: {oldDay} at {oldTime} → {newDay} at {newTime}', button: 'Open the Portal',
    fields: [['names', 'athlete names', 'Ava S.'], ['lesson', 'lesson name', 'Private Hitting Lesson'], ['oldDay', 'old day', 'Mon, Dec 15'], ['oldTime', 'old time', '4:30 PM'], ['newDay', 'new day', 'Tue, Dec 16'], ['newTime', 'new time', '5:00 PM']] },
  { id: 'homework_video', who: 'coach', label: 'Homework video alert', when: 'When an athlete sends a homework video.',
    subject: '{athlete} sent a homework video', body: '{detail}. Open Notes to watch it.', button: 'Open the Portal',
    fields: [['athlete', 'athlete name', 'Ava S.'], ['detail', 'lesson and date', 'Private Hitting Lesson · Dec 15']] },
  { id: 'intake_alert', who: 'coach', label: 'New athlete request alert', when: 'When someone fills in the new-athlete form.',
    subject: 'New athlete request', body: '{athlete} (Grad year {gradYear}) filled in their information. Open Athletes to review and approve.', button: 'Open the Portal',
    fields: [['athlete', 'name and last initial', 'Ava S.'], ['gradYear', 'grad year', '2030']] }
];
const BY_ID = new Map(KINDS.map(k => [k.id, k]));
export const kindById = (id) => BY_ID.get(id) || null;

// Text styling (Settings › Email wording): **bold**, *italic*, [link text](https://address), ==highlight==,
// {red}colored{/} (red, green, blue, gray) and line prefixes: "# " big, "-# " small, "> " centered (centered can come first: "> # ").
// Everything else is plain text.
export const LINE_RE = /^(>\s+)?(#\s+|-#\s+)?/;
export const stripMarkup = (s) => String(s ?? '').replace(/\[([^\]]+)\]\((?:https?:\/\/|mailto:)[^\s)]+\)/g, '$1').replace(/\*\*(.+?)\*\*/g, '$1').replace(/\*(.+?)\*/g, '$1').replace(/==(.+?)==/g, '$1').replace(/\{(?:red|green|blue|gray)\}/g, '').replace(/\{\/\}/g, '').split('\n').map(l => l.replace(LINE_RE, '')).join('\n');
const clip = (v, n) => String(v ?? '').slice(0, n);
const asList = (v) => (Array.isArray(v) ? v : String(v ?? '').split('\n')).map(x => String(x).trim()).filter(Boolean);
const LIMIT = { subject: 150, body: 1500, button: 40 };

// What the app shows in the editor: the kinds, their defaults, fill-ins with samples.
export const publicKinds = () => KINDS.map(k => ({ id: k.id, who: k.who, label: k.label, when: k.when, subject: k.subject, body: k.body, button: k.button,
  fields: k.fields.map(([key, desc, sample, list]) => ({ key, desc, sample: list ? asList(sample).map(l => '• ' + l).join('\n') : String(sample), list: !!list })) }));

// Gina's saved wording for one kind (each part falls back to the default when blank).
export function templateFor(data, id) {
  const k = kindById(id); if (!k) return null;
  const o = (((data && data.cal && data.cal.emailSettings) || {}).templates || {})[id] || {};
  const pick = (f) => clip(String(o[f] || '').trim() || k[f], LIMIT[f]);
  return { subject: pick('subject'), body: pick('body'), button: pick('button'), custom: ['subject', 'body', 'button'].some(f => String(o[f] || '').trim() && String(o[f]).trim() !== k[f]) };
}
// {name} -> value for the kind's own fill-ins only; anything else is left as typed.
export function fillKind(id, tpl, vals) {
  const k = kindById(id), names = new Set((k ? k.fields : []).map(f => f[0]));
  return String(tpl || '').replace(/\{(\w+)\}/g, (m, n) => names.has(n) && vals && vals[n] != null ? String(vals[n]).replace(/\*/g, '').replace(/==/g, '=').replace(/\{(red|green|blue|gray|\/)\}/g, '').replace(/\]\(/g, '] (') : (names.has(n) ? '' : m));
}
// vals: plain values; list fields may be arrays or newline text and come out as "• " lines.
export function renderKind(data, id, vals, button) {
  const k = kindById(id); if (!k) return null;
  const v = {}; for (const [key, , , list] of k.fields) v[key] = list ? asList(vals && vals[key]).map(l => '• ' + l).join('\n') : (vals && vals[key] != null ? String(vals[key]) : '');
  const t = templateFor(data, id);
  const clean = (s) => s.split('\n').map(l => l.replace(/\s+$/, '')).filter(l => l.trim() && l.trim() !== '•').join('\n');
  return { title: clip(stripMarkup(fillKind(id, t.subject, v)).trim(), 200), body: clean(fillKind(id, t.body, v)), button: clip(stripMarkup(fillKind(id, button || t.button, v)).trim(), 60), custom: t.custom };
}
export function sampleVals(id) {
  const k = kindById(id); const v = {}; for (const [key, , sample] of (k ? k.fields : [])) v[key] = sample; return v;
}
