import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase";
import { fetchCampaign } from "@/lib/instantly";
import { buildSlackAlert, postToSlack, postMessageViaBot } from "@/lib/slack";
import { recordSlackThread } from "@/lib/agent-db";

// Receives Instantly webhook events, logs the raw payload unconditionally,
// then best-effort updates the matching lead's rollup columns.
//
// Instantly's v2 webhook API has no built-in request-signing scheme (checked
// against their docs 2026-08-15) -- verification instead relies on a shared
// secret we set ourselves in the custom `headers` field at webhook
// registration time (see outbound/register_webhook.py) and check for here.
//
// Event-type reference: https://developer.instantly.ai/guides/webhook-events.md
// Reply events carry: reply_text_snippet, reply_subject, reply_text, reply_html.
// All events carry: timestamp, event type, workspace uuid, campaign id, lead_email.

const REPLY_STATUS_BY_EVENT: Record<string, string> = {
  lead_interested: "interested",
  lead_neutral: "neutral",
  lead_not_interested: "not_interested",
  lead_meeting_booked: "meeting_booked",
  lead_meeting_completed: "meeting_completed",
  lead_closed: "closed",
  lead_out_of_office: "out_of_office",
  lead_wrong_person: "wrong_person",
  email_bounced: "bounced",
  lead_unsubscribed: "unsubscribed",
};

// Events that should also ping Slack. Widened 2026-08-27 -- the original
// list only covered reply_received/lead_interested/lead_meeting_booked/
// email_bounced/account_error, silently missing every other classification
// outcome (lead_not_interested, lead_neutral, lead_closed, lead_wrong_person,
// lead_unsubscribed, auto_reply_received) -- found auditing why a real
// "not interested" reply produced no alert.
const SLACK_ALERT_EVENTS = new Set([
  "reply_received",
  "auto_reply_received",
  "lead_interested",
  "lead_neutral",
  "lead_not_interested",
  "lead_meeting_booked",
  "lead_meeting_completed",
  "lead_closed",
  "lead_out_of_office",
  "lead_wrong_person",
  "lead_unsubscribed",
  "email_bounced",
  "account_error",
]);

