// Minimal server-side Instantly API client for the dashboard app. Separate
// from outbound/instantly_client.py (that one runs on the operator's
// machine) -- this one runs in the webhook receiver, which needs its own
// INSTANTLY_API_KEY set in the Vercel project's env vars.

// Lists all sending accounts with their live Instantly fields (warmup
// score, status, daily_limit, etc.). Mirrors outbound/instantly_client.py's
// list_accounts() -- separate TS implementation since this runs in the
// serverless dashboard. Used by the daily health-sync cron job.
export async function listAccounts(): Promise<any[]> {
  const apiKey = process.env.INSTANTLY_API_KEY;
  if (!apiKey) throw new Error("INSTANTLY_API_KEY not set");

  const resp = await fetch("https://api.instantly.ai/api/v2/accounts", {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  const raw = await resp.json().catch(() => null);
  if (!resp.ok) {
    throw new Error(`Instantly list accounts failed (${resp.status}): ${JSON.stringify(raw)}`);
  }
  const items = Array.isArray(raw) ? raw : (raw as any)?.items;
  return Array.isArray(items) ? items : [];
}

// Lists all campaigns in the workspace (id/name/status only needed by
// callers here, but returns the full object). Used by the daily sync to
// discover which campaigns to version -- rather than hardcoding one id.
export async function listCampaigns(): Promise<any[]> {
  const apiKey = process.env.INSTANTLY_API_KEY;
  if (!apiKey) throw new Error("INSTANTLY_API_KEY not set");

  const resp = await fetch("https://api.instantly.ai/api/v2/campaigns", {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  const raw = await resp.json().catch(() => null);
  if (!resp.ok) {
    throw new Error(`Instantly list campaigns failed (${resp.status}): ${JSON.stringify(raw)}`);
  }
  const items = Array.isArray(raw) ? raw : (raw as any)?.items;
  return Array.isArray(items) ? items : [];
}

// Pauses a live campaign. Bodyless call -- must NOT set Content-Type on an
// empty body (400s FST_ERR_CTP_EMPTY_JSON_BODY, see
// INSTANTLY_API_LEARNINGS.md) -- so this uses a bare fetch with only the
// Authorization header, not JSON.stringify(undefined) with a Content-Type.
// Verified live 2026-08-27 (manually, via manually pausing/resuming the real
// campaign) before this was wired into Junipo at all.
export async function pauseCampaign(campaignId: string): Promise<unknown> {
  const apiKey = process.env.INSTANTLY_API_KEY;
  if (!apiKey) throw new Error("INSTANTLY_API_KEY not set");
  const resp = await fetch(`https://api.instantly.ai/api/v2/campaigns/${campaignId}/pause`, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  const raw = await resp.json().catch(() => null);
  if (!resp.ok) throw new Error(`Instantly pause campaign failed (${resp.status}): ${JSON.stringify(raw)}`);
  return raw;
}

// Activates (resumes) a campaign. Same bodyless-call handling as pauseCampaign.
export async function activateCampaign(campaignId: string): Promise<unknown> {
  const apiKey = process.env.INSTANTLY_API_KEY;
  if (!apiKey) throw new Error("INSTANTLY_API_KEY not set");
  const resp = await fetch(`https://api.instantly.ai/api/v2/campaigns/${campaignId}/activate`, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  const raw = await resp.json().catch(() => null);
  if (!resp.ok) throw new Error(`Instantly activate campaign failed (${resp.status}): ${JSON.stringify(raw)}`);
  return raw;
}

// Permanently deletes a campaign -- irreversible on Instantly's side, no
// undo/trash. Same bodyless-call handling. Verified live 2026-08-27 against
// a disposable throwaway campaign (created, patched, deleted, confirmed 404
// on follow-up GET) -- never tested against a real campaign.
export async function deleteCampaign(campaignId: string): Promise<unknown> {
  const apiKey = process.env.INSTANTLY_API_KEY;
  if (!apiKey) throw new Error("INSTANTLY_API_KEY not set");
  const resp = await fetch(`https://api.instantly.ai/api/v2/campaigns/${campaignId}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  const raw = await resp.json().catch(() => null);
  if (!resp.ok) throw new Error(`Instantly delete campaign failed (${resp.status}): ${JSON.stringify(raw)}`);
  return raw;
}

// Updates a campaign's daily_limit only (v1 scope -- deliberately not
// schedule/email_list, see the internal build log's 2026-08-27 entry for why). Verified
// live 2026-08-27: PATCH with a partial body ({daily_limit: N}) correctly
// updates just that field without touching the rest of the campaign object
// (confirmed via a follow-up GET, not just trusting the echo).
export async function updateCampaignDailyLimit(
  campaignId: string,
  dailyLimit: number
): Promise<unknown> {
  const apiKey = process.env.INSTANTLY_API_KEY;
  if (!apiKey) throw new Error("INSTANTLY_API_KEY not set");
  const resp = await fetch(`https://api.instantly.ai/api/v2/campaigns/${campaignId}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ daily_limit: dailyLimit }),
  });
  const raw = await resp.json().catch(() => null);
  if (!resp.ok) throw new Error(`Instantly update campaign failed (${resp.status}): ${JSON.stringify(raw)}`);
  return raw;
}

export async function fetchCampaign(campaignId: string): Promise<{
  name: string | null;
  status: string | null;
  raw: unknown;
} | null> {
  const apiKey = process.env.INSTANTLY_API_KEY;
  if (!apiKey) return null;

  const resp = await fetch(`https://api.instantly.ai/api/v2/campaigns/${campaignId}`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  if (!resp.ok) return null;

  const data = await resp.json();
  return {
    name: data?.name ?? null,
    status: data?.status != null ? String(data.status) : null,
    raw: data,
  };
}

// Sends a reply on an existing email thread. This is the one place in the
// whole system that sends an email programmatically -- explicitly distinct
// from campaign creation/sending, which stays permanently manual. Only
// reachable via the Slack approve-then-execute flow (never automatic).
//
// Verified live 2026-08-16 by empirically probing the Fastify validator's
// own error messages (the docs page 404s and the OpenAPI spec is too large
// to extract just this path from) -- NOT the path the docs' resource index
// implied (/emails/:id/reply, which also 404s). The real endpoint is
// POST /api/v2/emails/reply, addressing the thread via a `reply_to_uuid`
// body field instead of a path param. Confirmed with one real send (to a
// personal test inbox) -- response echoed `cc_address_email_list` as a
// comma-separated STRING, not an array, which is why `cc` is joined below.
export async function replyToEmail(
  replyToUuid: string,
  eaccount: string,
  subject: string,
  body: { html: string; cc?: string[] }
): Promise<{ ok: boolean; raw: unknown }> {
  const apiKey = process.env.INSTANTLY_API_KEY;
  if (!apiKey) throw new Error("INSTANTLY_API_KEY not set");

  const resp = await fetch("https://api.instantly.ai/api/v2/emails/reply", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      reply_to_uuid: replyToUuid,
      eaccount,
      subject,
      body: { html: body.html },
      cc_address_email_list: (body.cc ?? []).join(","),
    }),
  });
  const raw = await resp.json().catch(() => null);
  if (!resp.ok) {
    throw new Error(`Instantly reply failed (${resp.status}): ${JSON.stringify(raw)}`);
  }
  return { ok: true, raw };
}

// Creates an Instantly lead list. Mirrors create_lead_list() in
// outbound/instantly_client.py (the Python client used by the local import
// pipeline) -- kept as a separate TS implementation since this file runs in
// the serverless dashboard, not the operator's machine.
export async function createLeadList(name: string): Promise<{ id: string; raw: unknown }> {
  const apiKey = process.env.INSTANTLY_API_KEY;
  if (!apiKey) throw new Error("INSTANTLY_API_KEY not set");

  const resp = await fetch("https://api.instantly.ai/api/v2/lead-lists", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  const raw = await resp.json().catch(() => null);
  if (!resp.ok) {
    throw new Error(`Instantly create lead list failed (${resp.status}): ${JSON.stringify(raw)}`);
  }
  const id = (raw as any)?.id;
  if (!id) throw new Error(`Instantly create lead list returned no id: ${JSON.stringify(raw)}`);
  return { id, raw };
}

// Adds one lead to an Instantly list. Mirrors add_lead() in
// outbound/instantly_client.py exactly, including skip_if_in_list -- a
// duplicate add is a harmless no-op rather than an error.
export async function addLeadToList(
  listId: string,
  lead: {
    email: string;
    first_name?: string | null;
    last_name?: string | null;
    company?: string | null;
    website?: string | null;
    phone?: string | null;
  }
): Promise<unknown> {
  const apiKey = process.env.INSTANTLY_API_KEY;
  if (!apiKey) throw new Error("INSTANTLY_API_KEY not set");

  const resp = await fetch("https://api.instantly.ai/api/v2/leads", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      list_id: listId,
      email: lead.email,
      first_name: lead.first_name || "",
      last_name: lead.last_name || "",
      company_name: lead.company || "",
      website: lead.website || "",
      phone: lead.phone || "",
      skip_if_in_list: true,
    }),
  });
  const raw = await resp.json().catch(() => null);
  if (!resp.ok) {
    throw new Error(`Instantly add lead failed (${resp.status}): ${JSON.stringify(raw)}`);
  }
  return raw;
}
