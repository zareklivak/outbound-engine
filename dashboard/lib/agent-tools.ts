import type Anthropic from "@anthropic-ai/sdk";
import {
  searchAll,
  getLeadById,
  getLeadCorrespondence,
  getLeadNotes,
  getPipeline,
  getLeadStatusSummary,
  getKpis,
  getKpiDeltas,
  getCampaigns,
  getCampaignById,
  getLatestAccountHealth,
  getAccountMetrics,
  getBatchesWithStatusCounts,
  getBatchById,
  getNeedsAttention,
  getFollowUpDue,
} from "@/lib/queries";
import { createAgentAction } from "@/lib/agent-db";
import { buildApprovalPrompt, postMessageViaBot } from "@/lib/slack";
import { getAvailableSlots, getBookings } from "@/lib/cal";

// ---------------------------------------------------------------------------
// The fixed, code-defined tool allowlist for the Slack @mention agent
// (dashboard/lib/qa-agent.ts). This file IS the guardrail: EVERY write here
// -- including pause/activate/delete/edit campaign, added 2026-08-27 at
// an explicit design choice -- is propose-only. There is no tool defined
// anywhere in this file that mutates anything directly; the model can only
// ever get as far as posting an Approve/Reject prompt. Adding a new
// mutating capability means a reviewed code change here AND a matching
// dispatch case in app/api/slack/interactions/route.ts, not a prompt tweak,
// and the interactions route is the only place any of it actually executes,
// gated on an explicit human Approve click every single time. There is
// still no bulk-write path (batch push is capped ~150-200 leads, one
// campaign at a time everywhere else) and no way to reach an endpoint that
// isn't explicitly wired up below.
//
// Convention every tool in this file must follow:
//   - Either it's strictly read-only (calls only getX/search* from
//     queries.ts and returns data), OR
//   - it terminates by calling createAgentAction() + posting a Slack
//     approval prompt, and returns without mutating anything itself.
// Never call a mutating function (addLeadNote, updateLeadReplyStatus,
// pushBatchToInstantly, replyToEmail, pauseCampaign, activateCampaign,
// deleteCampaign, updateCampaignDailyLimit, etc.) from a tool's execute()
// -- those are reachable only from app/api/slack/interactions/route.ts,
// after an explicit human Approve click.
// ---------------------------------------------------------------------------

export const REPLY_STATUS_VALUES = [
  "none",
  "interested",
  "neutral",
  "not_interested",
  "meeting_booked",
  "meeting_completed",
  "closed",
  "out_of_office",
  "wrong_person",
  "bounced",
  "unsubscribed",
] as const;

export type ToolContext = {
  slackChannel: string;
  slackThreadTs: string;
  requestedBySlackUser: string;
};

type AgentTool = {
  definition: Anthropic.Tool;
  execute: (input: any, ctx: ToolContext) => Promise<string>;
};

async function proposeAndNotify(
  ctx: ToolContext,
  input: {
    leadId: string | null;
    instruction: string;
    proposed: Record<string, unknown>;
    summary: string;
    detailPreview: string;
  }
): Promise<string> {
  const action = await createAgentAction({
    leadId: input.leadId,
    slackChannel: ctx.slackChannel,
    slackThreadTs: ctx.slackThreadTs,
    requestedBySlackUser: ctx.requestedBySlackUser,
    instruction: input.instruction,
    actionType: input.proposed.action_type as string,
    proposed: input.proposed,
  });

  const botToken = process.env.SLACK_BOT_TOKEN;
  if (botToken) {
    const prompt = buildApprovalPrompt(action.id, input.summary, input.detailPreview);
    await postMessageViaBot(botToken, ctx.slackChannel, prompt, ctx.slackThreadTs);
  }

  return `Proposed and posted for approval in this thread -- not yet applied. Tell the user to look for the Approve/Reject prompt.`;
}

