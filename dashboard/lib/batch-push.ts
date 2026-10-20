import { getSupabaseAdmin } from "@/lib/supabase";
import { createLeadList, addLeadToList } from "@/lib/instantly";

// Pushes an already-imported Supabase batch's leads to Instantly. Scoped
// deliberately to this step only -- CSV parsing/dedup stays in the Python
// pipeline (outbound/import_batch.py), which runs on the operator's machine
// and has local file access this serverless function doesn't. Only the
// pure-HTTP "push existing rows to Instantly" step is reimplemented here,
// mirroring outbound/instantly_client.py's create_lead_list/add_lead.
//
// Reuses batch.instantly_list_id if already set, so a batch that partially
// failed a prior push can be safely re-run (skip_if_in_list on the Instantly
// side makes each individual add idempotent too).
//
// Only ever called from app/api/slack/interactions/route.ts after a human
// Approve click -- never from agent-tools.ts, which only proposes.
//
// Loops one HTTP call per lead, so a large batch can exceed a serverless
// function's default duration -- interactions/route.ts sets
// `export const maxDuration = 60`. Intended for batches under ~150-200
// leads; anything bigger should still go through the manual Python pipeline.
export async function pushBatchToInstantly(
  batchId: string
): Promise<{ pushed: number; failed: string[] }> {
  const supabase = getSupabaseAdmin();

  const { data: batch, error: batchError } = await supabase
    .from("batches")
    .select("id, list_name, instantly_list_id")
    .eq("id", batchId)
    .maybeSingle();
  if (batchError) throw batchError;
  if (!batch) throw new Error(`No batch with id ${batchId}`);

  const { data: leads, error: leadError } = await supabase
    .from("leads")
    .select("id, email, first_name, last_name, company, website, phone")
    .eq("batch_id", batchId);
  if (leadError) throw leadError;
  if (!leads || leads.length === 0) return { pushed: 0, failed: [] };

  let listId = batch.instantly_list_id as string | null;
  if (!listId) {
    const created = await createLeadList(batch.list_name);
    listId = created.id;
    await supabase.from("batches").update({ instantly_list_id: listId }).eq("id", batchId);
  }

  const failed: string[] = [];
  for (const lead of leads) {
    try {
      await addLeadToList(listId, lead);
    } catch (err) {
      console.error(`failed to push ${lead.email} to Instantly`, err);
      failed.push(lead.email);
    }
  }

  await supabase.from("batches").update({ instantly_pushed: true }).eq("id", batchId);

  const pushedEmails = leads.map((l) => l.email).filter((email) => !failed.includes(email));
  if (pushedEmails.length > 0) {
    await supabase
      .from("leads")
      .update({ pushed_to_instantly: true, instantly_list_id: listId })
      .in("email", pushedEmails);
  }

  return { pushed: pushedEmails.length, failed };
}
