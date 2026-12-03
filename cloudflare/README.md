# GF Elite media Worker (Cloudflare R2)

Public reads, origin-restricted uploads, 95 MB per-file cap.

## Deploy (run on your computer, from this folder)
```
npm install
export CLOUDFLARE_API_TOKEN=<token>
npx wrangler r2 bucket create gf-elite-media
npx wrangler secret put ADMIN_KEY      # type any long random string; used only by migrate.mjs
npx wrangler deploy
```
Wrangler prints the Worker URL (https://gf-elite-media.<account>.workers.dev).

## Migrate existing media
```
WORKER_URL=<worker url> ADMIN_KEY=<same string> node scripts/migrate.mjs            # copy only
WORKER_URL=<worker url> ADMIN_KEY=<same string> node scripts/migrate.mjs --rewrite  # copy + update URLs in app data
```
Nothing is deleted from Supabase. Delete old files there only after checking the app.

## Shared session-note links (v3.34)
Published notes can get a private link (`note.html#<token>`). The app uploads a
snapshot of the note (no private coach note, no contact info) to `share/<token>.json`.
Share files are never included in `/list`. After pulling this update, redeploy once:
```
cd cloudflare
npm install
export CLOUDFLARE_API_TOKEN=<token>
npx wrangler deploy
```

## Short recap links (v3.38)
Private links become `https://recap.<account>.workers.dev/<code>` once the small
`recap` worker is deployed. Until then the app keeps using `note.html#<token>`.
Old links keep working either way. Deploy both workers once:
```
cd ~/Gfuchselite/cloudflare && git pull && npx wrangler deploy && cd recap && npx wrangler deploy
```
The `recap` worker also serves https://recap.gfuchselite.com (custom domain in `recap/wrangler.toml`,
created by `npx wrangler deploy`). RECAP_LINK_BASE in index.html points at it; workers.dev links still work.
