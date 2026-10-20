# Instantly API v2 — learnings from building against it

Read this before touching campaign creation/activation, webhook registration,
or anything that behaves unexpectedly against Instantly's API. Their public
docs (developer.instantly.ai) are often wrong or incomplete in ways that only
show up when you actually call the endpoint — this file is the corrected
version, built from real requests/responses on 2026-08-15/16. Update it
whenever you hit another gap between what the docs say and what actually
happens.

## Campaign creation (`POST /api/v2/campaigns`)

- **`campaign_schedule.schedules[].timezone` is NOT full IANA format**,
  despite the docs' own example showing `America/New_York` and listing
  `Europe/London`, `Asia/Tokyo` etc. as valid. Both `America/New_York` and
  `Europe/London` were rejected live with `"timezone must be equal to one of
  the allowed values"`. The only format that actually worked was the
  `Etc/GMT±N` offset style (e.g. `Etc/GMT+12`). **Lesson: don't trust a
  documented enum's example values — if a create call 400s on an enum field,
  try the `Etc/GMT±N` form before troubleshooting anything else.**

- **Body content can be silently stripped with no error.** A body using
  self-closing `<br/>` tags combined with an em dash (`--`) in the sequence
  step text came back from the create call with the entire text content
  gone — only `<br /><br /><br /><br />` survived, no error, `200 OK`. This
  is silent data loss: the campaign creates successfully, looks fine in the
  response's top-level fields, and would have sent an essentially blank
  email if not caught. **Fix: use `<p>...</p>` tags for paragraphs instead
  of `<br/>`. Lesson: after ANY create/update of a campaign's sequence body,
  `GET` the campaign back and diff the returned `body` string against what
  you sent, every time, before activating. Never trust the create/update
  response's echo alone if you didn't verify byte-for-byte — check twice.**

- **Leads can be added directly to a campaign** via `POST /leads` with a
  `campaign` field (UUID) instead of `list_id` — Instantly supports both.
  **This bypasses our Supabase pipeline entirely.** A lead added this way
  has no row in our `leads` table, so webhook events about it arrive with
  `lead_email` set but never match anything (`matched_lead_id` stays null) —
  it won't show up on the dashboard, Pipeline, or Leads pages until manually
  backfilled. **For any real campaign: only ever add leads via lists this
  pipeline created (`import_batch.py` → already in Supabase). Never add a
  lead straight to a campaign via the API without also inserting a matching
  Supabase `leads` row, or the dashboard silently won't know it exists.**

## Activating / pausing a campaign

- The docs (and the endpoint index derived from `llms.txt`) list these as
  **`PATCH`**. In practice:
  - **Activate is `POST /api/v2/campaigns/:id/activate`** — `PATCH` 400s.
  - **Pause is `POST /api/v2/campaigns/:id/pause`** — there is no `/stop`
    endpoint despite it being listed in the resource index; `POST .../stop`
    404s.
- **Any endpoint that expects no request body 400s if `Content-Type:
  application/json` is sent with an empty body** (`FST_ERR_CTP_EMPTY_JSON_BODY`),
  and passing `json={}` explicitly instead 400s differently (`body must be
  null`). This bit both webhook deletion and campaign activation. **Fix: for
  a truly bodyless call, use a plain `requests.post(url, headers=...)` with
  no `Content-Type` header at all, not the shared session (which sets
  `Content-Type: application/json` on every request by default) and not an
  empty-dict body.**

## Replying to an email (`POST /api/v2/emails/reply`)

