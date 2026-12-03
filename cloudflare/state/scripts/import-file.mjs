// Load a saved full-data file (from Settings -> "Download full data copy", or from the browser console
// snippet in the README) into the Cloudflare state Worker as the app's main document.
//
//   STATE_URL=https://data.gfuchselite.com ADMIN_KEY=<the Worker's ADMIN_KEY> node scripts/import-file.mjs gfe-full-data-2026-12-04.json
//
// It prints counts first and refuses to overwrite a bigger cloud copy unless you add --force.
import { readFileSync } from 'node:fs';
const [file, ...flags] = process.argv.slice(2);
const { STATE_URL, ADMIN_KEY } = process.env;
if (!file || !STATE_URL || !ADMIN_KEY) { console.error('Usage: STATE_URL=... ADMIN_KEY=... node scripts/import-file.mjs <file.json> [--force]'); process.exit(1); }
const text = readFileSync(file, 'utf8');
const doc = JSON.parse(text);
if (!Array.isArray(doc.athletes)) { console.error('This file has no athletes list, so it is not a full data copy.'); process.exit(2); }
const count = (d) => `athletes ${(d.athletes || []).length}, sessions ${(d.sessions || []).length}, recaps ${(d.sessionRecaps || []).length}, payments ${(d.payments || []).length}`;
console.log('file:', count(doc), `(${(text.length / 1024).toFixed(0)} KB)`);
const cur = await fetch(`${STATE_URL}/row/main_v2`, { headers: { 'x-admin-key': ADMIN_KEY } });
if (cur.ok) {
  const c = await cur.json();
  console.log('cloud now:', count(c));
  if ((c.athletes || []).length > doc.athletes.length && !flags.includes('--force')) { console.error('Cloud already has more athletes than this file. Not overwriting (use --force to override).'); process.exit(3); }
}
const put = await fetch(`${STATE_URL}/row/main_v2`, { method: 'PUT', headers: { 'x-admin-key': ADMIN_KEY, 'Content-Type': 'application/json' }, body: text });
console.log(put.ok ? 'Imported.' : `Failed: ${put.status} ${await put.text()}`);
