// Copy the app's synced data out of Supabase and into the Cloudflare state Worker.
// Read-only on Supabase (nothing is deleted there). Run on your computer once Supabase lets you read again.
//
//   SUPABASE_URL=https://tetrgebzdhwvgxpdzwkf.supabase.co SUPABASE_KEY=<anon key from the app> \
//   STATE_URL=https://data.gfuchselite.com ADMIN_KEY=<the Worker's ADMIN_KEY> \
//   node scripts/import-from-supabase.mjs
//
// Also writes a local copy of each row to ./export-<id>.json so you have your own backup file.
import { writeFileSync } from 'node:fs';
const { SUPABASE_URL, SUPABASE_KEY, STATE_URL, ADMIN_KEY } = process.env;
if (!SUPABASE_URL || !SUPABASE_KEY || !STATE_URL || !ADMIN_KEY) { console.error('Set SUPABASE_URL, SUPABASE_KEY, STATE_URL, ADMIN_KEY'); process.exit(1); }
for (const id of ['main_v2', 'backup_athletes', 'main']) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/gfuchs_state?select=data&id=eq.${id}`, { headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}` } });
  if (!r.ok) { console.error(`${id}: Supabase said ${r.status} ${await r.text()}`); process.exit(2); }
  const rows = await r.json();
  if (!rows.length || !rows[0].data) { console.log(`${id}: no row, skipped`); continue; }
  const text = JSON.stringify(rows[0].data);
  writeFileSync(`export-${id}.json`, text);
  const put = await fetch(`${STATE_URL}/row/${id}`, { method: 'PUT', headers: { 'x-admin-key': ADMIN_KEY, 'Content-Type': 'application/json' }, body: text });
  const d = rows[0].data;
  console.log(`${id}: ${(text.length / 1024).toFixed(0)} KB, athletes ${(d.athletes || []).length}, sessions ${(d.sessions || []).length} -> worker ${put.status}`);
  if (!put.ok) process.exit(3);
}
console.log('Done. Compare the counts above with what you expect before switching the app over.');
