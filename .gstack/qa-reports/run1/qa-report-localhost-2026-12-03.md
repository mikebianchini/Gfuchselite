# QA report: GFE app v3.110.2 (local copy, Playwright)
Surfaces: coach tabs (9) + athlete view (home, book, recaps, messages), phone 402x874 and desktop 1366x900, light and dark.
Result: 0 page errors, 0 horizontal overflow on any screen. Athlete Upcoming and Hub render the seeded session.
Findings (none fixed, none critical):
- Desktop coach nav labels (Home/Schedule/Athletes) are 11px; the phone floor from v3.110.2 only applies at 640px and under. Low.
- A past unpaid session with no price shows as "3 days overdue" at $0 while the Payments hero says "All paid up". Seed data had no price; unconfirmed with real data.
Not covered: real iPhone, live Supabase sync, push, swipe gestures, PDF receipts.