function firstString(payload: any, keys: string[]): string | null {
  for (const key of keys) {
    const value = payload?.[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return null;
}

export async function POST(req: NextRequest) {
  const expectedSecret = process.env.INSTANTLY_WEBHOOK_SECRET;
  if (expectedSecret) {
    const provided = req.headers.get("x-instantly-webhook-secret");
    if (provided !== expectedSecret) {
      return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    }
  }

  let payload: any;
  try {
    payload = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }

  const eventType = firstString(payload, ["event_type", "event", "type"]) ?? "unknown";
  const leadEmail = firstString(payload, ["lead_email", "email"]);
  const campaignId = firstString(payload, ["campaign_id", "campaign"]);
  const workspaceId = firstString(payload, ["workspace_id", "workspace", "organization"]);
  // Needed to route a Slack-drafted reply back to the right message thread
  // (see outbound instantly docs: "email_sent... plus email_id for reply
  // routing" -- reply-ish events appear to carry it too, unconfirmed which
  // event types reliably include it; captured generically whenever present).
  const emailId = firstString(payload, ["email_id"]);
  // Also needed to reply: which sending account to reply FROM, and the
  // inbound subject (echoed back as "Re: ..." on POST /emails/reply).
  const emailAccount = firstString(payload, ["email_account"]);
  const emailSubject = firstString(payload, ["reply_subject", "email_subject"]);

  const supabase = getSupabaseAdmin();

  // 1. Always log the raw payload first -- this must never fail silently.
  const { data: eventRow, error: insertError } = await supabase
    .from("webhook_events")
    .insert({
      event_type: eventType,
      lead_email: leadEmail,
      campaign_id: campaignId,
      workspace_id: workspaceId,
      payload,
    })
    .select()
    .single();

  if (insertError) {
    console.error("failed to log webhook_events row", insertError);
    return NextResponse.json({ error: "log failed" }, { status: 500 });
  }

  // 2. Best-effort: update the matching lead's rollup columns.
  let matchedLeadId: string | null = null;
  let matchedLeadCompany: string | null = null;
  let processingError: string | null = null;

  if (leadEmail) {
    try {
      const nowIso = new Date().toISOString();
      const update: Record<string, unknown> = {
        last_event_type: eventType,
        last_event_at: nowIso,
      };

      if (eventType === "email_sent") {
        update.last_email_sent_at = nowIso;
      }

      if (eventType === "reply_received" || eventType === "auto_reply_received") {
        update.last_reply_at = nowIso;
        update.last_reply_text = firstString(payload, ["reply_text"]);
        update.last_reply_subject = firstString(payload, ["reply_subject"]);
      }

      if (eventType === "lead_meeting_booked") {
        update.meeting_booked_at = nowIso;
      }

      const mappedStatus = REPLY_STATUS_BY_EVENT[eventType];
      if (mappedStatus) {
        update.reply_status = mappedStatus;
      }

      // email_sent needs an increment, not a flat set -- read the current
      // count first. Fine at this volume; revisit with a Postgres function
      // if concurrent email_sent events for the same lead ever race.
      if (eventType === "email_sent") {
        const { data: existing } = await supabase
          .from("leads")
          .select("emails_sent_count")
          .eq("email", leadEmail)
          .maybeSingle();
        update.emails_sent_count = (existing?.emails_sent_count ?? 0) + 1;
      }

      // A raw reply doesn't itself carry a stage -- Instantly classifies
      // interest (lead_interested/neutral/not_interested) as a SEPARATE,
      // possibly-delayed event. Observed live 2026-08-16: a real reply
      // landed with reply_status left at "none" because no classification
      // event had fired yet, which silently hid it from the Pipeline board.
      // Bump to "neutral" immediately on any reply so it's visible right
      // away; a later classification event overwrites this properly. Only
      // applies coming FROM "none" so it never downgrades an
      // already-classified lead that replies again.
      if (
        (eventType === "reply_received" || eventType === "auto_reply_received") &&
        !mappedStatus
      ) {
        const { data: existing } = await supabase
          .from("leads")
          .select("reply_status")
          .eq("email", leadEmail)
          .maybeSingle();
        if ((existing?.reply_status ?? "none") === "none") {
          update.reply_status = "neutral";
        }
      }

      const { data: leadRow, error: updateError } = await supabase
        .from("leads")
        .update(update)
        .eq("email", leadEmail)
        .select("id, company")
        .maybeSingle();

      if (updateError) {
        processingError = updateError.message;
      } else if (leadRow) {
        matchedLeadId = leadRow.id;
        matchedLeadCompany = leadRow.company;
      }
    } catch (err: any) {
      processingError = err?.message ?? String(err);
    }
  }

  await supabase
    .from("webhook_events")
    .update({
      processed: processingError === null,
      processing_error: processingError,
      matched_lead_id: matchedLeadId,
    })
    .eq("id", eventRow.id);

  // 2b. First sighting of a campaign_id -> record it as a real Campaign.
  // Instantly never tells us when a campaign is created or launched (no
  // webhook event for that) -- this is the earliest point we can know one
  // exists at all: the first webhook event it produces, which only happens
  // once it's actually sending. Best-effort, never blocks the response.
  let campaignName: string | null = null;
  if (campaignId) {
    try {
      const { data: existing } = await supabase
        .from("campaigns")
        .select("id, name")
        .eq("id", campaignId)
        .maybeSingle();

      if (existing) {
        campaignName = existing.name;
      } else {
        const details = await fetchCampaign(campaignId);
        campaignName = details?.name ?? null;
        await supabase.from("campaigns").insert({
          id: campaignId,
          name: details?.name ?? null,
          status: details?.status ?? null,
          last_synced_at: details ? new Date().toISOString() : null,
          raw: details?.raw ?? null,
        });
      }
    } catch (err) {
      console.error("failed to record campaign", campaignId, err);
    }
  }

  // 3. Slack alert. Two delivery paths:
  // - Bot API (SLACK_BOT_TOKEN + SLACK_CHANNEL_ID): preferred -- returns a
  //   channel+ts we record in slack_threads, which is what lets a reply
  //   under this alert be resolved back to the lead/email (see
  //   app/api/slack/events/route.ts). Required for the reply-and-act flow.
  // - Incoming Webhook (SLACK_WEBHOOK_URL): simpler one-way alerts only, no
  //   threading possible (Slack's Incoming Webhook API doesn't return a
  //   channel+ts). Kept as a fallback for anyone who only set that up.
  // No-op if neither is configured.
  if (SLACK_ALERT_EVENTS.has(eventType)) {
    const snippet = firstString(payload, ["reply_text_snippet", "reply_text"]);
    const alert = buildSlackAlert({
      eventType,
      leadEmail,
      company: matchedLeadCompany,
      campaignName,
      replySnippet: snippet,
      leadDetailUrl: matchedLeadId ? `${req.nextUrl.origin}/leads/${matchedLeadId}` : null,
    });

    const botToken = process.env.SLACK_BOT_TOKEN;
    const channel = process.env.SLACK_CHANNEL_ID;
    if (botToken && channel) {
      postMessageViaBot(botToken, channel, alert)
        .then(({ channel: postedChannel, ts }) =>
          recordSlackThread({
            channel: postedChannel,
            ts,
            leadId: matchedLeadId,
            instantlyEmailId: emailId,
            instantlyEaccount: emailAccount,
            originalSubject: emailSubject,
          })
        )
        .catch((err) => console.error("slack bot post failed", err));
    } else if (process.env.SLACK_WEBHOOK_URL) {
      postToSlack(process.env.SLACK_WEBHOOK_URL, alert).catch((err) =>
        console.error("slack webhook post failed", err)
      );
    }
  }

  return NextResponse.json({ ok: true, matched_lead_id: matchedLeadId });
}
