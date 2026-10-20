-- junipr-outbound-engine schema
-- Run this once in the Supabase SQL editor before the first import.

create extension if not exists pgcrypto;

create table if not exists batches (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  source_file text not null,
  file_hash text not null unique,        -- sha256 of raw CSV bytes -> idempotency key
  region text not null,                  -- e.g. 'reno-tahoe' | 'las-vegas' | 'mixed'
  batch_number int not null,             -- sequential per region
  list_name text not null,               -- {region}-{date}-batch{n} (lists created before
                                          -- 2026-08-15 used the retired junipr-{region}-...
                                          -- prefix and were not renamed retroactively)
  instantly_list_id text,
  instantly_pushed boolean not null default false,
  dry_run boolean not null default true,
  row_count int not null default 0,
  skipped_no_email int not null default 0,
  skipped_exact_duplicate int not null default 0,
  soft_duplicate_count int not null default 0
);

create table if not exists leads (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  email text not null unique,            -- exact-dup guard at the DB level too
  domain text not null,                  -- normalized: lowercase, no www.
  first_name text,
  last_name text,
  company text,
  region text,
  city text,
  phone text,
  website text,
  raw jsonb,                             -- original row, for anything not modeled above
  batch_id uuid not null references batches(id),
  is_soft_duplicate boolean not null default false,  -- domain seen before, email is new
  pushed_to_instantly boolean not null default false,
  instantly_list_id text
);

create index if not exists idx_leads_domain on leads(domain);
create index if not exists idx_leads_batch_id on leads(batch_id);
create index if not exists idx_batches_region on batches(region);

-- Permanent exclusion flag (added 2026-08-25) -- distinct from
-- pushed_to_instantly=false, which just means "not currently pushed" and
-- would let a future import silently re-push the same row. This means
-- "never push this again," e.g. scraper-junk (a business's vendor/support
-- addresses picked up instead of their real contact) or a future real
-- unsubscribe/do-not-contact request.
alter table leads add column if not exists do_not_contact boolean not null default false;
alter table leads add column if not exists do_not_contact_reason text;

-- ---------------------------------------------------------------------------
-- Phase 1: reply-tracking / webhook backbone (added 2026-08-15)
-- ---------------------------------------------------------------------------

alter table leads add column if not exists reply_status text not null default 'none';
-- none | interested | neutral | not_interested | meeting_booked | meeting_completed |
-- closed | out_of_office | wrong_person | bounced | unsubscribed
alter table leads add column if not exists last_reply_at timestamptz;
alter table leads add column if not exists last_reply_text text;
alter table leads add column if not exists last_reply_subject text;
alter table leads add column if not exists emails_sent_count int not null default 0;
alter table leads add column if not exists last_email_sent_at timestamptz;
alter table leads add column if not exists follow_up_count int not null default 0;
alter table leads add column if not exists meeting_booked_at timestamptz;
alter table leads add column if not exists last_event_type text;
alter table leads add column if not exists last_event_at timestamptz;
alter table leads add column if not exists sheets_synced_at timestamptz;  -- used by Phase 3

create index if not exists idx_leads_reply_status on leads(reply_status);
create index if not exists idx_leads_last_email_sent_at on leads(last_email_sent_at);

-- Raw audit log of every Instantly webhook payload received, processed or not.
-- Write-raw-first design: a bug in lead-matching never loses data, it's
-- reprocessable straight from `payload`.
create table if not exists webhook_events (
  id uuid primary key default gen_random_uuid(),
  received_at timestamptz not null default now(),
  event_type text not null,
  lead_email text,
  campaign_id text,
  workspace_id text,
  payload jsonb not null,
  processed boolean not null default false,
  processing_error text,
  matched_lead_id uuid references leads(id)
);

create index if not exists idx_webhook_events_lead_email on webhook_events(lead_email);
create index if not exists idx_webhook_events_event_type on webhook_events(event_type);
create index if not exists idx_webhook_events_processed on webhook_events(processed);