- **Not `POST /emails/:id/reply`.** Both the docs' resource-index page and
  the endpoint reference 404 or don't exist for that path — confirmed live,
  `Route POST:/api/v2/emails/{id}/reply not found`. The real endpoint is
  **`POST /api/v2/emails/reply`** (no id in the path at all), addressing the
  thread via a body field instead: **`reply_to_uuid`** (the `id` of the
  email you're replying to). `llms.txt`'s prose actually mentioned this
  field ("specify the `reyply_to_uuid` field" — sic, typo in their own
  docs) but not the path/method, and every other source (reference page,
  OpenAPI fetch) failed to surface it. Found by brute-force: POST an empty
  body and read the Fastify validator's own `must have required property
  'X'` errors, one field at a time, until it 200s. **Lesson: when docs
  fail entirely, probing the live validator's error messages is faster and
  more reliable than more doc-fetch attempts — Instantly's Fastify backend
  names the exact missing field every time.**
- **Full required body** (all confirmed by successive validator errors,
  then a real 200): `reply_to_uuid` (the email being replied to), `eaccount`
  (which of your sending accounts to reply FROM — get it from the
  triggering webhook event's `email_account` field, not from the original
  email's `eaccount`, which is who it was *sent to*, not from), `subject`,
  `body: { html }`.
- **`cc_address_email_list` is a comma-separated STRING, not an array** —
  confirmed from the live response echo (`"cc_address_email_list":""` for
  an empty case). Every other Instantly endpoint in this codebase that
  takes recipient-ish lists uses different shapes; don't assume this one
  matches them. `.join(",")` an array before sending.
- **This endpoint has no dry-run — a `200` is a real send.** Confirmed live
  2026-08-16: a body with the literal text "test" was accepted and actually
  delivered to the lead's real inbox. There is no test/preview mode for
  this one (contrast `POST /emails/test`, which is a *different*, actually
  dry endpoint). Never probe this endpoint's shape with placeholder content
  you wouldn't want a real person to receive.

## Webhooks (`POST /api/v2/webhooks`)

- One webhook registration = **one `event_type`** (or the literal string
  `"all_events"`), not a list. To subscribe to a curated set of events you'd
  need one webhook registration per event type; we chose `all_events` for
  simplicity instead (see `outbound/register_webhook.py`).
- **No built-in request-signing scheme.** Verification relies on a shared
  secret set via the webhook's own `headers` field (custom HTTP headers
  Instantly attaches to every delivery) — see
  `dashboard/app/api/webhooks/instantly/route.ts`.
- **The "send test event" button/endpoint (`POST /webhooks/:id/test`) does
  NOT include the custom `headers` you configured** — a test call comes back
  `401` from our own receiver even though the webhook is correctly
  configured and real event deliveries do carry the header. Don't debug a
  401-on-test as if it were a registration problem; verify by curling your
  receiver directly with the header instead (see commit history around
  2026-08-16 for exactly this).
- Not every event type is in the documented list — `campaign_completed_for_
  lead_without_reply` arrived live and isn't in the webhook-events guide's
  enumerated list. The receiver doesn't need an exhaustive list to be safe:
  it logs every event's raw payload unconditionally regardless of whether
  the type is one we specifically map to a `reply_status`.

## Email account health (`/accounts/*`)

- `/accounts/warmup-analytics` and `/accounts/daily-analytics` both 404
  with no query parameters, and their required params aren't documented
  anywhere findable. **Not currently used.** The one signal that actually
  matters — `stat_warmup_score` — is already present on the plain `GET
  /accounts` list response per-account, along with `status`, `warmup_status`,
  `daily_limit`. Use that instead of chasing the analytics endpoints.

## Deliverability (observed, not yet root-caused)

- A test send from `a sending inbox` (6+ weeks warmed, 99-100%
  warmup score, active tracking domain) landed in the **Gmail spam/junk**
  folder for `wspybusiness@gmail.com`. One test send landing in spam is not
  strong evidence of a warmup/reputation problem by itself — more likely
  contributors for *this specific* send:
  - Subject/body were unusually jargon-heavy and self-referential ("pipeline
    test", "webhook", "Supabase", "dashboard") — reads as automated/technical
    rather than a normal business email, which is a real content-based spam
    signal independent of sender reputation.
  - It was a single, isolated, instantly-sent (`delay: 0`, always-on
    schedule) email with zero prior relationship between the sending domain
    and that specific recipient inbox — Gmail's per-recipient filtering
    weighs this heavily regardless of domain-level reputation.
  - `open_tracking` was off (actually good for deliverability, ruling that
    out as the cause).
  - **Not yet checked**: the actual received message's "Show original" in
    Gmail (SPF/DKIM/DMARC pass/fail, spam score if shown), and Instantly's
    own `/inbox-placement-analytics` endpoint, which is built exactly for
    this diagnosis and wasn't used here.
  - **Before drawing conclusions from this**: write real, conversational
    campaign copy (not test/debug language) and check inbox placement
    properly via Instantly's placement-test tooling rather than one-off
    personal sends, which aren't a representative sample.

## Diagnosing "why isn't my campaign sending" — use the dedicated endpoint, don't guess from campaign fields

`GET /api/v2/campaigns/{id}/sending-status` (optionally `?with_ai_summary=true`)
is the real diagnostic tool for this — found via `developer.instantly.ai`'s
`llms.txt` index, not obvious from the campaign object itself. Returns a
`diagnostics` block (accounts_summary, campaign_daily_limit, schedule_status,
follow_ups_waiting, leads_status, etc.) plus a `summary` with a `status` code
(`healthy`, `campaign_paused`, `daily_limit_met`, `account_daily_limit_met`,
`all_accounts_unhealthy`, `no_accounts_available`, etc.) and a plain-English
`status_message`/`ai_summary`. Use this **first** instead of inferring health
from `campaign.status` (which is just active/paused) or `campaign.email_list`
(which only shows what's *assigned*, not what's actually *connected/available
to send right now*) — confirmed live 2026-08-16: a campaign showed
`email_list` with all 5 accounts and `status: 1` (active), all 5 accounts
individually showed `status: 1` with no error flags via `GET /accounts/{email}`,
yet the sending-status endpoint reported `total_connected: 0` /
`no_accounts_available` — a real disconnect between "assigned to the
campaign" and "available to send" that's invisible from any other field
checked. Root cause not identified from the API alone (all per-account
health signals looked clean); this needed the dedicated endpoint to even
surface as a problem, and needs an in-dashboard look (or a support ticket)
to actually resolve.

- Two other useful new fields, only visible on `GET /accounts/{email}`, not
  the plain list endpoint's usual fields: `enable_slow_ramp` (a second,
  Instantly-internal ramp mechanism separate from the `daily_limit` field we
  set manually — worth knowing this exists before assuming `daily_limit` is
  the only throttle in play) and `sending_gap` (minutes required between two
  sends from the same account — was `10` here, which combined with a short
  burst window explains why an early flurry of sends looked "capped early"
  even with daily volume nowhere near the limit).
- `GET /campaigns/analytics/overview?campaign_id=...` does **not** appear to
  filter by `campaign_id` despite accepting the param — it returned reply/
  opportunity counts (`reply_count: 2`, `total_interested: 1`,
  `total_opportunity_value: 1000`) that traced back to a **different,
  already-deleted** campaign (confirmed deleted — direct `GET` on that id
  404s, and it's absent from `GET /campaigns`). The properly-scoped
  `GET /campaigns/analytics?id=...` (note: `id`, not `campaign_id`) correctly
  filtered and matched our own webhook-derived counts. Use `analytics?id=`,
  not `analytics/overview?campaign_id=`, when you need numbers for one
  specific campaign.

## `POST /leads/list`'s `campaign_id` filter is also leaky — same bug class as `analytics/overview`

Confirmed live 2026-08-17: searching `leads/list` with `{"campaign_id": X}`
returned leads whose own `campaign` field was `null` and `list_id` pointed
at a completely different, unrelated lead list — inflating a genuine
165-lead campaign to an apparent 218 with "53 duplicates" that weren't
real. **Don't trust the `campaign_id` param's filtering** — pull the page(s)
of results and filter client-side on each item's own `campaign` field
instead (`item["campaign"] == campaign_id`). The leak seems tied to stale
records still holding a `list_id` from before they were (re-)added
elsewhere; deleting the stale lead list (`DELETE /lead-lists/{id}`) made
the leak disappear on the next search, consistent with that theory but not
confirmed as the actual mechanism.

## `DELETE /campaigns/{id}` reported an HTTP error via `requests` while actually succeeding

`resp.raise_for_status()` raised on a delete call; a direct `curl` retry of
the *same* delete returned `200` with a full campaign body (Instantly
appears to return the deleted object even on a repeat/idempotent delete of
an already-gone resource); a subsequent `GET` on that id then 404'd,
confirming the original delete really did go through despite the client-side
exception. If a delete call throws, **verify with a `GET` before assuming
it failed and retrying** — a retry-on-error loop here could have looked fine
but masked a real double-delete or a misleading error surfaced to the user.

## Campaign creation: `campaign_schedule.schedules[].timezone` enum has no Pacific (or several other common US) zones

Verified against the full OpenAPI spec (`grep`'d every `America/*` value) —
no `America/Los_Angeles`, `America/Denver`, `America/Phoenix`, or
`America/New_York` exist in the allowed enum at all. It's a short, oddly-
curated list of representative-but-uncommon city names per UTC offset
(e.g. `America/Detroit` for Eastern, `America/Boise` for Mountain). For
Pacific-timezone leads (Nevada, California, etc.), the practical fix is
picking a valid zone in the same *current* UTC offset and DST schedule —
`America/Detroit` (Eastern) is a constant 3 hours ahead of Pacific
year-round (both observe US DST on the same dates), so shift intended
Pacific hours by +3h and use that zone instead of guessing at an unlisted
name. Multiple `schedules[]` entries in one `campaign_schedule` **are**
supported (confirmed by successfully creating a campaign with a separate
weekday-hours block and an all-day weekend block, same timezone, different
`days`/`timing` per entry) — useful for "business hours on weekdays, wide
open on weekends" without needing two campaigns.

## `DELETE /leads/{id}` has the same empty-body Content-Type gotcha as activate/pause/webhook-delete

Confirmed live 2026-08-25 removing 11 scraper-junk leads (a hardware store's
vendor/manufacturer support addresses that had been mistakenly scraped into
a "nevada plumbers" CSV — see the internal campaign log). `client._session.delete(url)`
400'd with `FST_ERR_CTP_EMPTY_JSON_BODY`, same root cause documented above
under "Activating / pausing a campaign" — the shared `requests.Session` sets
`Content-Type: application/json` on every request by default, and Instantly's
Fastify backend rejects that combined with an empty body on any bodyless
endpoint. Fix: `requests.delete(url, headers={"Authorization": ...})` with no
`Content-Type` header at all. All 11 came back `200`, then independently
verified `404` on a follow-up `GET` for each id — don't trust the delete
response alone (see the `DELETE /campaigns/{id}` entry below for why).
`outbound/instantly_client.py`'s `delete_campaign()` had this same latent bug
(only surfaced because of the response-vs-actual-success ambiguity in that
entry) — fixed in the same pass as adding `delete_lead()`/`find_lead_by_email()`.

## `PATCH /campaigns/{id}` — partial update confirmed working (verified 2026-08-27)

Built out to support Junipo's new campaign pause/activate/delete/edit
capabilities (see the internal build log's 2026-08-27 entry). Tested against a
disposable throwaway campaign, never the live one: `PATCH` with a partial
body (`{"daily_limit": 7}`) returned `200` and, confirmed via a follow-up
`GET` (not just the echoed response), correctly updated only that field --
the rest of the campaign object (schedule, sequences, name) was untouched.
`llms.txt`'s endpoint index lists `PATCH /campaigns/:id` for this, which
turned out accurate this time -- but the same index also lists a `/stop`
endpoint that's confirmed wrong elsewhere in this doc, so this was verified
live rather than trusted on the index's say-so alone.

Creating a disposable test campaign for this needed a valid
`campaign_schedule.schedules[].timezone` -- `Etc/GMT+7` (the form
documented as working elsewhere in this file) was rejected live
(`"timezone must be equal to one of the allowed values"`); reused
`America/Detroit` (already confirmed valid, used by the real campaign)
instead and it worked immediately. Worth noting the `Etc/GMT±N` form isn't
universally accepted despite being documented as the fix for the
`America/New_York`-style rejection -- when in doubt, reuse an
already-confirmed-valid zone rather than constructing a new offset string.

## Live platform incident (2026-08-27): writes accepted with `200`, records never actually exist

Observed while setting up the Utah campaign, using the exact same
code/payload shapes already proven working on 8/17: **`POST /lead-lists`
and `POST /leads` (via `add_lead_to_campaign`) both returned success**
(`200`, real-looking response bodies with ids) **but the created records
were never actually queryable afterward**:
- A freshly created lead list appeared in `GET /lead-lists` (the list-all
  endpoint) but `GET /lead-lists/{id}` (direct fetch) returned `404`, and
  `POST /leads` against that list's id returned `403 Access Denied: No
  access to this list` — reproduced on a second, completely fresh test
  list, ruling out anything specific to the first one.
- Pivoted to adding leads directly to the campaign (`campaign` field
  instead of `list_id` — the exact method that worked cleanly for the
  Nevada rebuild on 8/17). All 112 calls returned success with no
  exception, but a follow-up `search` for 5 of them (a known-good search
  for an existing lead worked fine as a control) found **zero** of the
  newly "added" leads. A retry of the same call for one of them then
  returned a raw `500 Internal Server Error`.

**This is not a bug in this codebase's request shapes or logic** — the
same code paths, same payload structure, worked perfectly for the Nevada
campaign weeks earlier. This looks like a live write-then-read consistency
incident on Instantly's own backend, affecting both lead-list and
direct-to-campaign lead creation simultaneously. **Lesson: when a
create-type call succeeds but a follow-up read of the same resource comes
back empty/missing, don't assume the create request was malformed —
verify against a known-good control (search for something that definitely
already exists) before concluding it's our own payload's fault.** If this
recurs, the fix is almost certainly "wait and retry later," not further
payload debugging.

## `POST /campaigns` — full working payload shape (verified 2026-08-17)

Confirmed default `status` on creation is **`0` (Draft)** — a created
campaign never auto-launches; a separate activate/resume endpoint exists
and this codebase deliberately never calls it (see
`outbound/instantly_client.py`'s `create_campaign()` docstring). `POST
/leads` with a `campaign` field (instead of `list_id`) adds a lead straight
into a campaign with no list needed at all — `skip_if_in_campaign: true`
guards re-adds. Both endpoints matched their documented schemas exactly on
first try, no surprises — noting this so future-me doesn't assume every
Instantly endpoint is unreliable; several are fine, just the analytics-ish
ones have been the repeat offenders so far.
