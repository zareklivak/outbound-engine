# Junipo agent — API/platform learnings from building it

Same purpose as `INSTANTLY_API_LEARNINGS.md`, for everything else Junipo
touches: Slack's Events/Interactivity APIs, Cal.com API v2, the Anthropic
tool-use loop pattern, and Vercel deploy behavior. Read this before
extending Junipo's tools or debugging why something it does doesn't match
what the docs say. Built from real requests/responses on 2026-08-16.

## Vercel: environment variable changes do NOT trigger a redeploy

Editing an env var in the Vercel dashboard only takes effect on the
**next** deployment — the currently-running one keeps whatever was set
when it was last built. Confirmed live 2026-08-16: fixed `CAL_USERNAME`/
`CAL_EVENT_TYPE_SLUG` in Vercel, tested immediately, got the exact same
stale error as before the fix. A direct `curl` of Cal.com's API with the
corrected values worked instantly, proving the values themselves were
right and it was purely a stale-deployment problem. **Fix: after any env
var change, trigger a real redeploy** (`git commit --allow-empty` + push
is the fastest reliable way, since it doesn't depend on remembering to
click "Redeploy" in the Vercel UI) before concluding a fix didn't work.
Worth checking this **first** whenever a config change "doesn't take" —
cheaper than re-debugging the actual values.

## Slack: mrkdwn is not Markdown

Slack's `text`/block `mrkdwn` fields do **not** render GitHub-style
double-asterisk bold (`**like this**`) — it shows up as literal stars.
Slack's own syntax is single-asterisk bold (`*like this*`), single-
underscore italics (`_like this_`), and `<url|link text>` for links, not
`[text](url)`. An LLM generating Slack messages needs this spelled out
explicitly in its system prompt (see `qa-agent.ts`'s formatting section) —
it will default to standard Markdown otherwise, confirmed live in
Junipo's first real test (literal `**Pipeline:**` in the Slack message).

## Slack Events API: `app_mention` and `message` can both fire for the same text

Mentioning the bot inside an existing thread fires **both** an
`app_mention` event and a `message` event carrying the same text. If two
separate handlers each react to their own event type without knowing
about the other, the same instruction gets processed twice. Fix used here:
a `SLACK_BOT_USER_ID` env var (fetched once via `POST /api/auth.test` with
the bot token, take the `user_id` field) lets the `message` branch detect
and skip anything that also matches `<@${SLACK_BOT_USER_ID}>`, since the
`app_mention` branch already handled it.

## Slack Events API: threads the bot itself starts aren't automatically "known"

Slack has no concept of "a conversation Junipo is tracking" — that's
entirely on us to record. A thread `app_mention` starts is just a normal
thread; a plain follow-up reply in it (no re-mention) arrives as an
ordinary `message` event indistinguishable from a reply to anything else,
unless something recorded that `(channel, thread_ts)` pair somewhere first
render it recognizable. This bit us live: follow-ups to Junipo's own
clarifying questions were silently dropped for a full round of testing
before `qa_threads` (see `db/schema.sql`) was added specifically to track
this. **Lesson generalizes**: any new place Junipo starts a thread needs
its own "is this thread mine" tracking if a plain reply should be able to
continue it — Slack won't tell you.

## Anthropic tool-use loop pattern (first one in this codebase)

`dashboard/lib/qa-agent.ts` is the first multi-turn tool-calling loop
here — `dashboard/lib/anthropic.ts`'s `draftReplyAction()` predates it and
is single-shot JSON-schema-constrained generation, a different mechanism
entirely (`output_config: { format: { type: "json_schema" } }`, no
`tools` param). For tool-use: pass `tools: Anthropic.Tool[]`, check
`response.stop_reason === "tool_use"`, push the assistant's full
`response.content` back into `messages` before appending a `user` message
whose `content` is an array of `{ type: "tool_result", tool_use_id,
content, is_error? }` blocks (`tool_use_id` must match the corresponding
`tool_use` block's `id`) — loop until `stop_reason` is something else. A
failed tool call should become `is_error: true` in the `tool_result`, fed
back to the model to react to, not a thrown exception that kills the whole
request. Always cap iterations (`MAX_ITERATIONS = 6` here) — nothing stops
a model from calling tools indefinitely otherwise.

## Cal.com API v2

Docs are at `cal.com/docs/api-reference/v2/*`. Confirmed live 2026-08-16
(the `GET /v2/slots` call specifically; `POST /v2/bookings` and its
reschedule/cancel siblings are confirmed against docs only as of this
writing, not yet exercised by a real booking — verify the same way before
trusting them blindly).

- **Auth**: `Authorization: Bearer <api key>`, generated per-account under
  Settings → Developer → API Keys. Junipo's key is scoped to the
  `hello@junipr.info` Cal.com account specifically, not any personal one.
- **`cal-api-version` header is required and versioned per-endpoint, not
  globally.** Confirmed different values across endpoints actually in use:
  `GET /v2/slots` → `2024-09-04`; `POST /v2/bookings`,
  `POST /v2/bookings/{uid}/reschedule`, `POST /v2/bookings/{uid}/cancel` →
  `2026-02-25`; `GET /v2/bookings` (list) → `2026-05-01`. Sending the wrong
  (or no) version for a given endpoint silently defaults to an older
  version of that endpoint per Cal.com's own docs — don't assume one
  constant works everywhere.
- **The username in API calls is the Cal.com *username*, not the account's
  email.** `hello@junipr.info` logs into a Cal.com account whose actual
  username (visible in Links → event type URLs, `cal.com/<username>/...`)
  is `junipr` — that's the value `CAL_USERNAME`/`eventTypeSlug` calls need,
  confirmed by checking the account's own Links page live after an
  "Event Type not found" error traced back to a username/slug mismatch.
  The event type slug is similarly whatever's shown in that URL (`30min`
  for the existing "Junipr Intro Chat" event, matching the pre-existing
  `calendar_link` shortcut `cal.com/junipr/30min`), not a display name.
- **`GET /v2/slots` response** is `{ data: { "<date>": [{ start: "<ISO
  with offset>" }, ...] }, status: "success" }`, keyed by date string, not
  a flat array.
- **`POST /v2/bookings` response**'s booking id comes back as `data.uid`
  (confirmed against docs; `lib/cal.ts` also falls back to a top-level
  `uid` defensively in case the shape differs from what's documented —
  re-verify against a real response the first time this actually runs).
