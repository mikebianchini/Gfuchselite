# Gina Fuchs Elite (GFE) coaching app

Coaching web app for Gina Fuchs, a fastpitch softball instructor. Owner/developer: Mike (Gina's twin brother).

- Live app: https://app.gfuchselite.com (GitHub Pages, deploys from `main`; the landing page at https://gfuchselite.com is separate; the old https://mikebianchini.github.io/Gfuchselite/ address still exists)
- Domain gotchas: localStorage is per-origin, so each device starts fresh on a new domain (data re-syncs from the Cloudflare state worker). Workers' `ALLOWED_ORIGINS` must list `https://app.gfuchselite.com` (redeploy with wrangler after editing).
- Repo: `mikebianchini/Gfuchselite`
- Private recap links for families: `https://recap.gfuchselite.com/<code>` (Cloudflare worker in `cloudflare/recap/`, GF Elite account `3fa75c40b9e6c110c4d8591aa2cf7ebe`; deploy: see Worker deploys below). Old `recap.gfelite.workers.dev` links still work.

## How Mike wants changes shipped

- **Just make changes live. Don't ask first.** For each change:
  1. `git checkout -b <short-branch-name>` from an up-to-date `main`
  2. Edit, then syntax-check (see Testing)
  3. Commit, then `git push origin <branch>`
  4. `git checkout main && git merge --ff-only <branch> && git push origin main`
  5. Wait about a minute, then confirm the deploy with `gh run list --limit 1` (it should say `completed success`)
- **Every release updates the changelog** in `index.html`:
  - Bump `APP_VERSION` (e.g. `v3.68.3` → `v3.68.4`; minor bump for big features). Replace the string `const APP_VERSION = 'vX'` everywhere. It also appears in the build-marker comment on line 4, which must stay first.
  - Set `APP_UPDATED_AT` (ISO time, Eastern) and `APP_RELEASE_NOTES` (one short line).
  - **Tag the audience** on every entry: `"audience": "athlete"` (changes what athletes or parents see or get: Portal Book, Home, Billing, Settings, emails, texts, notifications, sign-in), `"coach"` (Gina/admin screens, settings, workers, internal), or `"both"` (mixed: also add `"athleteItems": [...]`, plain family wording, no coach settings). Missing tag = coach only. The Portal What’s new (`changelogEntriesForViewer()`) shows only athlete/both entries; coaches see all.
  - Prepend an entry right after `    const APP_CHANGELOG = [` like `{ "version": "...", "date": "YYYY-MM-DD", "title": "...", "items": ["..."] },`
- **Worker deploys are automatic**: `.github/workflows/deploy-workers.yml` runs `wrangler deploy` for each worker whose files changed on `main` (state, media = `cloudflare/` root, recap, push), using repo secret `CLOUDFLARE_API_TOKEN`. Manual run: Actions → Deploy Cloudflare workers → Run workflow. Secrets (`wrangler secret put`) still go in by hand. Fallback on the Mac: `CLOUDFLARE_ACCOUNT_ID=3fa75c40b9e6c110c4d8591aa2cf7ebe npx wrangler deploy` in the worker folder.
- **Nothing should ever send automatically.** Messages, reminders, receipts and recap links only go out when Gina taps a send/share button. Auto-messages on note updates were removed on purpose.
  - **Exception (approved Dec 2026):** the notification system may send automatically: 6 PM session reminders, new-recap notices, and moved/canceled notices to families, plus booking/cancel alerts to Gina. Families pick their channels; Gina sets defaults (Settings → Notifications). Everything sent is logged in `state.notifications`. In-app bell, family links `?f=<token>` and push are live. **Email** (v3.138.0): state worker `/notify/*` + `cloudflare/state/src/email.js` via Resend (secret `RESEND_API_KEY`, unset = off); the worker looks up addresses itself (the app never names a recipient), cron sends the 6 PM ET reminders for tomorrow, and the app pulls those into the log (`emailPullLog`). Gina's booking/cancel emails: `state.cal.coachEmailAlerts`. Sender per email kind, alert address and reply-to: `state.cal.emailSettings` (Settings → Email addresses, v3.139.0); the worker only allows senders on `EMAIL_DOMAIN` (gfuchselite.com). Also approved (Dec 5 2026, v3.140.0): booking confirmation emails to families (`ntfBookingConfirm`) and receipt emails when a payment is first marked paid or paid via Clover (`emailReceiptsAuto`), each with a switch in Email addresses (`emailSettings.autoConfirm` / `autoReceipts`). Also approved: waitlist notices to families when a spot opens in a full group/camp session (in-app only). **Text** (v3.147.0, built Dec 5 2026, OFF until a provider is set): session reminder texts only, 24 h before each session, families opt in themselves; `cloudflare/state/src/sms.js`, setup in `cloudflare/state/README.md`. Also (Dec 12 2026, v3.198.0, requested by Mike): **card payment due email** 48 h before a lesson, only for families who chose Card at booking and haven't paid (`cloudflare/state/src/carddue.js`, */15 cron, switch `emailSettings.autoCardDue`); email only, once per payment, none for cash. Anything else still needs a tap.
- Mike likes direct, concise answers. When a reply contains facts or numbers, end with a short `Verified: X/Y …` line, label anything unchecked `[UNVERIFIED]`. **Never offer a verification table** (Mike, Dec 2026).

## Business rules

- Gina accepts **cash or card only** (Clover). Venmo/Zelle were removed entirely. Don't add them back.
- Each lesson has a **cash price** and a **card price** (card = cash + card fee, often +$5). Show both wherever money is owed. `payRowPrices(r)` returns `{cash, card}`. If a session isn't linked to a lesson, `defaultCardFee()` uses the fee all lessons share.
- Payment links: session's own link → lesson's link → main Clover link (`getSessionPayUrl`).
- Payment statuses (v3.146.0, see `CONTEXT.md`): stored as `Paid`, `Due` or `Waived` (no longer owed). **Upcoming** is not stored: it's a `Due` row whose session hasn't started (`buildPaymentLedger` state `upcoming`). Older names `Pending`, `Pending Cash`, `Unpaid`, `Scheduled` still read as Due (`payStatusIsOpen`) and `migratePayStatuses()` rewrites them; the state worker's `family.js` accepts them too. Never write the old names.
- Use **"Grad year"** (`Grad year 2028`), never "age group" or "Class of".
- Time zone is **America/New_York**. Use `getTodayIsoEst()` and `payPaidIsoEst(r)`, never `toISOString()` for dates. UTC put evening payments in the wrong month once.

## How the app is built

- `index.html` is the whole app: one large file (~18.6k lines) with a prebuilt Tailwind stylesheet (`assets/tailwind.css`, no CDN) and Plus Jakarta Sans. **After adding a new Tailwind class, run `tools/build-css.sh` and bump `?v=` on the `<link>` in `index.html`**, or the class won't style. App CSS is appended just before the closing `</style>`.
- `note.html` is the family-facing private recap page. It renders a snapshot JSON (`buildNoteShareSnapshot`), including billing/overdue info.
- `render(shouldSync)` redraws. `normalizeAthleteStats()` runs on every render and does one-time cleanups.
- **App data** (since Dec 3, 2026): Cloudflare worker `gf-elite-state` at `https://data.gfuchselite.com`, private R2 bucket `gf-elite-state` (rows `main_v2`, `backup_athletes`; rolling snapshots). `STATE_BACKEND = 'cf'` in `index.html`; per-device override `localStorage gfe.backend`. Worker was set up in the Cloudflare dashboard (code = `cloudflare/state/src/index.js`); `ADMIN_KEY` secret set Dec 6 2026; the value lives only in Mike's Mac Keychain (`security find-generic-password -s gfe-admin-key -w`), used for `/snaps`, `/snap`, import scripts and admin `/notify` calls. Never put it in chat or the repo. It was seeded from Mike's Chrome copy (54 athletes, 289 recaps, 24 payments) because Supabase was restricted.
- **Supabase** (project `tetrgebzdhwvgxpdzwkf`) is no longer used by the app (removed Dec 2026). Email sign-in was not migrated. The project can be deleted after a safety period.
- **Worker access key**: the state and media workers also check an `x-gfe-key` header against the `APP_KEY` secret (`wrangler secret put APP_KEY`; the value is `GFE_KEY` in `index.html`). The repo is public, so this only stops scripts that forge `Origin`. Unset secret = origin-only. Media `/list` needs the key. State worker keeps rolling snapshots (96 × 30 min) plus one daily snapshot for 60 days (`daily/<id>/`).
  - **Family links** (v3.141.0): a phone in family mode reads/writes `/family/<famToken>` (worker `src/family.js`), which returns only that family's data and applies only allowed family changes. Other athletes' upcoming sessions arrive as anonymous `_other` placeholders. Family phones cache under `gfuchs_elite_state_v2_family`. Staff sign-in (v3.142.0): magic link via worker `/auth/*` (`src/auth.js`), session in `localStorage gfe.staff`, sent as `x-gfe-session` by `gfeFetch` to the state worker only. Staff lock (v3.143.0): admin switch in Settings › Account (`auth/lock.json`); when on, `/row`, `/payapi`, `/notify` need a staff session; family phones send `x-gfe-family` for their own Hub calls; unsigned devices see `staffGateShow()`. Recap/pay/family links stay open. Athlete sign-in (v3.144.0): `?athlete=1` shows an email form that POSTs to worker `/family-link`, which emails the family link only to addresses on approved athletes (`athleteApproved` in `src/family.js`: not archived, and `accessApproved === true` or has a famToken and not `accessApproved === false`). Gina/admin approve per athlete in the Family link sheet (`setAthAccess`). Roles (v3.145.0): `ADMIN_EMAIL` and `STAFF_EMAILS` (Gina) are owners, always `admin`; others added in Settings › Account get Admin or Coach (`acctStaffRole`). A future limited staff role will be called "Assistant Coach" (Mike, Dec 2026). `/family-link` also accepts the landing origins (`LINK_ORIGINS`).
  - Sync merge: `mergeCloudIntoLocal` → `mergeArraysById(local, cloud, state.deletedIds.<coll>, preferCloud)`.
  - **Deleting anything must call `recordDeletedId(collection, id)`.** Otherwise the cloud merge brings it back. This bit us with messages.
  - Settings-like data lives in `state.cal` (e.g. `business`, `reminderTemplate`, `rosterFilters`). New `state.cal` fields must be added to the payload builder *and* to the merge, or they won't sync.
- **Videos and photos live on Cloudflare R2** via the worker `gf-elite-media` (`MEDIA_WORKER_URL`, code in `cloudflare/src/worker.js`). Supabase Storage (`gfuchs-media` bucket) should hold only `calendar/schedule.ics`.
  - The Supabase free plan is 1 GB storage / 5 GB egress. Don't put media in Supabase.
  - `rewriteSupabaseMediaToR2()` swaps any old Supabase media links for R2 copies on load.
- Payments:
  - `buildPaymentLedger()` builds rows with keys `s:<sessionId>:<athleteId>` or `p:<payId>`, state `paid` / `due` / `upcoming`.
  - Mark paid sheet: `openPayRowSheet` → `applyPayRows(keys, paid, method, useCard)`.
  - Receipts: `openReceiptSheet(payIds)`, with a PDF via jsPDF loaded on demand. Every change is logged to `payment.history` (`logPayEvent`) and shown on Payments → History.
  - Reminders: `openSendReminderSheet(keys)` uses the template in Settings (`state.cal.reminderTemplate`, placeholders `{family} {athlete} {count} {sessions} {cashTotal} {cardTotal} {payLink}`).
- **Clover online payments** (v3.127.0): Settings → Payments → "Clover card payments" switch (`state.cal.clover.autoCheckout`). `cloverPayLink(rows)` saves a pay intent on the state worker and returns `https://data.gfuchselite.com/pay/<token>`; the worker creates a Clover Hosted Checkout, the signed webhook records an event, and `cloverPollPayments()` marks the rows paid (`Clover • Card`). Worker setup: `cloudflare/state/README.md`.
- Athletes:
  - Tags (`athlete.tags`), saved groups (`rosterFilters`), and natural-language search (`parseRosterQuery`, e.g. "3+ lessons", "owes money", "last seen less than 4 weeks ago", "starts with B").
- Page headers: `PAGE_HERO_META` (icons match the nav icons, descriptions say what each page does).
  - `renderPageHeroDesktop` / `renderPageHeroMobile`.
- **No zoom when typing on phones (Mike's default, Dec 2026)**: every page (app, `note.html`, worker-rendered pages, landing page) keeps `maximum-scale=1` in the viewport meta, and every input, textarea and select renders at 16px or larger on touch devices (the app's `@media (pointer: coarse)` rule near the top of the CSS). Don't add inputs with smaller inline font sizes or inside scaled containers.
- Dark mode: use the theme variables (`--ad-card`, `--ad-line`, `--ad-label`, `--card-white-bg`, `--text-muted`), which are defined for light and dark. Don't hard-code white card backgrounds.

## Testing

- Syntax check after every edit:
  `node -e "const s=require('fs').readFileSync('index.html','utf8');for(const x of s.matchAll(/<script>([\s\S]*?)<\/script>/g)){try{new Function(x[1])}catch(e){console.log('ERR',e.message)}}"`
- For UI changes, load a local copy in Playwright on phone (402×874) and desktop (1366×900) sizes, seed sample data, and screenshot. Check light **and** dark mode. Serve the file over `http://localhost` (not `file://`) so the logo and PDF features work.
- The app is used mostly on an iPhone. Check phone layout first.
- Mike's local copy: `./serve-local.sh` serves http://localhost:8000 and auto-pulls new commits from `main` (see README). A stale localhost version is not a failed deploy.

## Agent skills

### Issue tracker

GitHub Issues on `mikebianchini/Gfuchselite`. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context (root `CONTEXT.md` + `docs/adr/`, created when first needed). See `docs/agents/domain.md`.

## Open items (as of Dec 1, 2026)

- Receipt contact details default to Gina's email/phone in `getBusinessInfo()` (v3.114.3).
