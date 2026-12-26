# GF Elite state Worker (replaces Supabase `gfuchs_state`)

The app's synced data (one JSON document per id: `main_v2`, `backup_athletes`) lives in a private R2
bucket behind this Worker, with rolling snapshots (one per 30 min, newest 96 kept) so a bad write can be rolled back.
Live updates are a 12-second poll while the app is visible. Videos/photos and the calendar feed stay on the media Worker.

## One-time setup (your computer, from this folder)
```
npm install
export CLOUDFLARE_ACCOUNT_ID=3fa75c40b9e6c110c4d8591aa2cf7ebe
npx wrangler r2 bucket create gf-elite-state
npx wrangler secret put ADMIN_KEY          # any long random string (used by the import script and snapshot reads)
npx wrangler deploy                        # also creates data.gfuchselite.com (DNS is on Cloudflare)
curl https://data.gfuchselite.com/health   # {"ok":true,"v":1}
```
Also redeploy the media Worker once if you have not since the app domain change (`cd .. && npx wrangler deploy`).

## Move the data over (needs Supabase readable once; read-only, nothing is deleted there)
```
SUPABASE_URL=https://tetrgebzdhwvgxpdzwkf.supabase.co SUPABASE_KEY=<the anon key from index.html> \
STATE_URL=https://data.gfuchselite.com ADMIN_KEY=<same string> node scripts/import-from-supabase.mjs
```
It prints athlete/session counts and saves `export-*.json` files next to you as your own backup.

## Try it on one device before switching everyone
In the app (Safari console or a bookmarklet): `localStorage.setItem('gfe.backend','cf'); location.reload()`.
Undo with `localStorage.setItem('gfe.backend','supabase')`. When happy, change `STATE_BACKEND` in `index.html` to `'cf'`.

## Not moved yet
- **Sign-in (email code)** and the unused messages/staff tables. Sign-in locks nothing today, so the Account card just shows signed out.
- **Calendar feed address** changes to `https://gf-elite-media.gfelite.workers.dev/calendar/schedule.ics`; anyone subscribed to the old Supabase address must re-subscribe.
- **Access control:** like the Supabase anon key before, this protects only by allowed origin, not by login. Real per-family access needs the sign-in step.

## Rescue from a device's own saved copy (if Supabase stays locked)
Every device keeps a full copy of the data in its browser under the key `gfuchs_elite_state_v2`.
- **New (v3.114.1):** Settings → "Download full data copy". Then `node scripts/import-file.mjs <that file>` (see the file header).
- **Older builds / no button:** open the app in that browser, open the console, run:
  `a=document.createElement('a');a.href=URL.createObjectURL(new Blob([localStorage.getItem('gfuchs_elite_state_v2')]));a.download='gfe-local.json';a.click()`
  - Your Mac's local copy at http://localhost:8000 is the most likely place to still have everything.
  - Copies inside the iPhone home-screen app, or on the old github.io address, can't be reached any more (different storage / that address now redirects). Those come back through the cloud once Supabase is readable.

## Clover online payments (v3.127.0)

Routes on this worker:
- `GET/POST /pay/<token>` (public): payment summary page; POST creates a Clover Hosted Checkout and redirects to it.
- `POST /pay/webhook` (public, signed): Clover Hosted Checkout webhook. Verified with `CLOVER_WEBHOOK_SECRET` (HMAC-SHA256 of `t.body`).
- `PUT /payapi/intent/<token>`, `GET /payapi/events?since=`, `GET /payapi/status` (app only: origin + `x-gfe-key`).
- `PUT /payapi/open` (Gina's app publishes every ledger key it knows plus the open ones with today's card price; pay pages only charge what is still open).
- `GET /payapi/unconfirmed`, `POST /payapi/unconfirmed/<sid>/dismiss`: checkouts the family finished (Clover redirected back) but Clover never confirmed by webhook within 15 min.
- Clover redirects back to `/pay/<token>?done={CHECKOUT_SESSION_ID}` (success) or `?failed=1`. Customer name/email are prefilled from the athlete record.

Settings (Worker → Settings → Variables and Secrets):
- Secret `CLOVER_PRIVATE_KEY`: Clover Ecommerce **private** token.
- Secret `CLOVER_WEBHOOK_SECRET`: signing secret from Clover's Hosted Checkout webhook settings.
- Text `CLOVER_MERCHANT_ID`: the 13-character merchant ID.
- Text `CLOVER_API_HOST` (optional): defaults to `https://api.clover.com`; use `https://apisandbox.dev.clover.com` for sandbox testing.

Webhook URL to paste in Clover: `https://data.gfuchselite.com/pay/webhook`.
Data lives under `pay/` in the same R2 bucket (intents, checkouts, events, raw webhooks, errors).

