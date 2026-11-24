# Naguib Selim — Turn Dashboard

Private Arabic RTL turn-management application for Naguib Selim.

## Included controls
- Employee access requests with administrator approval.
- Current-turn assignment to an employee, employee acceptance, cancellation, and manual advance.
- Separate employee requests for approval of client receipt, with administrator approve/reject decisions.
- Employee management: add, rename, deactivate/reactivate, freeze/unfreeze, delete when safe, reorder, edit counters, and reset one or all counters.
- Daily and monthly archives backed by shift records; starting a new day closes any open shift as skipped and preserves history.
- D1-backed audit log and administrator login attempt throttling.
- Five-second refresh while the browser tab is visible.

## Cloudflare setup
1. D1 database: `naguib-selim-turns` (ID is configured in `wrangler.toml`).
2. Worker secrets: `ADMIN_PASSWORD` (strong unique password) and `SESSION_SECRET` (random value of at least 32 characters).
3. Apply all migrations, including the new operational tables and assignment fields:
   `npx wrangler d1 migrations apply naguib-selim-turns --remote`
4. Deploy:
   `npx wrangler deploy`

The current code change requires migration `0002_turn_workflows.sql` to be applied before the updated Worker is used. Verify the migration and deployment logs in Cloudflare before testing. Never commit secrets.

## Domino voice TURN (Turnix)
- Configure `TURNIX_API_TOKEN` as a **Worker secret** (Cloudflare: Workers & Pages → naguib-selim-turn-dashboard → Settings → Variables and Secrets → Add → Secret). Never put the token in browser code, a public variable, or a committed `.dev.vars` / `.env` file.
- For local development, copy `.dev.vars.example` to `.dev.vars` and set the token there. `.dev.vars` and `.env*` are git-ignored; the example file contains an empty value only.
- The signed-in room-member endpoint `GET /api/domino/rooms/:code/ice` requests short-lived (1-hour) credentials server-side and forwards Cloudflare's trusted `CF-Connecting-IP` to Turnix for region selection.
- The browser keeps credentials in memory only and refreshes them when fewer than 60 seconds remain, including before an ICE restart.
- If Turnix returns HTTP 429, the app reports the TURN usage limit. No TURN credentials or API token are written to application logs.
