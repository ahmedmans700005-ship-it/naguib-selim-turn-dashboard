# Naguib Selim — Turn Dashboard

Private repository for the Naguib Selim fabric-shop turn management app.

## Current implementation
- Arabic RTL single-page interface for employees and administrator.
- Default employee seed list; administrator can add, rename, deactivate, freeze, adjust counters, and remove employees without historical shifts.
- Employee requests require administrator approval before a shift starts.
- Administrator can approve/reject requests, resolve shifts, and reset counters.
- Employee-side Mans prompt appears after 15 minutes and records success/failure.
- D1 stores employees, requests, shifts, and audit events.
- Browser refreshes state every five seconds only while the page is open; no push notifications.

## Deploy prerequisites
1. Create a Cloudflare D1 database named `naguib-selim-turns`.
2. Put its database ID in `wrangler.toml`.
3. Set Worker secrets `ADMIN_PASSWORD` and `SESSION_SECRET` (at least 32 characters).
4. Apply migration `migrations/0001_init.sql`.
5. Install dependencies and deploy with Wrangler.

## Important limitations — not production-ready yet
- Monthly/daily archive views and complete day rollover are not implemented.
- Admin UI for all employee controls and manual counter edits is not fully wired, though some API actions exist.
- No push notifications; updates require the app to remain open.
- Authentication needs further hardening (login rate limiting, durable session revocation, security review).
- No end-to-end or live Cloudflare deployment test has been completed.

Do not use with real business data until the remaining features, security review, and deployment tests are completed. Never commit secrets.
