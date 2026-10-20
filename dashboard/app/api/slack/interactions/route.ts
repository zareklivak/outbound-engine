import { NextRequest, NextResponse, after } from "next/server";
import {
  verifySlackSignature,
  buildSentConfirmation,
  buildGenericConfirmation,
  buildFailureConfirmation,
} from "@/lib/slack";
import { getAgentAction, updateAgentActionStatus, updateLeadReplyStatus, logOpsEvent } from "@/lib/agent-db";
import {
  replyToEmail,
  pauseCampaign,
  activateCampaign,
  deleteCampaign,
  updateCampaignDailyLimit,
} from "@/lib/instantly";
import { addLeadNote } from "@/lib/queries";
import { pushBatchToInstantly } from "@/lib/batch-push";
import { createBooking, rescheduleBooking, cancelBooking } from "@/lib/cal";

// Slack Interactivity receiver -- handles Approve/Reject button clicks from
// the proposal message in dashboard/lib/slack.ts's buildApprovalPrompt().
// This is the ONLY place in the whole system that turns a proposed action
// (drafted email reply, lead note, status change, batch push, campaign
// pause/activate/delete/edit) into a real mutation, and only on an explicit
// human click. Dispatches on agent_actions.action_type -- adding a new
// action type here is the only way anything new can ever actually execute;
// lib/agent-tools.ts can only ever get as far as proposing.
//
// Two-phase response, added 2026-08-27: Slack expects the interactivity
// endpoint to update the original message within ~3 seconds; several
// actions here (campaign pause, an Instantly API call plus a few DB writes)
// can genuinely take longer than that, especially on a cold serverless
// start. the operator reported clicking Approve and seeing no visible change --
// the action WAS executing correctly (confirmed via the DB and Instantly's
// own API), Slack's client had just already stopped waiting for the
// in-line response by the time it arrived. Fix: acknowledge immediately
// with a fast "Processing..." replacement (no external calls, well under
// 3s), do the real work in `after()` (runs post-response, tolerant of
// Vercel's maxDuration), then POST the final confirmation to the
// payload's own `response_url` -- which Slack accepts for up to ~30
// minutes, not bound by the 3s interactivity window at all.

// pushBatchToInstantly loops one HTTP call per lead -- give it more than the
// default serverless duration for larger (but still in-scope, <200 lead)
// batches. Also covers the after()-deferred work below.
export const maxDuration = 60;

async function executeApprovedAction(
  actionId: string,
  actionType: string,
  proposed: Record<string, any>,
  lead: { id: string; email: string } | null,
  leadDetailUrl: string | null,
  approverId: string | undefined
): Promise<{ replace_original: true } & Record<string, unknown>> {
  switch (actionType) {
    case "send_reply": {
      if (!proposed.instantly_email_id || !proposed.instantly_eaccount) {
        throw new Error("Missing instantly_email_id or instantly_eaccount -- can't route the reply.");
      }
      await replyToEmail(
        proposed.instantly_email_id,
        proposed.instantly_eaccount,
        proposed.original_subject ?? "Re:",
        { html: proposed.reply_body, cc: proposed.cc }
      );
      await updateAgentActionStatus(actionId, "executed");
      return { replace_original: true, ...buildSentConfirmation(lead?.email ?? null, leadDetailUrl, approverId) };
    }
    case "add_lead_note": {
      await addLeadNote(proposed.leadId, proposed.note);
      await updateAgentActionStatus(actionId, "executed");
      return { replace_original: true, ...buildGenericConfirmation("Note added.", leadDetailUrl) };
    }
    case "update_lead_status": {
      await updateLeadReplyStatus(proposed.leadId, proposed.newStatus);
      await updateAgentActionStatus(actionId, "executed");
      return {
        replace_original: true,
        ...buildGenericConfirmation(`Status updated to "${proposed.newStatus}".`, leadDetailUrl),
      };
    }
    case "push_batch_to_instantly": {
      const result = await pushBatchToInstantly(proposed.batchId);
      await updateAgentActionStatus(actionId, "executed");
      const summary = `Pushed ${result.pushed} lead${result.pushed === 1 ? "" : "s"} to Instantly${
        result.failed.length ? ` (${result.failed.length} failed: ${result.failed.join(", ")})` : ""
      }.`;
      return { replace_original: true, ...buildGenericConfirmation(summary, null) };
    }
    case "book_meeting": {
      const { uid } = await createBooking({
        start: proposed.start,
        attendeeName: proposed.attendeeName,
        attendeeEmail: proposed.attendeeEmail,
        attendeeTimeZone: proposed.attendeeTimeZone,
      });
      await updateAgentActionStatus(actionId, "executed");
      return {
        replace_original: true,
        ...buildGenericConfirmation(
          `Booked ${proposed.attendeeName} <${proposed.attendeeEmail}> for ${proposed.start} (${uid}).`,
          leadDetailUrl
        ),
      };
    }
    case "reschedule_meeting": {
      await rescheduleBooking(proposed.bookingUid, proposed.newStart);
      await updateAgentActionStatus(actionId, "executed");
      return {
        replace_original: true,
        ...buildGenericConfirmation(`Rescheduled booking ${proposed.bookingUid} to ${proposed.newStart}.`, null),
      };
    }
    case "cancel_meeting": {
      await cancelBooking(proposed.bookingUid, proposed.reason);
      await updateAgentActionStatus(actionId, "executed");
      return {
        replace_original: true,
        ...buildGenericConfirmation(`Canceled booking ${proposed.bookingUid}.`, null),
      };
    }
    case "pause_campaign": {
      await pauseCampaign(proposed.campaignId);
      await updateAgentActionStatus(actionId, "executed");
      await logOpsEvent({
        category: "campaign",
        summary: `Campaign paused via Junipo (approved by Slack user ${approverId ?? "unknown"})`,
        relatedCampaignId: proposed.campaignId,
      });
      return { replace_original: true, ...buildGenericConfirmation("Campaign paused.", null) };
    }
    case "activate_campaign": {
      await activateCampaign(proposed.campaignId);
      await updateAgentActionStatus(actionId, "executed");
      await logOpsEvent({
        category: "campaign",
        summary: `Campaign activated via Junipo (approved by Slack user ${approverId ?? "unknown"})`,
        relatedCampaignId: proposed.campaignId,
      });
      return { replace_original: true, ...buildGenericConfirmation("Campaign activated.", null) };
    }
    case "delete_campaign": {
      await deleteCampaign(proposed.campaignId);
      await updateAgentActionStatus(actionId, "executed");
      await logOpsEvent({
        category: "campaign",
        summary: `Campaign PERMANENTLY DELETED via Junipo (approved by Slack user ${approverId ?? "unknown"})`,
        detail: `campaign_id: ${proposed.campaignId} -- irreversible, no undo on Instantly's side.`,
        relatedCampaignId: proposed.campaignId,
      });
      return { replace_original: true, ...buildGenericConfirmation("Campaign permanently deleted.", null) };
    }
    case "update_campaign_daily_limit": {
      await updateCampaignDailyLimit(proposed.campaignId, proposed.dailyLimit);
      await updateAgentActionStatus(actionId, "executed");
      await logOpsEvent({
        category: "campaign",
        summary: `Campaign daily_limit changed to ${proposed.dailyLimit} via Junipo (approved by Slack user ${approverId ?? "unknown"})`,
        relatedCampaignId: proposed.campaignId,
      });
      return {
        replace_original: true,
        ...buildGenericConfirmation(`Daily limit updated to ${proposed.dailyLimit}.`, null),
      };
    }
    default: {
      throw new Error(`Unknown action_type "${actionType}" -- nothing to execute.`);
    }
  }
}

