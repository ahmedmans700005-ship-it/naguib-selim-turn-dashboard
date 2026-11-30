# Naguib Selim Leads Hunter — Architecture & Feasibility

Status: design branch only; not deployed and not connected to production.

## Approved operating requirements

- Sources requested: Facebook, Instagram, X, LinkedIn, Google Maps, and other public websites.
- Budget: free-only. Never enable paid usage or billing without explicit approval.
- Collection cadence: every 3 hours.
- Freshness: accept only posts/opportunities created in the previous 7 days. If a source does not provide a trustworthy creation timestamp, mark it "date unverified" and do not auto-assign it.
- Lead types: consumers, merchants, companies, interior designers.
- Product scope: curtains, curtain fabric, upholstery, sofa/furniture reupholstery, and home-furnishing fabric. Exclude clothing, dresses, fashion fabric, bedding, and unrelated textile requests.
- Geography: Dakahlia first, then populated areas across Egypt. Exclude Sinai and low-priority remote/unpopulated areas. Keep geography rules configurable.
- Do not send messages, comments, connection requests, or advertisements to prospects automatically. Store the public source URL and a short evidence excerpt only.

## Non-negotiable isolation from the existing turn system

The production Worker is `naguib-selim-turn-dashboard`, with production D1 `naguib-selim-turns`.
The current `wrangler.toml` has a one-minute Cron Trigger (`* * * * *`) used by existing dashboard operations.

Do not change:
- the production D1 database, schema, migrations, or records;
- existing turn/shift logic, employee counters, login, notifications, or current cron;
- the production Worker configuration or deployment.

Recommended implementation boundary:
1. Create a separate Worker service named `naguib-selim-leads` with its own `wrangler.leads.toml` (or a separate service directory/config) and its own D1 database, e.g. `naguib-selim-leads`.
2. Run the three-hour schedule only on that separate Worker. Cloudflare Cron expressions are UTC; select UTC hours that correspond to the intended Egypt-local run times and document the conversion.
3. Keep all source connectors and ingestion jobs in the Leads Worker.
4. Integrate with the existing dashboard only in a later isolated feature branch, through a server-side authenticated proxy/service binding. Never expose provider tokens or the Leads API secret to browser JavaScript.
5. Do not merge or deploy dashboard integration until tests pass and the user approves the preview.

## Source feasibility (free-only baseline)

### Facebook
- General automated keyword search across arbitrary Facebook groups is not available through the ordinary public Graph API.
- Page Public Content Access is a restricted permission requiring Meta review and has a narrower permitted scope; it is not a general group-post firehose.
- Meta Content Library/API can search public Facebook and Instagram content, but it is a controlled-access research environment. The API is restricted to approved research/cleanroom use, and its API data cannot be downloaded for a commercial sales-lead database. It is therefore not an eligible production connector for this commercial lead workflow.
- Initial status: **manual/approved-source intake only; no unrestricted automatic group crawler**.

### Instagram
- The standard Instagram APIs do not provide unrestricted discovery of every public post by arbitrary keywords across all accounts.
- Meta Content Library has broader public-content search, but the same research-only/controlled-access and non-download restrictions apply.
- Initial status: **no general free commercial keyword-search connector**. Consider only permitted account-owned or explicitly authorized sources.

### X
- X API recent search covers the last 7 days and supports keyword/operator search, which matches the freshness window.
- A developer app and bearer token are required. X's current developer platform uses consumption-based billing/credits; do not assume the recent-search endpoint is free just because the docs say it is available to developers.
- Initial status: **technically suitable, but disabled until the developer console confirms a zero-cost allowance/credits sufficient for this workload**.

### LinkedIn
- LinkedIn API access to member and organization content is restricted; it is not an unrestricted public-post search API. LinkedIn terms prohibit scraping/crawling content outside its APIs.
- Initial status: **no scraping; only explicitly authorized/approved API use, otherwise manual source links**.

### Google Maps
- Places API can help discover businesses (curtain shops, upholstery workshops, furnishing stores, interior designers), not individuals expressing purchase intent.
- Current pricing lists monthly free usage caps for some Places SKUs, but API use requires a billing-enabled Google Cloud project. This conflicts with a strict "no paid setup/no billing" requirement unless the user explicitly approves a properly capped project and confirms the zero-cost quota. Never create billing or enable paid usage on the user's behalf.
- Google Maps content must be used and stored in accordance with Google Maps Platform terms; do not bulk-export Maps data into a permanent independent business directory.
- Initial status: **optional, off by default pending a user-approved billing/quota decision; prefer OpenStreetMap/Overpass for a free business-discovery baseline**.

