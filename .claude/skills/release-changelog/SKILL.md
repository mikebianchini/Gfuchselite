---
name: release-changelog
description: Use when shipping any change to the GFE app (index.html): bumping APP_VERSION, writing the APP_CHANGELOG entry, tagging its audience (athlete, coach, both). Not for landing-page or worker-only edits.
---

# Release changelog (GFE app)

Every release updates the changelog in `index.html`:
  - Bump `APP_VERSION` (e.g. `v3.68.3` → `v3.68.4`; minor bump for big features). Replace the string `const APP_VERSION = 'vX'` everywhere. It also appears in the build-marker comment on line 4, which must stay first.
  - Set `APP_UPDATED_AT` (ISO time, Eastern) and `APP_RELEASE_NOTES` (one short line).
  - **Tag the audience** on every entry: `"audience": "athlete"` (changes what athletes or parents see or get: Portal Book, Home, Billing, Settings, emails, texts, notifications, sign-in), `"coach"` (Gina/admin screens, settings, workers, internal), or `"both"` (mixed: also add `"athleteItems": [...]`, plain family wording, no coach settings). Missing tag = coach only. The Portal What’s new (`changelogEntriesForViewer()`) shows only athlete/both entries; coaches see all.
  - Prepend an entry right after `    const APP_CHANGELOG = [` like `{ "version": "...", "date": "YYYY-MM-DD", "title": "...", "items": ["..."] },`
