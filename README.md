# Outbound Engine

The cold-email system behind **[Junipr](https://junipr.info)**, an AI phone agent for plumbing companies. It takes a raw lead CSV all the way to replies triaged in Slack, with an AI agent that can answer questions about the pipeline and **propose** actions, and a human who approves every write.

Built and run in production for real campaigns (Supabase + Instantly + Slack + Claude, dashboard on Vercel).

> **Why the commit history is short:** this was developed in a private repo and published here as a clean snapshot. The working history stayed private.

---

## What it does

```
lead CSV ──> import pipeline (Python) ──> Supabase ──> Instantly lead list
                 dedupe, idempotent           ▲              │  (campaigns sent by hand)
                                              │              ▼
                         Instantly webhooks (sent / opened / replied / bounced)
                                              │
                ┌─────────────────────────────┼─────────────────────────────┐
                ▼                             ▼                             ▼
      CRM dashboard (Next.js)        Slack reply alerts           "Junipo" Slack agent
      KPIs, Kanban pipeline,         + Claude-drafted reply,      Claude tool-use loop:
      lead timelines, inbox          Approve / Reject buttons     13 read tools, 10 propose_*
      health, follow-up queue                                     tools, all Approve-gated
```

**1. Import pipeline** (`import/`, `outbound/`): reads any lead CSV (header-matched, aliased columns), dedupes against Supabase (exact email = skip, same domain = logged "soft duplicate"), and pushes new leads into a fresh Instantly lead list. Content-hashed and resumable, so re-running a file never double-inserts or double-pushes.

**2. Webhook backbone** (`dashboard/app/api/webhooks/instantly`): one `all_events` webhook with shared-secret auth (Instantly has no native request signing). Every send, reply, bounce and account error lands in Postgres, and everything else reads from there. Campaign records auto-create the first time an event carries a new campaign id.

**3. CRM dashboard** (`dashboard/`): password-gated Next.js app over the same data. KPI home with a "needs attention" digest, Kanban pipeline by reply stage, per-lead detail with full correspondence and notes, company rollups, lead lists, a 45-day follow-up queue, and an **email-health table** (per-inbox 7d/30d sends, reply rate, bounce rate, pause warnings at 5% bounce) that answers the actual operational question: *which inbox do I pause?*

**4. Slack reply agent**: a reply comes in, gets posted to Slack, and the operator types an instruction in the thread ("book them for Tuesday, keep it short"). Claude drafts the reply in the sender's voice, and nothing goes out until someone clicks **Approve**.

**5. Junipo, the @mention GTM agent** (`dashboard/lib/qa-agent.ts`, `agent-tools.ts`): a multi-turn Claude tool-use loop over a fixed allowlist. It answers pipeline questions directly ("who replied this week?", "which inbox is bouncing?") and can check Cal.com availability. Every write (status changes, notes, pushing a batch, booking or rescheduling meetings, pausing or editing campaigns) is a `propose_*` tool that creates a pending action and an Approve/Reject card. Nothing destructive is reachable from the loop itself.

**6. Daily sync cron** (`api/cron/daily-sync`): writes a daily inbox-health time series and a versioned history of every campaign's settings (a new version only when something actually changed), so "what changed before replies dropped?" is a query, not a memory. A `campaign_postmortems` table records what each campaign taught.

## Design choices

- **Human-in-the-loop by construction, not by prompt.** The agent cannot execute writes; it can only propose them. Approval happens out-of-band in Slack. Campaign sending stays deliberately manual.
- **Idempotent imports.** Content-hashed files, email-level dedupe, and resumable pushes mean a re-run or a crash halfway through is always safe.
- **Docs are not the API.** [`INSTANTLY_API_LEARNINGS.md`](INSTANTLY_API_LEARNINGS.md) and [`AGENT_API_LEARNINGS.md`](AGENT_API_LEARNINGS.md) record every place Instantly, Slack, Cal.com and Vercel behaved differently from their docs: a timezone enum that rejects its own documented examples, an endpoint that silently strips email bodies with a `200 OK`, Slack's `app_mention`/`message` double-fire, and more. Each one was found live and verified.

## Stack

Python (import pipeline) · Next.js + TypeScript (dashboard, webhooks, Slack endpoints) · Supabase Postgres with RLS (13 tables, `db/schema.sql`) · Instantly API v2 · Slack Events + Interactivity · Anthropic Claude (tool use) · Cal.com API v2 · Vercel (hosting + cron)

---

## Setup

```
python -m venv venv
venv\Scripts\activate          # Windows
pip install -r requirements.txt
copy .env.example .env         # then fill in real values
```

Run `db/schema.sql` once in the Supabase SQL editor (SQL Editor -> New query,
paste, run) to create the `leads` and `batches` tables. This project does not
run migrations for you.

## Usage

Drop a CSV into `inbox/`, then:

```
python import/import_batch.py inbox/your-file.csv --dry-run
```

Always run `--dry-run` first on a new file. It does everything for real
*except* the Instantly API write — CSV parsing, dedup, and the Supabase insert
all happen, so you can check the printed summary (rows read, skipped,
duplicates, soft duplicates) before anything gets pushed to Instantly.

Once the dry-run output looks right, run the same command without the flag:

```
python import/import_batch.py inbox/your-file.csv
```

This does **not** re-insert the leads (they're already in Supabase from the
dry run) — it picks up the same batch and does the real Instantly push
(creating the lead list, if it doesn't exist yet, and adding the leads to it).

### Idempotency

Running the exact same file twice, in any combination of flags, never
double-inserts leads or double-pushes a campaign:

- The file's contents are hashed (sha256). If that hash was already fully
  processed (inserted **and** pushed to Instantly), the second run is a no-op
  and says so.
- If a first run only inserted (a `--dry-run`, or a real run that failed
  mid-way), a second run reuses those rows and resumes at the push step
  instead of re-inserting.
- Within Supabase, an exact email match is always skipped on insert (skip +
  log, not an error). A domain match under a *different* email is imported
  anyway and logged as a "soft duplicate" — same company, new contact.

### CSV columns

Columns are matched by header name, case-insensitive, in any order. Extra
columns are ignored (kept in a `raw` JSON blob per lead); missing expected
columns print a warning instead of crashing. `email` is the only required
column — rows without one are skipped and counted, never inserted.

Recognized columns (aliases in `outbound/csv_reader.py`): `email`,
`first_name`, `last_name`, `company`/`shop`, `domain`, `website`, `region`,
`city`, `phone`.

`region` should use the same taxonomy as the outreach tracker
(`Reno-Tahoe`, `Las Vegas`) — it's slugified into the list name. If a file
mixes regions, the list is named `mixed-...`.

## About the Instantly push

This pipeline only creates an Instantly **lead list** and adds the deduped
leads to it (`POST /lead-lists`, then `POST /leads` with `list_id`) — it never
touches campaigns, sending schedules, or any send settings. Everything after
"the list exists in Instantly" (writing the campaign, attaching the list,
sending, scheduling) is done by hand in the Instantly dashboard. Nothing in
`outbound/instantly_client.py` runs during `--dry-run`.