### Other public websites
- Use only sources that permit indexing/access and expose a trustworthy publication date and canonical URL (for example public classified/service pages, public forums, or site-provided RSS feeds).
- Search-engine result pages are discovery aids, not permission to crawl or republish the underlying site. Respect robots.txt, terms, rate limits, and takedown/deletion requests.
- Initial status: **allowlisted public-site connectors and RSS first; no bypassing logins, CAPTCHAs, paywalls, or access controls**.

### Instinct
- Treat Instinct as an optional research/operator assistant, not as a confirmed automated feed.
- Enable a connector only after confirming the exact product, supported export/API/webhook, data fields, timestamp fidelity, rate limits, commercial-use terms, and zero-cost plan. No credentials or cookies should be shared with the dashboard.

## Proposed data flow

Source adapters -> normalized candidate queue -> freshness gate (last 7 days) -> product-intent classifier -> geography classifier -> duplicate check -> admin review (uncertain cases) -> fair assignment -> employee follow-up -> outcome reporting.

A candidate must contain:
- source/platform;
- canonical public post/listing URL and source ID when available;
- original created/published timestamp and the time it was collected;
- source text excerpt needed to explain the match;
- category and intent score with reason;
- city/governorate and confidence (or "unknown");
- duplicate fingerprint;
- review status and assignment history.

Do not infer or enrich private phone numbers, emails, home addresses, or hidden profile data. Keep data minimization and retention rules configurable; delete expired/unneeded records and honor source deletion requests.

## Proposed isolated database tables

- `lead_sources`: connector state, last successful run, health and quota status.
- `lead_candidates`: normalized post/listing evidence, source URL, timestamps, category, confidence, status, dedupe key.
- `lead_assignments`: lead, employee, assignment time, reason, reassignment history.
- `lead_events`: contact/outcome status changes and audit trail.
- `lead_search_runs`: query, source, start/end, counts, errors, and quota use.
- `lead_rules`: keywords, exclusions, geography priorities, freshness days, and assignment policy.

The Leads database must not contain turn/shift records and must not reuse the production D1 binding.

## Fair assignment policy

1. Restrict the candidate pool to active, eligible staff assigned to the relevant territory.
2. Prefer the employee with the lowest open-lead workload.
3. Break ties using the lowest number of leads assigned in the current day, then round-robin order.
4. Apply configurable territory coverage; send unknown/out-of-area candidates to admin review.
5. Enforce a unique dedupe key and a single active assignment per lead.
6. Preserve reassignment history; do not change turn order or turn counters.

## Freshness and reliability

- A run every 3 hours searches only the source's supported recent window, then applies an exact `created_at >= now - 7 days` gate.
- Missing/ambiguous dates are not auto-assigned.
- Recheck URL/source ID before insert; use a unique index for deduplication.
- Do not treat an old post that was newly discovered as a new lead.
- Record connector health and quota exhaustion; a failed source must show "not connected" or "quota exhausted", never a false "zero leads" success.

## Delivery phases

1. **Feasibility and credentials**: validate each source's permitted access and actual zero-cost quota. No secrets are committed.
2. **Isolated ingestion prototype**: implement the Leads Worker, separate D1, normalized schema, test fixtures, freshness/dedupe/classifier tests.
3. **Admin review screen**: show source URL, date, evidence, category, location, score, and approve/reject controls.
4. **Fair assignment**: test load-balancing and territory routing with fake employees/leads.
5. **Dashboard integration**: add a Leads tab in a separate branch, with server-side proxy only; existing production stays untouched until approval.
6. **Pilot**: Dakahlia first, small allowlisted sources, compare precision/false positives before wider rollout.

## Acceptance tests

- A 6-day-old qualifying post can enter review; an 8-day-old post cannot.
- Missing/invalid timestamps cannot be auto-assigned.
- Clothing/dress/fashion/bedding requests are rejected.
- Curtain/upholstery requests with indirect wording can be flagged for review.
- Duplicate URLs/source IDs create one lead only.
- Leads are assigned only within configured territory and balanced by open workload.
- A source outage/quota error is visible and never reported as a successful empty search.
- All tests run against the Leads test database; production turn D1 is never referenced.
