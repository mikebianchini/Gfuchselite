// Copies every file from the Supabase "gfuchs-media" bucket into the R2 Worker,
// and (with --rewrite) updates stored media URLs in the app state.
// Never deletes anything from Supabase. Requires Node 18+.
//   WORKER_URL=https://gf-elite-media.<you>.workers.dev ADMIN_KEY=... node scripts/migrate.mjs [--rewrite]
const SB = 'https://tetrgebzdhwvgxpdzwkf.supabase.co';
const KEY = 'sb_publishable_Ef_hInI-arV_WVDUCyUwGw_tG5CUYmq';
const BUCKET = 'gfuchs-media';
const W = (process.env.WORKER_URL || '').replace(/\/$/, '');
const ADMIN = process.env.ADMIN_KEY || '';
const rewrite = process.argv.includes('--rewrite');
if (!W || !ADMIN) { console.error('Set WORKER_URL and ADMIN_KEY'); process.exit(1); }

const sbHeaders = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };

async function listAll(prefix = '') {
  const files = [];
  for (let offset = 0; ; offset += 100) {
    const r = await fetch(`${SB}/storage/v1/object/list/${BUCKET}`, {
      method: 'POST', headers: sbHeaders,
      body: JSON.stringify({ prefix, limit: 100, offset, sortBy: { column: 'name', order: 'asc' } })
    });
    if (!r.ok) throw new Error(`list ${prefix}: ${r.status}`);
    const rows = await r.json();
    for (const row of rows) {
      const p = prefix ? `${prefix}/${row.name}` : row.name;
      if (row.id === null) files.push(...await listAll(p)); else files.push({ path: p, size: row.metadata?.size || 0 });
    }
    if (rows.length < 100) break;
  }
  return files;
}

const files = await listAll();
console.log(`Found ${files.length} files, ${(files.reduce((a, f) => a + f.size, 0) / 1048576).toFixed(1)} MB`);
let ok = 0, fail = 0;
for (const f of files) {
  try {
    const src = await fetch(`${SB}/storage/v1/object/public/${BUCKET}/${f.path.split('/').map(encodeURIComponent).join('/')}`);
    if (!src.ok) throw new Error(`download ${src.status}`);
    const buf = Buffer.from(await src.arrayBuffer());
    const type = src.headers.get('content-type') || 'application/octet-stream';
    const put = await fetch(`${W}/${f.path.split('/').map(encodeURIComponent).join('/')}`, {
      method: 'PUT', headers: { 'Content-Type': type, 'x-admin-key': ADMIN }, body: buf
    });
    if (!put.ok) throw new Error(`upload ${put.status} ${await put.text()}`);
    ok++; console.log('✓', f.path);
  } catch (e) { fail++; console.log('✗', f.path, e.message); }
}
console.log(`Copied ${ok}, failed ${fail}`);

if (rewrite && fail === 0) {
  const oldBase = `${SB}/storage/v1/object/public/${BUCKET}/`;
  for (const id of ['main_v2']) {
    const r = await fetch(`${SB}/rest/v1/gfuchs_state?id=eq.${id}&select=data`, { headers: sbHeaders });
    const rows = await r.json();
    if (!rows[0]) continue;
    const text = JSON.stringify(rows[0].data);
    const count = text.split(oldBase).length - 1;
    // Save a backup copy first
    await fetch(`${SB}/rest/v1/gfuchs_state`, { method: 'POST', headers: { ...sbHeaders, Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify({ id: `${id}_pre_r2_backup`, data: rows[0].data }) });
    const next = JSON.parse(text.split(oldBase).join(`${W}/`));
    const u = await fetch(`${SB}/rest/v1/gfuchs_state?id=eq.${id}`, { method: 'PATCH', headers: sbHeaders, body: JSON.stringify({ data: next }) });
    console.log(`Rewrote ${count} URLs in ${id}: ${u.status}`);
  }
} else if (rewrite) console.log('Skipped rewrite because some files failed.');