async function postToResponseUrl(responseUrl: string | undefined, body: Record<string, unknown>) {
  if (!responseUrl) return;
  try {
    await fetch(responseUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch (err) {
    console.error("failed to POST final confirmation to response_url", err);
  }
}

export async function POST(req: NextRequest) {
  const rawBody = await req.text();

  const signingSecret = process.env.SLACK_SIGNING_SECRET;
  if (signingSecret) {
    const timestamp = req.headers.get("x-slack-request-timestamp") ?? "";
    const signature = req.headers.get("x-slack-signature") ?? "";
    const valid = await verifySlackSignature(signingSecret, timestamp, rawBody, signature);
    if (!valid) {
      return NextResponse.json({ error: "invalid signature" }, { status: 401 });
    }
  }

  // Slack interactivity payloads are form-encoded: a single `payload` field
  // containing the JSON, not a raw JSON body like the Events API.
  const form = new URLSearchParams(rawBody);
  const payload = JSON.parse(form.get("payload") ?? "{}");

  if (payload.type !== "block_actions") {
    return NextResponse.json({ ok: true });
  }

  const clicked = payload.actions?.[0];
  const actionId: string | undefined = clicked?.value;
  if (!actionId) return NextResponse.json({ ok: true });

  if (clicked.action_id === "reject_action") {
    // Fast, single write -- fine to do inline, no response_url needed.
    await updateAgentActionStatus(actionId, "rejected");
    return NextResponse.json({
      replace_original: true,
      text: "❌ Rejected -- nothing was sent.",
    });
  }

  if (clicked.action_id === "approve_action") {
    const action = await getAgentAction(actionId);
    if (!action) {
      return NextResponse.json({ replace_original: true, text: "Action not found." });
    }
    if (action.status !== "pending") {
      return NextResponse.json({
        replace_original: true,
        text: `Already ${action.status} -- no action taken.`,
      });
    }

    const lead = (action as any).leads as { id: string; email: string } | null;
    const leadDetailUrl = lead ? `${req.nextUrl.origin}/leads/${lead.id}` : null;
    const proposed = action.proposed as Record<string, any>;
    const actionType: string = action.action_type ?? "send_reply";
    const approverId: string | undefined = payload.user?.id;
    const responseUrl: string | undefined = payload.response_url;

    // Defer the real work (Instantly API call + DB writes, which can
    // exceed Slack's ~3s interactivity window) to run after this request
    // has already responded, then push the real result via response_url --
    // not bound by that 3s window, tolerant for several minutes.
    after(async () => {
      try {
        const result = await executeApprovedAction(
          actionId,
          actionType,
          proposed,
          lead,
          leadDetailUrl,
          approverId
        );
        await postToResponseUrl(responseUrl, result);
      } catch (err: any) {
        const errorMessage = err?.message ?? String(err);
        await updateAgentActionStatus(actionId, "failed", { error: errorMessage });
        await postToResponseUrl(responseUrl, {
          replace_original: true,
          ...buildFailureConfirmation(errorMessage, leadDetailUrl),
        });
      }
    });

    // Immediate, fast ack so Slack's client visibly updates right away --
    // this is what was missing before: a click with no perceptible change.
    return NextResponse.json({
      replace_original: true,
      text: "⏳ Working on it...",
    });
  }

  return NextResponse.json({ ok: true });
}