-- Email account health, polled (Instantly doesn't push account-health events).
create table if not exists email_account_health (
  id uuid primary key default gen_random_uuid(),
  synced_at timestamptz not null default now(),
  email text not null,
  warmup_score numeric,
  daily_sent_count int,
  daily_limit int,
  bounce_rate numeric,
  status text,
  raw jsonb
);

create index if not exists idx_email_account_health_email on email_account_health(email);

-- Visibility-only "due for follow-up" view. Nothing writes follow_up_count
-- automatically and nothing acts on this view yet -- that's a deliberately
-- unbuilt future phase (see the internal build log / plan). This is read by the
-- dashboard's follow-up page.
create or replace view leads_due_for_follow_up as
select * from leads
where reply_status = 'none'
  and follow_up_count < 2
  and last_email_sent_at is not null
  and last_email_sent_at < now() - interval '45 days'
  and pushed_to_instantly = true;

-- ---------------------------------------------------------------------------
-- Campaigns as their own tracked entity (added 2026-08-16)
-- ---------------------------------------------------------------------------
-- A "campaign" here is a real Instantly campaign, built and launched by hand
-- in the Instantly dashboard (list creation/push is the pipeline's job;
-- campaign creation/sending stays permanently manual, see the internal build log). This
-- system can't see that creation step happen -- Instantly's webhooks don't
-- fire on campaign creation or launch -- so a campaign row only appears the
-- first time a webhook event carrying its campaign_id arrives (i.e. once it
-- actually starts sending). See dashboard/app/api/webhooks/instantly/route.ts.
create table if not exists campaigns (
  id text primary key,  -- Instantly campaign UUID
  name text,
  status text,
  first_seen_at timestamptz not null default now(),
  last_synced_at timestamptz,
  raw jsonb
);

-- ---------------------------------------------------------------------------
-- Slack reply agent (added 2026-08-16)
-- ---------------------------------------------------------------------------
-- Lets the user reply in a Slack thread under a reply alert and have an
-- agent draft an action (e.g. a reply to send, who to CC) from that
-- instruction. Every action requires explicit approval in Slack before it
-- executes -- nothing here sends anything on its own. See
-- dashboard/app/api/slack/{events,interactions}/route.ts.

-- Small reusable values the user references by name in an instruction
-- (e.g. "use my calendar link") instead of retyping them every time.
create table if not exists shortcuts (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);

-- Maps a Slack message (the alert we posted) back to the lead/email it's
-- about, so a threaded reply can be resolved to context. Posting alerts via
-- the Slack Bot API (chat.postMessage) instead of the Incoming Webhook is
-- what makes this possible -- only the Bot API returns a channel+ts we can
-- record.
create table if not exists slack_threads (
  id uuid primary key default gen_random_uuid(),
  slack_channel text not null,
  slack_thread_ts text not null,
  lead_id uuid references leads(id),
  instantly_email_id text,       -- reply_to_uuid for POST /emails/reply
  instantly_eaccount text,       -- which sending account to reply FROM (required by that endpoint)
  original_subject text,         -- the inbound email's subject, echoed back as "Re: ..." on reply
  created_at timestamptz not null default now(),
  unique (slack_channel, slack_thread_ts)
);

-- One row per user instruction -> proposed action -> approve/reject/execute
-- cycle. action_type is deliberately just "send_reply" for now but the shape
-- is meant to extend to other action types later without a schema change.
create table if not exists agent_actions (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  lead_id uuid references leads(id),
  slack_channel text,
  slack_thread_ts text,
  requested_by_slack_user text,
  instruction text,
  action_type text not null default 'send_reply',
  proposed jsonb not null,
  status text not null default 'pending',  -- pending | approved | rejected | executed | failed
  executed_at timestamptz,
  error text
);

create index if not exists idx_agent_actions_status on agent_actions(status);

-- Added after slack_threads already existed live -- `create table if not
-- exists` above won't add columns to an existing table, so this is the
-- actual migration step. Learned live 2026-08-16: the real reply endpoint
-- (POST /emails/reply, addressed by a reply_to_uuid body field -- NOT
-- /emails/:id/reply, which 404s) also requires `eaccount` (which sending
-- account to reply FROM) and `subject`, neither of which slack_threads
-- captured originally.
alter table slack_threads add column if not exists instantly_eaccount text;
alter table slack_threads add column if not exists original_subject text;

-- ---------------------------------------------------------------------------
-- Lead notes (added 2026-08-16)
-- ---------------------------------------------------------------------------
-- Freeform, append-only notes on a lead -- "call back Tuesday", "mentioned
-- budget concerns", etc. Append-only (not an editable single field) so it
-- reads as a real activity log alongside the webhook-driven timeline, not
-- a single note that silently overwrites what was there before.
create table if not exists lead_notes (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references leads(id),
  note text not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_lead_notes_lead_id on lead_notes(lead_id);

-- ---------------------------------------------------------------------------
-- Q&A agent threads (added 2026-08-16 -- Junipo @mention conversations)
-- ---------------------------------------------------------------------------
-- Tracks conversations Junipo itself started via @mention, so a plain
-- follow-up reply (no re-mention needed) in that thread continues the same
-- conversation instead of being silently ignored -- these threads were
-- never rows in slack_threads, which only ever tracked reply-agent threads
-- started from an Instantly alert. `messages` is a simple JSON array of
-- {role, text} turns (not raw Anthropic tool-use blocks -- just enough for
-- the model to remember what was already asked/answered), capped at the
-- last 20 turns per call in qa-agent.ts to keep the prompt bounded.
create table if not exists qa_threads (
  id uuid primary key default gen_random_uuid(),
  slack_channel text not null,
  slack_thread_ts text not null,
  messages jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (slack_channel, slack_thread_ts)
);

create index if not exists idx_qa_threads_channel_thread on qa_threads(slack_channel, slack_thread_ts);

-- ---------------------------------------------------------------------------
-- Row-Level Security (added 2026-08-18)
-- ---------------------------------------------------------------------------
-- The dashboard/pipeline only ever connect using the service-role-equivalent
-- SUPABASE_SECRET_KEY, server-side -- no anon/publishable key has ever been
-- generated into this codebase, so no policies are needed here (the
-- service-role key bypasses RLS regardless of what policies exist). This
-- just closes Supabase's flagged "table publicly accessible" gap for good,
-- in case an anon key is ever introduced later.
alter table batches enable row level security;
alter table leads enable row level security;
alter table webhook_events enable row level security;
alter table email_account_health enable row level security;
alter table campaigns enable row level security;
alter table shortcuts enable row level security;
alter table slack_threads enable row level security;
alter table agent_actions enable row level security;
alter table lead_notes enable row level security;
alter table qa_threads enable row level security;

-- ---------------------------------------------------------------------------
-- Outreach system of record (added 2026-08-19)
-- ---------------------------------------------------------------------------
-- Health-over-time, campaign/copy versioning, and a structured activity log
-- -- see the internal build log's 2026-08-19 entry for the full rationale. Populated by
-- the daily Vercel Cron job (dashboard/app/api/cron/daily-sync/route.ts),
-- not by hand -- the whole point is to stop depending on someone remembering
-- to run a script (see the email_account_health gap that predates this).

-- One row per detected change to a campaign (copy, schedule, accounts,
-- daily_limit, etc.), not one row per day -- the daily sync only inserts a
-- new row when the fetched campaign JSON actually differs from the last
-- stored version, so this stays a real change history, not noise.
create table if not exists campaign_versions (
  id uuid primary key default gen_random_uuid(),
  campaign_id text not null references campaigns(id),
  captured_at timestamptz not null default now(),
  trigger text not null,   -- 'created' | 'daily_sync' | 'manual'
  raw jsonb not null,      -- full Instantly campaign object at this moment
  note text
);

create index if not exists idx_campaign_versions_campaign_id on campaign_versions(campaign_id, captured_at desc);

alter table campaign_versions enable row level security;

-- Structured version of what the internal campaign log already narrates by hand --
-- lets the dashboard correlate "health/performance changed" against "what
-- operational action happened right before it" instead of eyeballing dates
-- against a markdown file. the internal campaign log keeps its own narrative role
-- (decisions/why); this is the queryable, structured counterpart.
create table if not exists ops_log (
  id uuid primary key default gen_random_uuid(),
  occurred_at timestamptz not null default now(),
  category text not null,   -- account | campaign | domain | security | schema | other
  summary text not null,
  detail text,
  related_campaign_id text,
  related_account_email text
);

create index if not exists idx_ops_log_occurred_at on ops_log(occurred_at desc);

alter table ops_log enable row level security;

-- One row per completed (or postmortem-written) campaign -- the actual
-- "analytical knowledge base" the operator asked for on 2026-08-26: structured,
-- comparable metrics + findings across campaigns, not just narrative in
-- the internal campaign log (which keeps the full color/reasoning; this is the
-- queryable summary of it). Written by hand at postmortem time, not
-- auto-populated -- a postmortem is a judgment call, not a metric sync.
create table if not exists campaign_postmortems (
  id uuid primary key default gen_random_uuid(),
  campaign_id text references campaigns(id),
  campaign_name text,
  written_at timestamptz not null default now(),
  leads_contacted int,
  emails_sent int,
  bounce_rate numeric,
  reply_count int,
  genuine_reply_count int,
  meetings_booked int,
  what_went_right text,
  what_went_wrong text,
  hypotheses text,
  recommendations text
);

create index if not exists idx_campaign_postmortems_campaign_id on campaign_postmortems(campaign_id);

alter table campaign_postmortems enable row level security;