## Email notifications (Resend)
1. Make a free account at resend.com, add the domain `gfuchselite.com`, and add the 3 DNS records it shows in Cloudflare (MX + TXT on `send`, TXT on `resend._domainkey`, all DNS only). Wait for "Verified".
2. Create an API key (Sending access), then from this folder:
```
export CLOUDFLARE_ACCOUNT_ID=3fa75c40b9e6c110c4d8591aa2cf7ebe
npx wrangler secret put RESEND_API_KEY     # paste the re_... key
npx wrangler deploy                        # also turns on the 6 PM cron
curl https://data.gfuchselite.com/health   # ..."email":1
```
3. In the app: Settings › Messages & notifications › Send a test email (goes to the alerts address in Email addresses, else the Business email).
- Sender addresses per kind of email, the alerts address and reply-to are set in the app (Email addresses) and stored in `cal.emailSettings`. Senders must be `@gfuchselite.com` (EMAIL_DOMAIN); any name works on Resend's verified domain.
- Who gets what: families with Email on and an email on their profile get the 6 PM reminder for tomorrow's sessions, new recaps and moved/canceled notices. Gina gets booking/cancel emails.
- The cron runs at 22:00 and 23:00 UTC; only the run that is 18:00 in New York sends. Each reminder/notification sends once (markers under `email/` in R2). Failed sends are kept in `email/errors/`.
- Admin: `curl -X POST -H "x-admin-key: $ADMIN_KEY" https://data.gfuchselite.com/notify/remind-now` sends tomorrow's reminders right away (still once per session).

## Family links (v3.141.0)

`/family/<famToken>` serves one family's slice of `main_v2` and accepts only family actions (book, cancel,
reschedule, waitlist, messages, most profile fields, notification settings). Code: `src/family.js`.
The app switches family links over to it once `/health` reports `fam: 1`, so deploy the Worker after pulling.

When a family changes an email on their profile, Gina (Settings › Email alerts address) and the admin get an
email, and the old address is told. Set the admin's address once:

    npx wrangler secret put ADMIN_EMAIL

## Staff sign-in (v3.142.0)

Gina and the admin sign in with a magic link (Settings › Account). Code: `src/auth.js`.
Who can sign in: `STAFF_EMAILS` in wrangler.toml (Gina) and the `ADMIN_EMAIL` secret are owners: always admin,
can't be removed in the app. Admins add others in the app as Admin or Coach; that list lives in R2 at `auth/staff.json`.

Optional backup if email is ever down (works once per value):

    npx wrangler secret put ADMIN_BACKUP_CODE

Then sign in with the admin email and that number as the code.

## Staff lock (v3.143.0)