export const TOOLS: AgentTool[] = [
  // -- Read-only ---------------------------------------------------------
  {
    definition: {
      name: "search_leads",
      description:
        "Search leads by email, company, or domain substring. Returns up to 40 matches.",
      input_schema: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"],
      },
    },
    execute: async (input) => JSON.stringify(await searchAll(String(input.query ?? ""))),
  },
  {
    definition: {
      name: "get_lead_detail",
      description:
        "Full detail for one lead by its UUID: profile fields, reply status, correspondence history (sent + reply text), and any saved notes.",
      input_schema: {
        type: "object",
        properties: { leadId: { type: "string", description: "Lead UUID" } },
        required: ["leadId"],
      },
    },
    execute: async (input) => {
      const lead = await getLeadById(String(input.leadId));
      if (!lead) return JSON.stringify({ error: "no lead with that id" });
      const [correspondence, notes] = await Promise.all([
        getLeadCorrespondence(lead.email),
        getLeadNotes(lead.id),
      ]);
      return JSON.stringify({ lead, correspondence, notes });
    },
  },
  {
    definition: {
      name: "get_pipeline_summary",
      description:
        "Counts of leads by pipeline stage (reply_status), plus the full lead list bucketed by stage.",
      input_schema: { type: "object", properties: {} },
    },
    execute: async () =>
      JSON.stringify({
        counts: await getLeadStatusSummary(),
        byStage: await getPipeline(),
      }),
  },
  {
    definition: {
      name: "get_kpis",
      description: "Top-line KPIs (emails sent, replies, interested, meetings booked) plus week-over-week deltas.",
      input_schema: { type: "object", properties: {} },
    },
    execute: async () =>
      JSON.stringify({ kpis: await getKpis(), deltas: await getKpiDeltas() }),
  },
  {
    definition: {
      name: "get_campaigns",
      description: "List all known campaigns with lead/reply counts.",
      input_schema: { type: "object", properties: {} },
    },
    execute: async () => JSON.stringify(await getCampaigns()),
  },
  {
    definition: {
      name: "get_campaign_detail",
      description: "One campaign's detail (status, lead/reply counts, its leads) by Instantly campaign id.",
      input_schema: {
        type: "object",
        properties: { campaignId: { type: "string" } },
        required: ["campaignId"],
      },
    },
    execute: async (input) => JSON.stringify(await getCampaignById(String(input.campaignId))),
  },
  {
    definition: {
      name: "get_account_health",
      description:
        "Sending-account health: warmup scores, daily limits, and per-account sent/reply/bounce rates (7d/30d).",
      input_schema: { type: "object", properties: {} },
    },
    execute: async () =>
      JSON.stringify({
        latest: await getLatestAccountHealth(),
        metrics: await getAccountMetrics(),
      }),
  },
  {
    definition: {
      name: "get_batches",
      description: "List all import batches with lead counts and status breakdowns.",
      input_schema: { type: "object", properties: {} },
    },
    execute: async () => JSON.stringify(await getBatchesWithStatusCounts()),
  },
  {
    definition: {
      name: "get_batch_detail",
      description: "One batch's detail (source file, region, push status, its leads) by batch UUID.",
      input_schema: {
        type: "object",
        properties: { batchId: { type: "string" } },
        required: ["batchId"],
      },
    },
    execute: async (input) => JSON.stringify(await getBatchById(String(input.batchId))),
  },
  {
    definition: {
      name: "get_needs_attention",
      description:
        "The dashboard's 'needs attention' digest: stale interested leads, overdue follow-ups, recent account errors, pending approvals.",
      input_schema: { type: "object", properties: {} },
    },
    execute: async () => JSON.stringify(await getNeedsAttention()),
  },
  {
    definition: {
      name: "get_follow_up_due",
      description: "Leads due for the 45-day no-reply follow-up.",
      input_schema: { type: "object", properties: {} },
    },
    execute: async () => JSON.stringify(await getFollowUpDue()),
  },
  {
    definition: {
      name: "get_calendar_availability",
      description:
        "Open Cal.com booking slots for the Junipr demo/discovery call, over a date range. Dates are YYYY-MM-DD.",
      input_schema: {
        type: "object",
        properties: {
          startDate: { type: "string", description: "YYYY-MM-DD" },
          endDate: { type: "string", description: "YYYY-MM-DD" },
          timeZone: { type: "string", description: "IANA timezone, e.g. America/Los_Angeles. Defaults to Pacific." },
        },
        required: ["startDate", "endDate"],
      },
    },
    execute: async (input) =>
      JSON.stringify(
        await getAvailableSlots(
          String(input.startDate),
          String(input.endDate),
          input.timeZone ? String(input.timeZone) : undefined
        )
      ),
  },
  {
    definition: {
      name: "get_upcoming_meetings",
      description: "List upcoming Cal.com bookings, optionally filtered by attendee email.",
      input_schema: {
        type: "object",
        properties: { attendeeEmail: { type: "string" } },
      },
    },
    execute: async (input) =>
      JSON.stringify(
        await getBookings({
          status: "upcoming",
          attendeeEmail: input.attendeeEmail ? String(input.attendeeEmail) : undefined,
        })
      ),
  },

  // -- Writes: always propose-only, never execute directly ---------------
  {
    definition: {
      name: "propose_add_lead_note",
      description:
        "Propose adding a free-text note to a lead. This does NOT save the note -- it posts an Approve/Reject prompt in this Slack thread, and only actually saves if a human clicks Approve.",
      input_schema: {
        type: "object",
        properties: {
          leadId: { type: "string", description: "Lead UUID (use get_lead_detail/search_leads to find it first)" },
          note: { type: "string" },
        },
        required: ["leadId", "note"],
      },
    },
    execute: async (input, ctx) => {
      const leadId = String(input.leadId ?? "");
      const note = String(input.note ?? "");
      if (!leadId || !note) return "Error: leadId and note are both required.";
      return proposeAndNotify(ctx, {
        leadId,
        instruction: `add note: ${note}`,
        proposed: { action_type: "add_lead_note", leadId, note },
        summary: `Add a note to lead ${leadId}`,
        detailPreview: note,
      });
    },
  },
  {
    definition: {
      name: "propose_update_lead_status",
      description:
        "Propose changing a lead's pipeline status (reply_status). This does NOT change anything -- it posts an Approve/Reject prompt, and only applies on human Approve.",
      input_schema: {
        type: "object",
        properties: {
          leadId: { type: "string", description: "Lead UUID (use get_lead_detail/search_leads to find it first)" },
          newStatus: { type: "string", enum: [...REPLY_STATUS_VALUES] },
        },
        required: ["leadId", "newStatus"],
      },
    },
    execute: async (input, ctx) => {
      const leadId = String(input.leadId ?? "");
      const newStatus = String(input.newStatus ?? "");
      if (!leadId) return "Error: leadId is required.";
      if (!(REPLY_STATUS_VALUES as readonly string[]).includes(newStatus)) {
        return `Error: "${newStatus}" isn't a valid status. Valid values: ${REPLY_STATUS_VALUES.join(", ")}.`;
      }
      return proposeAndNotify(ctx, {
        leadId,
        instruction: `update status to ${newStatus}`,
        proposed: { action_type: "update_lead_status", leadId, newStatus },
        summary: `Update lead ${leadId} status to "${newStatus}"`,
        detailPreview: `reply_status -> ${newStatus}`,
      });
    },
  },
  {
    definition: {
      name: "propose_push_batch_to_instantly",
      description:
        "Propose pushing an already-imported Supabase batch's leads to Instantly (creating/reusing a lead list and adding each lead). This does NOT push anything -- it posts an Approve/Reject prompt, and only runs on human Approve. Intended for batches under ~150-200 leads; a larger batch should go through the manual Python pipeline instead.",
      input_schema: {
        type: "object",
        properties: {
          batchId: { type: "string", description: "Batch UUID (use get_batches to find it first)" },
        },
        required: ["batchId"],
      },
    },
    execute: async (input, ctx) => {
      const batchId = String(input.batchId ?? "");
      if (!batchId) return "Error: batchId is required.";
      const batch = await getBatchById(batchId);
      if (!batch) return "Error: no batch with that id.";
      return proposeAndNotify(ctx, {
        leadId: null,
        instruction: `push batch ${batchId} to Instantly`,
        proposed: { action_type: "push_batch_to_instantly", batchId },
        summary: `Push batch "${batch.list_name}" (${batch.leadCount} leads) to Instantly`,
        detailPreview: `${batch.leadCount} leads, source ${batch.source_file}`,
      });
    },
  },
  {
    definition: {
      name: "propose_book_meeting",
      description:
        "Propose booking a Cal.com meeting for a lead. This does NOT book anything -- it posts an Approve/Reject prompt, and only actually books on human Approve. Check get_calendar_availability first for an open slot; start must be an ISO 8601 UTC timestamp (e.g. 2026-08-20T17:00:00Z).",
      input_schema: {
        type: "object",
        properties: {
          leadId: { type: "string", description: "Lead UUID, if this is tied to a lead (use search_leads to find it)" },
          start: { type: "string", description: "ISO 8601 UTC timestamp of the slot to book" },
          attendeeName: { type: "string" },
          attendeeEmail: { type: "string" },
          attendeeTimeZone: { type: "string", description: "IANA timezone, e.g. America/Los_Angeles" },
        },
        required: ["start", "attendeeName", "attendeeEmail", "attendeeTimeZone"],
      },
    },
    execute: async (input, ctx) => {
      const start = String(input.start ?? "");
      const attendeeName = String(input.attendeeName ?? "");
      const attendeeEmail = String(input.attendeeEmail ?? "");
      const attendeeTimeZone = String(input.attendeeTimeZone ?? "");
      if (!start || !attendeeName || !attendeeEmail || !attendeeTimeZone) {
        return "Error: start, attendeeName, attendeeEmail, and attendeeTimeZone are all required.";
      }
      return proposeAndNotify(ctx, {
        leadId: input.leadId ? String(input.leadId) : null,
        instruction: `book meeting with ${attendeeEmail} at ${start}`,
        proposed: {
          action_type: "book_meeting",
          start,
          attendeeName,
          attendeeEmail,
          attendeeTimeZone,
        },
        summary: `Book a meeting with ${attendeeName} <${attendeeEmail}> at ${start}`,
        detailPreview: `${start} (${attendeeTimeZone})`,
      });
    },
  },
  {
    definition: {
      name: "propose_reschedule_meeting",
      description:
        "Propose moving an existing Cal.com booking to a new time. This does NOT reschedule anything -- it posts an Approve/Reject prompt, and only runs on human Approve. Use get_upcoming_meetings first to find the booking's uid.",
      input_schema: {
        type: "object",
        properties: {
          bookingUid: { type: "string" },
          newStart: { type: "string", description: "ISO 8601 UTC timestamp of the new slot" },
        },
        required: ["bookingUid", "newStart"],
      },
    },
    execute: async (input, ctx) => {
      const bookingUid = String(input.bookingUid ?? "");
      const newStart = String(input.newStart ?? "");
      if (!bookingUid || !newStart) return "Error: bookingUid and newStart are both required.";
      return proposeAndNotify(ctx, {
        leadId: null,
        instruction: `reschedule booking ${bookingUid} to ${newStart}`,
        proposed: { action_type: "reschedule_meeting", bookingUid, newStart },
        summary: `Reschedule booking ${bookingUid} to ${newStart}`,
        detailPreview: `new time: ${newStart}`,
      });
    },
  },
  {
    definition: {
      name: "propose_pause_campaign",
      description:
        "Propose pausing a campaign (stops it from sending further emails). This does NOT pause anything -- it posts an Approve/Reject prompt, and only runs on human Approve. Use get_campaigns/get_campaign_detail first to confirm the campaign id and name.",
      input_schema: {
        type: "object",
        properties: {
          campaignId: { type: "string", description: "Instantly campaign UUID" },
        },
        required: ["campaignId"],
      },
    },
    execute: async (input, ctx) => {
      const campaignId = String(input.campaignId ?? "");
      if (!campaignId) return "Error: campaignId is required.";
      const campaign = await getCampaignById(campaignId);
      if (!campaign) return "Error: no campaign with that id.";
      return proposeAndNotify(ctx, {
        leadId: null,
        instruction: `pause campaign ${campaignId}`,
        proposed: { action_type: "pause_campaign", campaignId },
        summary: `Pause campaign "${campaign.name}"`,
        detailPreview: `This stops it from sending further emails until reactivated.`,
      });
    },
  },
  {
    definition: {
      name: "propose_activate_campaign",
      description:
        "Propose activating (starting or resuming) a campaign. This does NOT activate anything -- it posts an Approve/Reject prompt, and only runs on human Approve. Use get_campaigns/get_campaign_detail first to confirm the campaign id and name.",
      input_schema: {
        type: "object",
        properties: {
          campaignId: { type: "string", description: "Instantly campaign UUID" },
        },
        required: ["campaignId"],
      },
    },
    execute: async (input, ctx) => {
      const campaignId = String(input.campaignId ?? "");
      if (!campaignId) return "Error: campaignId is required.";
      const campaign = await getCampaignById(campaignId);
      if (!campaign) return "Error: no campaign with that id.";
      return proposeAndNotify(ctx, {
        leadId: null,
        instruction: `activate campaign ${campaignId}`,
        proposed: { action_type: "activate_campaign", campaignId },
        summary: `Activate campaign "${campaign.name}"`,
        detailPreview: `This starts/resumes real sending to its leads.`,
      });
    },
  },
  {
    definition: {
      name: "propose_delete_campaign",
      description:
        "Propose PERMANENTLY DELETING a campaign. This is irreversible -- there is no undo on Instantly's side. This does NOT delete anything itself -- it posts an Approve/Reject prompt showing the campaign's real lead count and status, and only runs on human Approve. Use get_campaigns/get_campaign_detail first to confirm the campaign id, name, and lead count.",
      input_schema: {
        type: "object",
        properties: {
          campaignId: { type: "string", description: "Instantly campaign UUID" },
        },
        required: ["campaignId"],
      },
    },
    execute: async (input, ctx) => {
      const campaignId = String(input.campaignId ?? "");
      if (!campaignId) return "Error: campaignId is required.";
      const campaign = await getCampaignById(campaignId);
      if (!campaign) return "Error: no campaign with that id.";
      return proposeAndNotify(ctx, {
        leadId: null,
        instruction: `delete campaign ${campaignId}`,
        proposed: { action_type: "delete_campaign", campaignId },
        summary: `DELETE campaign "${campaign.name}" (${campaign.status ?? "unknown status"}) -- ${campaign.leadCount ?? "?"} leads`,
        detailPreview: `This is PERMANENT and cannot be undone on Instantly's side.`,
      });
    },
  },
  {
    definition: {
      name: "propose_update_campaign_daily_limit",
      description:
        "Propose changing a campaign's daily sending limit. This does NOT change anything -- it posts an Approve/Reject prompt, and only runs on human Approve. Use get_campaigns/get_campaign_detail first to confirm the campaign id and its current limit. Scoped to daily_limit only -- schedule and sending-account changes aren't supported here.",
      input_schema: {
        type: "object",
        properties: {
          campaignId: { type: "string", description: "Instantly campaign UUID" },
          dailyLimit: { type: "number", description: "New daily sending limit" },
        },
        required: ["campaignId", "dailyLimit"],
      },
    },
    execute: async (input, ctx) => {
      const campaignId = String(input.campaignId ?? "");
      const dailyLimit = Number(input.dailyLimit);
      if (!campaignId || !Number.isFinite(dailyLimit) || dailyLimit <= 0) {
        return "Error: campaignId and a positive dailyLimit are required.";
      }
      const campaign = await getCampaignById(campaignId);
      if (!campaign) return "Error: no campaign with that id.";
      return proposeAndNotify(ctx, {
        leadId: null,
        instruction: `update campaign ${campaignId} daily_limit to ${dailyLimit}`,
        proposed: { action_type: "update_campaign_daily_limit", campaignId, dailyLimit },
        summary: `Change campaign "${campaign.name}"'s daily limit to ${dailyLimit}`,
        detailPreview: `daily_limit -> ${dailyLimit}`,
      });
    },
  },
  {
    definition: {
      name: "propose_cancel_meeting",
      description:
        "Propose canceling an existing Cal.com booking. This does NOT cancel anything -- it posts an Approve/Reject prompt, and only runs on human Approve. Use get_upcoming_meetings first to find the booking's uid.",
      input_schema: {
        type: "object",
        properties: {
          bookingUid: { type: "string" },
          reason: { type: "string" },
        },
        required: ["bookingUid"],
      },
    },
    execute: async (input, ctx) => {
      const bookingUid = String(input.bookingUid ?? "");
      if (!bookingUid) return "Error: bookingUid is required.";
      const reason = input.reason ? String(input.reason) : undefined;
      return proposeAndNotify(ctx, {
        leadId: null,
        instruction: `cancel booking ${bookingUid}${reason ? `: ${reason}` : ""}`,
        proposed: { action_type: "cancel_meeting", bookingUid, reason },
        summary: `Cancel booking ${bookingUid}`,
        detailPreview: reason ?? "(no reason given)",
      });
    },
  },
];
