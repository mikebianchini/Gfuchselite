// Renders every email with sample data to HTML + text files so the design can be checked in a browser.
//   node cloudflare/state/scripts/preview-emails.mjs <outDir>
import { writeFileSync, mkdirSync } from 'node:fs';
import { layout, para, plainText, COACH_FOOTER, fillContact } from '../src/email.js';
import { KINDS, renderKind, sampleVals } from '../src/emailtpl.js';
import { LOGO_B64 } from '../src/logo.js';
const out = process.argv[2] || './email-previews'; mkdirSync(out, { recursive: true });
const withLogo = (h) => h.replace('cid:gfe-logo', 'data:image/png;base64,' + LOGO_B64);
const APP = 'https://app.gfuchselite.com/';
const page = (name, title, body, cta, opts) => { const f = fillContact({}, layout(title, para(body), cta, opts), plainText(title, body, cta, opts)); writeFileSync(`${out}/${name}.html`, withLogo(f.html)); writeFileSync(`${out}/${name}.txt`, f.text); };
for (const k of KINDS) {
  const r = renderKind({}, k.id, sampleVals(k.id));
  page(k.id, r.title, r.body, { label: r.button, url: APP }, k.who === 'coach' ? { footer: COACH_FOOTER, preheader: r.body.split('\n')[0] } : { preheader: r.body.split('\n')[0] });
}
page('reminder', 'Reminder: Ava has a session tomorrow', "See you tomorrow, Sunday, December 14!\n• Ava: Private Hitting Lesson at 4:30 PM (GFE Training Center)\nNeed to cancel or move it? Use the Athlete Hub or reply to this email.", { label: 'Open the Athlete Hub', url: APP });
page('staff-signin', 'Sign in to Gina Fuchs Elite', 'Tap the button to sign in to the Portal. The link works once and expires in 15 minutes.\nIf you did not ask for this, you can ignore this email.', { label: 'Sign in', url: APP }, { footer: 'This is a security email. If you did not request it, you can ignore it.' });
page('hub-link', "Ava's Athlete Hub link", 'Tap the button to open the Athlete Hub. Your phone will remember it, so you only need to do this once per device.', { label: 'Open the Athlete Hub', url: APP });
page('email-changed', "The email on Ava's account was changed", "The parent email on Ava's Gina Fuchs Elite account was changed from old@example.com to new@example.com.\nIf you made this change, you don't need to do anything. If you didn't, reply to this email and Coach Gina will fix it.", null, { footer: 'This is a security email. If you did not expect it, you can ignore it or reply to let us know.' });
console.log('wrote', out);