The admin turns it on in the app (Settings › Account › Staff and devices › Require sign-in for Gina's side);
it's stored at `auth/lock.json`. While on, `/row`, `/payapi` and `/notify` need a staff session (`x-gfe-session`)
or the admin key. Family phones send `x-gfe-family: <famToken>` and may only use `payapi/status|intent|events` and
`notify/status|email` for their own athletes. `/family`, `/auth`, `/pay`, `/health` and the media worker's recap
snapshots are not affected. To unlock without the app: delete `auth/lock.json` from the R2 bucket.

## Athlete sign-in (v3.144.0)

- `POST /family-link {"email": "..."}` emails that address its family link(s), only for athletes Gina or admin approved (not archived; `accessApproved` true, or an existing family link that wasn't switched off). It always answers `{ok:true}` so it can't be used to test which emails exist. Limit: 3 emails per address per hour.
- Allowed from the app origins plus `LINK_ORIGINS` (default `https://www.gfuchselite.com,https://gfuchselite.com`).
- App entry point: `https://app.gfuchselite.com/?athlete=1`.
- Approve or block an athlete: Athletes › athlete › Family link › "Athlete Hub access".

## Text reminders (SMS, v3.147.0)

Session reminder texts only (Mike, Dec 2026), sent 24 hours before each session by the `*/15 * * * *` cron (`src/sms.js`).
Held to 8 AM – 8:45 PM Eastern; a reminder that can't go within 2 hours of its time is skipped (e.g. booked under ~22 h ahead).

Nothing sends until all four are true: provider set on the Worker, Gina's switch on (Settings › Messages & notifications ›
Text reminders, `state.cal.smsSettings.enabled`), the family turned on Text on their Hub (`athlete.notifPrefs.text`, with
`textAt`/`textBy`/`textConsent` saved as the consent record), and the number hasn't replied STOP (`sms/optout/<number>`).
Parent phone by default; athlete phone only if there's no parent phone, or if Gina turns on "Also text the athlete's own phone".

Provider setup (pick one):

```
# Twilio
npx wrangler secret put TWILIO_AUTH_TOKEN
# then in the Cloudflare dashboard (Workers › gf-elite-state › Settings › Variables), plain text:
#   SMS_PROVIDER = twilio, TWILIO_ACCOUNT_SID = AC…, TWILIO_MESSAGING_SERVICE_SID = MG…  (or TWILIO_FROM = +1…)
# Twilio console › the number (or Messaging Service) › "A message comes in" webhook:
#   POST https://data.gfuchselite.com/sms/inbound

# Telnyx
npx wrangler secret put TELNYX_API_KEY
#   SMS_PROVIDER = telnyx, TELNYX_FROM = +1…, TELNYX_MESSAGING_PROFILE_ID = …, TELNYX_PUBLIC_KEY = (Portal › Keys & Credentials › Public Key)
# Messaging profile inbound webhook: https://data.gfuchselite.com/sms/inbound
```

`keep_vars = true` keeps dashboard variables across deploys. Check: `GET /health` shows `sms: 1`.

Before turning Gina's switch on (admin key):

```
curl -H "x-admin-key: $ADMIN_KEY" "https://data.gfuchselite.com/notify/text-dry-run"        # who would get a text right now (sends nothing)
curl -H "x-admin-key: $ADMIN_KEY" "https://data.gfuchselite.com/notify/text-dry-run?at=<ms>" # …at another time
```

Then Settings › Text reminders › Send a test text (goes to the Business phone).

### Day-of texts Gina sends (v3.149.0)
Today tab (and Settings › Text reminders) › "Text families": pick day + sessions, quick message or her own, see who will get it, tap Send.
`POST /notify/sms-audience` and `/notify/sms-notice` (staff session required even if the staff lock is off). Only opted-in, non-STOP numbers;
8 AM – 9 PM Eastern only; one text per number per message id (double tap safe); logged in the sent log as "Text sent to …".

## Say it scheduling (AI reader, v3.166.0)

The Schedule page has a "Tell me your schedule" box. The state worker route `POST /ai/schedule` (`src/ai.js`) sends the sentence, today's date and the lesson names (no family or athlete data) to Claude (`claude-haiku-5-5`, override with the `AI_MODEL` variable) and returns proposed changes. The app checks every field and shows a preview; nothing changes until Gina taps Apply.

Setup: create an Anthropic API key at console.anthropic.com, then in this folder run `npx wrangler secret put ANTHROPIC_API_KEY` and paste it. The key never goes in the app or the repo. Unset (or if the call fails) = the app falls back to its built-in word reader, and the preview says which reader was used. `/health` shows `ai: 1` when the key is set.

## In-app card payments (v3.199.0, off by default)
Families pay on Clover's embedded card form inside the app (Apple Pay / Google Pay too). The browser gets a one-time card token from Clover and sends it to `POST /pay/<token>/charge`; the worker alone decides the amount (lesson cash total + the card processing fee Gina sets in the app, default 3.7%, half up to the cent) and charges it.
1. Clover Merchant Dashboard → Settings → Ecommerce → API tokens: create the token for the iframe type. Put the **public** key and merchant ID in the app (Settings → Payments → Pay inside the app).
2. `npx wrangler secret put CLOVER_PRIVATE_KEY` (private key; never in chat or the repo). Add the var `CLOVER_INAPP = "1"`. Production charge host defaults to `https://scl.clover.com` (UNVERIFIED, docs only list the sandbox `scl-sandbox.dev.clover.com`); override with `CLOVER_CHARGE_HOST`.
3. Apple Pay needs the domain verified with Apple through Clover before the wallet button shows.
4. Clover allows one active Ecommerce token per merchant and it has an integration type, so switching can break the old redirect Pay button: do it in one deploy. The redirect page stays as the fallback when the in-app switch is off.
Not done yet: the 48-hour card-due email (carddue.js) still links to the redirect page at the old card price.

### Pay links and idempotency (v3.201.0)
- Every `POST /v1/charges` sends an `idempotency-key` header (a v4 UUID derived from the pay token, the one-time card token and the amount), so retrying the same attempt after a network error can't charge twice. A new card entry gets a new key. Clover's docs say to reuse the key on retry; what a replay returns is not documented [UNVERIFIED], so test it in the sandbox.
- When in-app payments are ready (`CLOVER_INAPP=1`, the private key, and the app switch + public key + merchant ID saved), `/pay/<token>` (emailed links, the 48-hour card-due email, recap and text links) shows the card form on the page and charges through the same endpoint. Hosted Checkout is only used while in-app payments are off, because an iframe-type token can't call it.
- Links made before the switch only carry the old card prices, so they show "out of date" and Gina needs to resend them. Links made after use lesson prices; the server adds the fee % once on the total.


### Apple Pay on pay links

`data.gfuchselite.com` serves Clover's Apple Pay domain file at `/.well-known/apple-developer-merchantid-domain-association` (`src/applepay.js`). Add the domain in Clover (Ecommerce payments > Apple Pay > iFrame integration) and click Verify. The pay-link page then shows Apple Pay on Apple devices and Google Pay elsewhere.

## Read-only MCP for Claude / Gemini (`POST /mcp`, `src/mcp.js`)
Lets an AI assistant ask questions about the app's data. Read only: nothing is written, sent or changed. OFF (404) until the secret exists.
- Secret: Cloudflare dashboard → Workers → gf-elite-state → Settings → Variables and Secrets → add **Secret** named `MCP_TOKEN` (a long random string, 32+ characters). Never put it in chat or the repo. Rotate by changing the value.
- Tools: `schedule`, `athlete_lookup`, `who_owes`, `waitlist`, `payments_summary`. Athletes appear as first name + last initial. No phone, email, address, birthday, medical/emergency info, notes, family tokens, or anything from Clover/card data.
- Each call is logged (time, tool, arguments) in R2 under `mcp/log/`.
- Claude Code: `claude mcp add --transport http gfe https://data.gfuchselite.com/mcp --header "Authorization: Bearer <your token>"`
- Gemini CLI: add to `~/.gemini/settings.json`: `{ "mcpServers": { "gfe": { "httpUrl": "https://data.gfuchselite.com/mcp", "headers": { "Authorization": "Bearer <your token>" } } } }`

### Sign-in for the Claude app (OAuth, `src/mcpauth.js`)
So the Claude app / Claude Duet can connect without a pasted token. Same read-only tools. On whenever `MCP_TOKEN` is set (nothing else to configure).
- In Claude: Customize → Connectors → Add custom connector → URL `https://data.gfuchselite.com/mcp`, leave the OAuth/advanced settings alone. Click Connect: enter your staff email, open the emailed link, tap Allow.
- Only emails on the staff list (Gina, admin, coaches) can approve. Removing someone from staff cuts their access at their next call.
- Endpoints: `/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`, `/oauth/register|authorize|confirm|token`. Tokens: access 1 h, refresh 30 days (rotating), stored hashed in R2 `mcp/oauth/`. Redirects are limited to claude.ai / claude.com / the Gemini web callbacks (exact URLs in `mcpauth.js`) / loopback.
- The static `MCP_TOKEN` header path for Claude Code keeps working.

## HitTrax forwarding inbox (v3.246.0)

A HitTrax email forwarded to the inbox address is read by the state Worker (`src/hxmail.js`, the `email()` handler). Its CSV, `pageN.png` report pictures
and swing videos go to private storage; the session waits in `hitrax/inbox/` until Gina's app opens (Home or Athletes), imports it, matches the athlete
by name and deletes the inbox copy. It stays hidden from families until Gina approves it. Nothing is sent to anyone.

Setup (once, dashboard):
1. Cloudflare > gfuchselite.com > Email > Email Routing. Prefer a **subdomain** (e.g. `inbox.gfuchselite.com`) so the domain's existing mail (gina@) is not touched: Email Routing adds its own MX records to whatever name you enable it on.
2. Routes > custom address `hittrax@<that name>` > action **Send to a Worker** > `gf-elite-state`.
3. State worker variable `HITRAX_SENDERS` (comma list): the addresses allowed to forward, e.g. Gina's Gmail. `info@hittrax.com`, `STAFF_EMAILS` and `ADMIN_EMAIL` are always allowed. Everything else is rejected.
4. Gina's Gmail: a filter on `from:info@hittrax.com` > Forward to the inbox address (Gmail asks to verify the forwarding address once; the verification mail is not a HitTrax mail, so read its code in the Cloudflare dashboard under the address's destination, or temporarily allow the sender).

Duplicates (the same email forwarded twice) are ignored. Files over 60 MB, more than 12 files, or an email with no HitTrax files are rejected.

## App Store review sign-in
Reviewers can't read email, so the athlete sign-in has a "Have a review code?" field. Create a demo athlete in the app (fake name, email e.g. review@yourdomain, turn on Portal access, add a few sample lessons), then set:

    npx wrangler secret put DEMO_EMAIL   # the demo athlete's email
    npx wrangler secret put DEMO_CODE    # a long random code; give it to Apple in the review notes only

Unset = off. Delete both secrets after approval, or rotate DEMO_CODE.
