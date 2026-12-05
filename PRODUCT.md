# Product

<!-- impeccable:product-schema 1 -->

Scope: the whole Gina Fuchs Elite Fastpitch product. That is the coaching app (`mikebianchini/Gfuchselite`, app.gfuchselite.com, with `note.html` recaps at recap.gfuchselite.com) and the public site (`mikebianchini/gfuchselite-landing`, www.gfuchselite.com). This file lives in the app repo and is the one source of product truth for both.

## Platform

web

Installable web app (standalone PWA, "Elite Fastpitch" home-screen title), used mostly on an iPhone. Phone layout comes first; desktop (1366×900) second.

## Users

- **Gina Fuchs (primary).** A private fastpitch softball instructor running her business alone from her iPhone, between and after lessons. Her job: book sessions, write lesson notes, message families, track who owes what, get paid, and look like the elite program she runs.
- **Families and athletes.** Players ages 10 to 22 (rec, travel, high school varsity, college and college-bound recruits) and their parents, who often book for younger players. They use private recap links (recap codes), family links (`?f=<token>`) and notifications to see notes, videos, upcoming sessions and what they owe, and to book or pay.
- **Mike (admin).** Gina's twin brother, who builds, runs and configures the product. Not a design audience; his needs are setup, settings and reliability.

No other staff use the app. A staff sign-in exists, but no assistant coaches are confirmed.

## Product Purpose

Run a one-coach private training business from a phone, with less admin and a premium feel. Success means four things, which carry equal weight:

1. **Cut admin time.** Scheduling, session notes, messages and roster work go fast on a phone.
2. **Get paid on time.** It is always clear who owes what, reminders are easy, and card payments go through Clover.
3. **Show families progress.** Recaps, notes and videos are something families value and come back to.
4. **Look elite.** Every surface families see is a brand they trust and pay a premium for.

## Positioning

Built for one coach and her families, not for a generic studio or league. The coach's own lesson notes, practice clips and session history go straight to each family through a private recap. Pricing, payments and wording follow how Gina actually runs her business.

## Operating Context

- Gina works on the field or right after a lesson, on her iPhone, often one-handed and pressed for time.
- Families get links by text or email and open them on their phones, usually without an account.
- App pages: Schedule, Lessons, Session Notes, Athletes, Business, Your profile, Payments, Messages, Settings, Practice Clips.
- Public site: currently a "coming soon" page with an athlete sign-in (recap code). A full landing page (training areas, who it's for, three-step booking request) is drafted on the `full-landing-page` branch.
- Training areas offered: hitting, slapping, fielding.

## Capabilities and Constraints

- **Payments:** cash or card (Clover) only. Never add Venmo or Zelle. Every lesson has a cash price and a card price (card = cash + card fee), and both show wherever money is owed. Unpaid statuses are Pending, Pending Cash, Unpaid, Due and Scheduled; Waived means it is no longer owed.
- **Sending:** nothing goes to a family without Gina tapping send or share, except the approved automatic notifications: 6 PM session reminders, new-recap notices, moved and canceled notices, booking confirmations, receipts, waitlist notices, and booking and cancel alerts to Gina. Families choose their channels. The public site's booking request is never sent until the visitor taps Text or Email.
- **Terminology:** "Grad year" (Grad year 2028), never "age group" or "Class of". "Lessons" are the offerings; "sessions" are booked instances; "recaps" are the family-facing notes.
- **Time:** America/New_York for every date and time.
- **Privacy:** a family sees only its own athletes' data; other athletes appear only as anonymous placeholders.
- **Phones:** no zoom when typing. Inputs render at 16px or larger, and every page keeps its viewport rule.
- **Stack (existing):** single-file `index.html` app with prebuilt Tailwind and Plus Jakarta Sans; Cloudflare workers and R2 for data and media; GitHub Pages hosting. See CLAUDE.md for details.
- **Undecided:** Gina's public contact details on the landing page ("Coming soon"); when the full landing page replaces the coming-soon page.

## Brand Commitments

- Name: **Gina Fuchs Elite Fastpitch** (short forms GF Elite, GFE; home-screen title "Elite Fastpitch").
- Logos: `assets/logos/` (full logo in color and black and white; vertical "Elite" mark in black and white).
- Typeface: Plus Jakarta Sans across the app and site.
- Public site: dark theme with volt accent `#D5FF5F`, kept readable over the background. The app supports light and dark mode through its theme variables.
- Voice (from current copy): direct, encouraging, plain English. Examples: "Train like it's game day.", "Real reps, honest coaching, and a plan built around you."

## Evidence on Hand

- Real usage data: 54 athletes, 289 recaps and 24 payments in the app as of Dec 3, 2026.
- Photos: `assets/images/` (hitter, slapper, fielding, catcher, group, recovery). These are stock photos, not Gina's athletes (Mike, Dec 5 2026). Never caption or present them as her players, results or facility.
- No testimonials, reviews, results or credentials are on file. Do not invent any; "Your profile" is where Gina records her credentials.

## Product Principles

1. **Phone first, seconds count.** Every common task should be quick on an iPhone between lessons.
2. **Gina stays in control of what families receive.** Sending is deliberate, apart from the notifications she approved and configured.
3. **Money is never ambiguous.** Who owes what, how much in cash versus card, and how to pay are always clear.
4. **Families see the coaching, not the software.** What families see should show their player's progress and feel like a premium program.
5. **Elite is earned in the details.** Polish, accuracy and reliability are the brand, on every surface.

## Accessibility & Inclusion

- Touch-first: inputs at 16px or larger on touch devices; tap targets sized for one-handed use.
- Respect `prefers-reduced-motion` on the public site (and anywhere motion is added).
- Light and dark mode both work in the app; text stays readable over imagery on the public site.
