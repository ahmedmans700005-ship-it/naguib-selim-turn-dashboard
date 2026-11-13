# Naguib Selim — Turn Dashboard

Private Arabic RTL turn-management application for Naguib Selim.

## Implemented
- Employee turn requests with administrator approval.
- One active shift at a time; Mans asks the employee for the result after 15 minutes.
- Success/failure counts, per-employee turn counters, employee activation and freezing.
- Administrator controls for manual counter adjustment, per-employee reset, and manual ordering.
- Daily and monthly archive summaries derived from immutable shift history.
- D1-backed audit log and login attempt throttling (5 failed attempts per IP hash per 15 minutes).
- Five-second refresh only while the browser tab is visible; no background push.

## Cloudflare setup
1. D1 database: `naguib-selim-turns` (ID is configured in `wrangler.toml`).
2. Worker secrets: `ADMIN_PASSWORD` (new strong unique password) and `SESSION_SECRET` (random value of at least 32 characters).
3. Apply migrations with `npx wrangler d1 migrations apply naguib-selim-turns --remote`.
4. Deploy with `npx wrangler deploy`.

Never commit secrets or use the old admin password if it has been shared in chat. This repository has not been live-tested against the user's Cloudflare account; verify migration and deployment logs before real use.
