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

## Domino voice connectivity
- Voice works without a paid provider using Cloudflare STUN (`stun.cloudflare.com`) and Google STUN as a second direct-connection option.
- Direct STUN connections are free, but some restrictive or symmetric-NAT networks require a TURN relay; those networks may not connect in direct-only mode.
- Optional relay support uses Metered Open Relay. Its published free tier includes 20 GB of TURN relay traffic per month; no Turnix account or paid subscription is required. See the provider documentation before enabling it.
- To enable the optional relay, set `METERED_APP_NAME` and `METERED_TURN_API_KEY` as Worker secrets. The server fetches ICE credentials; keys are never sent to the browser or written to logs.
- If the optional relay is not configured or unavailable, the endpoint falls back to direct STUN rather than disabling voice completely.
