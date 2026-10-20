import { getSupabaseAdmin } from "@/lib/supabase";

export async function getShortcuts(): Promise<Record<string, string>> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase.from("shortcuts").select("key, value");
  if (error) throw error;
  return Object.fromEntries((data ?? []).map((r) => [r.key, r.value]));
}

export async function recordSlackThread(input: {
  channel: string;
  ts: string;
  leadId: string | null;
  instantlyEmailId: string | null;
  instantlyEaccount: string | null;
  originalSubject: string | null;
}) {
  const supabase = getSupabaseAdmin();
  await supabase.from("slack_threads").insert({
    slack_channel: input.channel,
    slack_thread_ts: input.ts,
    lead_id: input.leadId,
    instantly_email_id: input.instantlyEmailId,
    instantly_eaccount: input.instantlyEaccount,
    original_subject: input.originalSubject,
  });
}

export async function findSlackThread(channel: string, threadTs: string) {
  const supabase = getSupabaseAdmin();
  const { data } = await supabase
    .from("slack_threads")
    .select("*, leads(id, email, company, last_reply_text)")
    .eq("slack_channel", channel)
    .eq("slack_thread_ts", threadTs)
    .maybeSingle();
  return data;
}

// Defense-in-depth against Slack's Events API retry behavior (see
// app/api/slack/events/route.ts) -- catches the case where our original
// request finished processing but the ack never made it back to Slack in
// time, so the retry-header check alone wasn't enough.
export async function hasRecentDuplicateAction(
  channel: string,
  threadTs: string,
  instruction: string
): Promise<boolean> {
  const supabase = getSupabaseAdmin();
  const since = new Date(Date.now() - 60_000).toISOString();
  const { data } = await supabase
    .from("agent_actions")
    .select("id")
    .eq("slack_channel", channel)
    .eq("slack_thread_ts", threadTs)
    .eq("instruction", instruction)
    .gte("created_at", since)
    .limit(1);
  return (data?.length ?? 0) > 0;
}

// Most recent action for this thread, whatever its status -- used to give a
// follow-up reply the previous draft as revision context instead of always
// starting from scratch. A reject doesn't have to mean "forget everything
// and start over"; a plain follow-up reply after one picks up where it left
// off, same as a follow-up before any button was clicked.
export async function getLatestActionForThread(channel: string, threadTs: string) {
  const supabase = getSupabaseAdmin();
  const { data } = await supabase
    .from("agent_actions")
    .select("id, proposed, status")
    .eq("slack_channel", channel)
    .eq("slack_thread_ts", threadTs)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return data;
}

export async function createAgentAction(input: {
  leadId: string | null;
  slackChannel: string;
  slackThreadTs: string;
  requestedBySlackUser: string;
  instruction: string;
  proposed: unknown;
  actionType?: string; // defaults to the column's own default, "send_reply"
}): Promise<{ id: string }> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("agent_actions")
    .insert({
      lead_id: input.leadId,
      slack_channel: input.slackChannel,
      slack_thread_ts: input.slackThreadTs,
      requested_by_slack_user: input.requestedBySlackUser,
      instruction: input.instruction,
      proposed: input.proposed,
      ...(input.actionType ? { action_type: input.actionType } : {}),
    })
    .select("id")
    .single();
  if (error) throw error;
  return data;
}

export type QaMessage = { role: "user" | "assistant"; text: string };

// Reads a Junipo @mention conversation's prior turns, if any. Returns null
// both when the thread has no history yet AND when the qa_threads table
// hasn't been created (migration not run) -- fails closed the same way
// getLeadNotes does, so a missing migration degrades to "no memory of this
// thread" rather than crashing the events handler.
export async function getQaThread(channel: string, threadTs: string): Promise<QaMessage[] | null> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("qa_threads")
    .select("messages")
    .eq("slack_channel", channel)
    .eq("slack_thread_ts", threadTs)
    .maybeSingle();
  if (error) {
    console.error("getQaThread failed (has the migration run?)", error);
    return null;
  }
  return (data?.messages as QaMessage[] | undefined) ?? null;
}

// Upserts the full turn history for a Junipo thread after each exchange.
export async function saveQaThread(channel: string, threadTs: string, messages: QaMessage[]): Promise<void> {
  const supabase = getSupabaseAdmin();
  const { error } = await supabase.from("qa_threads").upsert(
    {
      slack_channel: channel,
      slack_thread_ts: threadTs,
      messages,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "slack_channel,slack_thread_ts" }
  );
  if (error) console.error("saveQaThread failed (has the migration run?)", error);
}

// Applies an approved propose_update_lead_status action. Only ever called
// from app/api/slack/interactions/route.ts after a human Approve click --
// never from agent-tools.ts, which only proposes.
export async function updateLeadReplyStatus(leadId: string, status: string): Promise<void> {
  const supabase = getSupabaseAdmin();
  const { error } = await supabase.from("leads").update({ reply_status: status }).eq("id", leadId);
  if (error) throw error;
}

// Structured audit trail entry (added 2026-08-27 alongside campaign
// pause/activate/delete/edit) -- best-effort, never throws, so a logging
// failure can't block the real action it's describing. Distinct from
// agent_actions (which tracks the propose/approve lifecycle itself); this
// is the permanent "what happened" record queries.ts/dashboard UI can read
// later, same table the earlier system-of-record work populates by hand.
export async function logOpsEvent(input: {
  category: string;
  summary: string;
  detail?: string;
  relatedCampaignId?: string | null;
}): Promise<void> {
  try {
    const supabase = getSupabaseAdmin();
    await supabase.from("ops_log").insert({
      category: input.category,
      summary: input.summary,
      detail: input.detail ?? null,
      related_campaign_id: input.relatedCampaignId ?? null,
    });
  } catch (err) {
    console.error("logOpsEvent failed (non-fatal)", err);
  }
}

export async function getAgentAction(id: string) {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("agent_actions")
    .select("*, leads(id, email, instantly_list_id)")
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  return data;
}

export async function updateAgentActionStatus(
  id: string,
  status: "approved" | "rejected" | "executed" | "failed" | "superseded",
  extra: { error?: string } = {}
) {
  const supabase = getSupabaseAdmin();
  const update: Record<string, unknown> = { status };
  if (status === "executed") update.executed_at = new Date().toISOString();
  if (extra.error) update.error = extra.error;
  await supabase.from("agent_actions").update(update).eq("id", id);
}
