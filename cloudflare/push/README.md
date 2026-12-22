# GF Elite push Worker

Sends web-push alerts (families and Gina). The push is an empty wake-up; the phone's service worker (`sw.js`) then fetches the text from `GET /msg`.

## One-time setup (run on your computer, from this folder)
```
npm install
export CLOUDFLARE_API_TOKEN=<token>
npx wrangler kv namespace create SUBS          # copy the printed id into wrangler.toml
node scripts/gen-vapid.mjs                     # prints ONE line (private key). Don't commit it.
npx wrangler secret put VAPID_JWK              # paste that line
npx wrangler deploy
```
If wrangler asks which account, use the **GF Elite** one (set `CLOUDFLARE_ACCOUNT_ID=3fa75c40b9e6c110c4d8591aa2cf7ebe`).
The URL should be `https://gf-elite-push.gfelite.workers.dev`. If wrangler prints a different one, change `PUSH_WORKER_URL` in `index.html` and `PUSH_URL` in `sw.js`.

## Check it
`curl https://gf-elite-push.gfelite.workers.dev/key` should return `{"key":"..."}`.
Then open the app, Settings → Notifications → "Turn on push for this phone".

## iPhone
Push only works after the app is added to the Home Screen and opened from there (iOS 16.4+).

## Notes
- Subscriptions and pending messages are in KV (messages expire after 1 day, deleted when read).
- Anyone who knows the Worker URL could ask it to send a notification to an athlete id they know, so keep ids private. The Worker caps message length and recipients per call.

## iPhone app alerts (APNs)
1. developer.apple.com > Certificates, Identifiers & Profiles > Keys > +. Name it, tick **Apple Push Notifications service (APNs)** (environment: Sandbox & Production), Register, download the `.p8` (one download only). Note the Key ID.
2. In this folder:
   `npx wrangler secret put APNS_KEY_ID` (paste the Key ID)
   `npx wrangler secret put APNS_KEY_P8 < ~/Downloads/AuthKey_<KeyID>.p8`
Never commit the key or paste it into a chat.
