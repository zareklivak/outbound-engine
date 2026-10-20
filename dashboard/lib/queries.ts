import { getSupabaseAdmin } from "@/lib/supabase";

// Postgres throws "invalid input syntax for type uuid" (a real error, not an
// empty result) when a uuid column is queried with a non-uuid string --
// which happens whenever a stray/typo'd URL segment reaches a detail page.
// Every getXById() below checks this first and returns null (-> notFound())
// instead of letting that bubble up as a 500.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

export type Batch = {
  id: string;
  created_at: string;
  source_file: string;
  region: string;
  batch_number: number;
  list_name: string;
  instantly_list_id: string | null;
  instantly_pushed: boolean;
  dry_run: boolean;
  row_count: number;
  skipped_no_email: number;
  skipped_exact_duplicate: number;
  soft_duplicate_count: number;
};

export type LeadStatusCounts = Record<string, number>;

export async function getBatchesWithStatusCounts(): Promise<
  (Batch & { statusCounts: LeadStatusCounts; leadCount: number })[]
> {
  const supabase = getSupabaseAdmin();

  const { data: batches, error: batchError } = await supabase
    .from("batches")
    .select("*")
    .order("created_at", { ascending: false });
  if (batchError) throw batchError;

  const { data: leads, error: leadError } = await supabase
    .from("leads")
    .select("batch_id, reply_status");
  if (leadError) throw leadError;

  const countsByBatch = new Map<string, LeadStatusCounts>();
  for (const lead of leads ?? []) {
    const counts = countsByBatch.get(lead.batch_id) ?? {};
    counts[lead.reply_status] = (counts[lead.reply_status] ?? 0) + 1;
    countsByBatch.set(lead.batch_id, counts);
  }

  return (batches ?? []).map((batch) => {
    const statusCounts = countsByBatch.get(batch.id) ?? {};
    const leadCount = Object.values(statusCounts).reduce((a, b) => a + b, 0);
    return { ...batch, statusCounts, leadCount };
  });
}

// A batch/lead-list detail view -- the list's own metadata plus every lead
// in it, so clicking a lead-list tile actually lands somewhere instead of
// being a dead click.
export async function getBatchById(
  id: string
): Promise<(Batch & { statusCounts: LeadStatusCounts; leadCount: number; leads: Lead[] }) | null> {
  if (!isUuid(id)) return null;
  const supabase = getSupabaseAdmin();
  const { data: batch, error: batchError } = await supabase
    .from("batches")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (batchError) throw batchError;
  if (!batch) return null;

  const { data: leads, error: leadError } = await supabase
    .from("leads")
    .select(LEAD_LIST_COLUMNS)
    .eq("batch_id", id)
    .order("last_event_at", { ascending: false, nullsFirst: false });
  if (leadError) throw leadError;

  const statusCounts: LeadStatusCounts = {};
  for (const lead of leads ?? []) {
    statusCounts[lead.reply_status] = (statusCounts[lead.reply_status] ?? 0) + 1;
  }

  return { ...batch, statusCounts, leadCount: (leads ?? []).length, leads: leads ?? [] };
}

export type Lead = {
  id: string;
  email: string;
  company: string | null;
  domain: string;
  region: string | null;
  reply_status: string;
  last_reply_at: string | null;
  last_event_type: string | null;
  last_event_at: string | null;
  emails_sent_count: number;
  pushed_to_instantly: boolean;
  batch_id: string;
};

const LEAD_LIST_COLUMNS =
  "id, email, company, domain, region, reply_status, last_reply_at, last_event_type, last_event_at, emails_sent_count, pushed_to_instantly, batch_id";

export type LeadListParams = {
  filterStatus?: string;
  search?: string;
  sort?: "last_event_at" | "email" | "company" | "emails_sent_count";
  sortDir?: "asc" | "desc";
  page?: number; // 1-indexed
  pageSize?: number;
};

export async function getLeadsPage(
  params: LeadListParams = {}
): Promise<{ leads: Lead[]; total: number }> {
  const supabase = getSupabaseAdmin();
  const sort = params.sort ?? "last_event_at";
  const sortDir = params.sortDir ?? "desc";
  const page = Math.max(1, params.page ?? 1);
  const pageSize = params.pageSize ?? 50;
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;

  let query = supabase
    .from("leads")
    .select(LEAD_LIST_COLUMNS, { count: "exact" })
    .order(sort, { ascending: sortDir === "asc", nullsFirst: false });

  if (params.filterStatus) {
    query = query.eq("reply_status", params.filterStatus);
  }
  if (params.search) {
    const term = params.search.trim();
    if (term) {
      query = query.or(`email.ilike.%${term}%,company.ilike.%${term}%,domain.ilike.%${term}%`);
    }
  }

  const { data, error, count } = await query.range(from, to);
  if (error) throw error;
  return { leads: data ?? [], total: count ?? 0 };
}

// Kept for callers that just want "all of them, roughly" (e.g. Pipeline,
// which buckets by stage rather than paging) -- getLeadsPage is the one
// with real pagination/search/sort for the Leads table itself.
export async function getLeads(filterStatus?: string): Promise<Lead[]> {
  const { leads } = await getLeadsPage({ filterStatus, pageSize: 500 });
  return leads;
}

export type LeadDetail = Lead & {
  created_at: string;
  first_name: string | null;
  last_name: string | null;
  city: string | null;
  phone: string | null;
  website: string | null;
  instantly_list_id: string | null;
  last_reply_text: string | null;
  last_reply_subject: string | null;
  follow_up_count: number;
  meeting_booked_at: string | null;
  list_name: string | null;
};

export async function getLeadById(id: string): Promise<LeadDetail | null> {
  if (!isUuid(id)) return null;
  const supabase = getSupabaseAdmin();
  const { data: lead, error } = await supabase
    .from("leads")
    .select(
      "id, email, company, domain, region, city, phone, website, reply_status, last_reply_at, last_reply_text, last_reply_subject, last_event_type, last_event_at, emails_sent_count, follow_up_count, meeting_booked_at, pushed_to_instantly, instantly_list_id, batch_id, created_at, first_name, last_name"
    )
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  if (!lead) return null;

  let listName: string | null = null;
  if (lead.batch_id) {
    const { data: batch } = await supabase
      .from("batches")
      .select("list_name")
      .eq("id", lead.batch_id)
      .maybeSingle();
    listName = batch?.list_name ?? null;
  }

  return { ...lead, list_name: listName };
}

export async function getEventsForLead(email: string) {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("webhook_events")
    .select("id, received_at, event_type, processed")
    .eq("lead_email", email)
    .order("received_at", { ascending: false });
  if (error) throw error;
  return data ?? [];
}

// -- Correspondence (actual sent/received email content) --------------------
// The Activity timeline above only shows event_type + timestamp -- useful as
// an audit trail, useless for "what did we actually say to this person."
// Instantly's webhook payload already carries the fully-rendered (spintax
// resolved) subject/HTML for every send, and the reply text for every
// reply -- both already land in webhook_events.payload and go completely
// unused today. Derived at read time (same pattern as getAccountMetrics'
// email_account parsing) rather than a new table/columns -- no ingestion
// change needed, and it retroactively covers everything already sent.
export type CorrespondenceItem = {
  id: string;
  received_at: string;
  direction: "sent" | "reply";
  subject: string | null;
  body: string | null; // plain text, HTML tags stripped
  emailAccount: string | null; // which inbox sent it (sent only)
  step: number | null; // sequence step, 1-indexed (sent only)
};

function htmlToPlainText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/div>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export async function getLeadCorrespondence(email: string): Promise<CorrespondenceItem[]> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("webhook_events")
    .select("id, received_at, event_type, payload")
    .eq("lead_email", email)
    .in("event_type", ["email_sent", "reply_received", "auto_reply_received"])
    .order("received_at", { ascending: false });
  if (error) throw error;

  return (data ?? []).map((row): CorrespondenceItem => {
    const p = row.payload ?? {};
    if (row.event_type === "email_sent") {
      return {
        id: row.id,
        received_at: row.received_at,
        direction: "sent",
        subject: p.email_subject ?? null,
        body: p.email_html ? htmlToPlainText(p.email_html) : null,
        emailAccount: p.email_account ?? null,
        step: typeof p.step === "number" ? p.step : null,
      };
    }
    return {
      id: row.id,
      received_at: row.received_at,
      direction: "reply",
      subject: p.reply_subject ?? null,
      body: p.reply_text ?? null,
      emailAccount: null,
      step: null,
    };
  });
}

export type CompanyRollup = {
  domain: string;
  company: string | null;
  leadCount: number;
  repliedCount: number;
  interestedCount: number;
};

export async function getCompanies(): Promise<CompanyRollup[]> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase.from("leads").select("domain, company, reply_status");
  if (error) throw error;

  const byDomain = new Map<string, CompanyRollup>();
  for (const row of data ?? []) {
    const existing = byDomain.get(row.domain) ?? {
      domain: row.domain,
      company: row.company,
      leadCount: 0,
      repliedCount: 0,
      interestedCount: 0,
    };
    existing.leadCount += 1;
    if (row.reply_status !== "none") existing.repliedCount += 1;
    if (["interested", "meeting_booked", "meeting_completed"].includes(row.reply_status)) {
      existing.interestedCount += 1;
    }
    if (!existing.company && row.company) existing.company = row.company;
    byDomain.set(row.domain, existing);
  }

  return Array.from(byDomain.values()).sort((a, b) => b.leadCount - a.leadCount);
}

// Every lead at a given domain -- what a company row actually links to.
export async function getLeadsForDomain(domain: string): Promise<Lead[]> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("leads")
    .select(LEAD_LIST_COLUMNS)
    .eq("domain", domain)
    .order("last_event_at", { ascending: false, nullsFirst: false });
  if (error) throw error;
  return data ?? [];
}

export type Kpis = {
  totalLeads: number;
  totalCampaigns: number;
  repliedCount: number;
  interestedCount: number;
  meetingsBooked: number;
  emailsSent: number;
};

export async function getKpis(): Promise<Kpis> {
  const supabase = getSupabaseAdmin();
  const [{ data: leads, error: leadError }, { count: campaignCount, error: batchError }] =
    await Promise.all([
      supabase.from("leads").select("reply_status, emails_sent_count"),
      supabase.from("batches").select("id", { count: "exact", head: true }),
    ]);
  if (leadError) throw leadError;
  if (batchError) throw batchError;

  let repliedCount = 0;
  let interestedCount = 0;
  let meetingsBooked = 0;
  let emailsSent = 0;
  for (const row of leads ?? []) {
    if (row.reply_status !== "none") repliedCount += 1;
    if (["interested", "meeting_booked", "meeting_completed"].includes(row.reply_status)) {
      interestedCount += 1;
    }
    if (row.reply_status === "meeting_booked" || row.reply_status === "meeting_completed") {
      meetingsBooked += 1;
    }
    emailsSent += row.emails_sent_count ?? 0;
  }

  return {
    totalLeads: leads?.length ?? 0,
    totalCampaigns: campaignCount ?? 0,
    repliedCount,
    interestedCount,
    meetingsBooked,
    emailsSent,
  };
}

export const PIPELINE_STAGES: { key: string; label: string }[] = [
  { key: "none", label: "No reply yet" },
  { key: "neutral", label: "Neutral reply" },
  { key: "interested", label: "Interested" },
  { key: "meeting_booked", label: "Meeting booked" },
  { key: "meeting_completed", label: "Meeting completed" },
  { key: "not_interested", label: "Not interested" },
  { key: "closed", label: "Closed" },
];

export async function getPipeline(): Promise<Record<string, Lead[]>> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("leads")
    .select(LEAD_LIST_COLUMNS)
    .order("last_event_at", { ascending: false, nullsFirst: false });
  if (error) throw error;

  const byStage: Record<string, Lead[]> = {};
  for (const lead of data ?? []) {
    byStage[lead.reply_status] = [...(byStage[lead.reply_status] ?? []), lead];
  }
  return byStage;
}

export async function getLeadStatusSummary(): Promise<LeadStatusCounts> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase.from("leads").select("reply_status");
  if (error) throw error;
  const counts: LeadStatusCounts = {};
  for (const row of data ?? []) {
    counts[row.reply_status] = (counts[row.reply_status] ?? 0) + 1;
  }
  return counts;
}

export type FollowUpDueLead = {
  id: string;
  email: string;
  company: string | null;
  last_email_sent_at: string | null;
  follow_up_count: number;
};

export async function getFollowUpDue(): Promise<FollowUpDueLead[]> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("leads_due_for_follow_up")
    .select("id, email, company, last_email_sent_at, follow_up_count")
    .order("last_email_sent_at", { ascending: true });
  if (error) throw error;
  return data ?? [];
}

export type AccountHealth = {
  email: string;
  warmup_score: number | null;
  daily_limit: number | null;
  status: string | null;
  synced_at: string;
};

export async function getLatestAccountHealth(): Promise<AccountHealth[]> {
  const supabase = getSupabaseAdmin();
  // Append-only history table -- fetch recent rows and keep the newest per
  // email in JS. Fine at this data volume (a handful of sending accounts).
  const { data, error } = await supabase
    .from("email_account_health")
    .select("email, warmup_score, daily_limit, status, synced_at")
    .order("synced_at", { ascending: false })
    .limit(200);
  if (error) throw error;

  const latestByEmail = new Map<string, AccountHealth>();
  for (const row of data ?? []) {
    if (!latestByEmail.has(row.email)) {
      latestByEmail.set(row.email, row);
    }
  }
  return Array.from(latestByEmail.values());
}

export type WebhookEvent = {
  id: string;
  received_at: string;
  event_type: string;
  lead_email: string | null;
  processed: boolean;
  processing_error: string | null;
  matched_lead_id: string | null;
};

export async function getRecentWebhookEvents(limit = 100): Promise<WebhookEvent[]> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("webhook_events")
    .select("id, received_at, event_type, lead_email, processed, processing_error, matched_lead_id")
    .order("received_at", { ascending: false })
    .limit(limit);
  if (error) throw error;
  return data ?? [];
}

// -- Campaigns (the real, manually-created-and-launched Instantly campaigns
// -- see dashboard/app/api/webhooks/instantly/route.ts for how a row gets
// created; there's no signal for a campaign existing until it first sends).

export type Campaign = {
  id: string;
  name: string | null;
  status: string | null;
  first_seen_at: string;
  last_synced_at: string | null;
};

export async function getCampaigns(): Promise<
  (Campaign & { leadCount: number; repliedCount: number })[]
> {
  const supabase = getSupabaseAdmin();

  const [{ data: campaigns, error: campaignError }, { data: events, error: eventError }] =
    await Promise.all([
      supabase.from("campaigns").select("*").order("first_seen_at", { ascending: false }),
      supabase
        .from("webhook_events")
        .select("campaign_id, matched_lead_id, event_type")
        .not("campaign_id", "is", null),
    ]);
  if (campaignError) throw campaignError;
  if (eventError) throw eventError;

  const leadsByCampaign = new Map<string, Set<string>>();
  const repliedByCampaign = new Map<string, Set<string>>();
  for (const e of events ?? []) {
    if (!e.campaign_id || !e.matched_lead_id) continue;
    const leadSet = leadsByCampaign.get(e.campaign_id) ?? new Set<string>();
    leadSet.add(e.matched_lead_id);
    leadsByCampaign.set(e.campaign_id, leadSet);

    if (e.event_type !== "email_sent") {
      const repliedSet = repliedByCampaign.get(e.campaign_id) ?? new Set<string>();
      repliedSet.add(e.matched_lead_id);
      repliedByCampaign.set(e.campaign_id, repliedSet);
    }
  }

  return (campaigns ?? []).map((c) => ({
    ...c,
    leadCount: leadsByCampaign.get(c.id)?.size ?? 0,
    repliedCount: repliedByCampaign.get(c.id)?.size ?? 0,
  }));
}

export type CampaignDetail = Campaign & {
  leadCount: number;
  repliedCount: number;
  leads: Lead[];
};

// A single campaign's own metadata plus every lead it's touched, resolved
// the same way getCampaigns() rolls up counts (via webhook_events.campaign_id
// -- leads has no direct campaign_id column, a campaign is only knowable
// through the events it's fired). Clicking a campaigns-table row lands here.
export async function getCampaignById(id: string): Promise<CampaignDetail | null> {
  const supabase = getSupabaseAdmin();
  const { data: campaign, error: campaignError } = await supabase
    .from("campaigns")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (campaignError) throw campaignError;
  if (!campaign) return null;

  const { data: events, error: eventError } = await supabase
    .from("webhook_events")
    .select("matched_lead_id, event_type")
    .eq("campaign_id", id)
    .not("matched_lead_id", "is", null);
  if (eventError) throw eventError;

  const leadIds = Array.from(new Set((events ?? []).map((e) => e.matched_lead_id).filter((v): v is string => !!v)));
  const repliedIds = new Set(
    (events ?? []).filter((e) => e.event_type !== "email_sent" && e.matched_lead_id).map((e) => e.matched_lead_id)
  );

  let leads: Lead[] = [];
  if (leadIds.length > 0) {
    const { data, error } = await supabase
      .from("leads")
      .select(LEAD_LIST_COLUMNS)
      .in("id", leadIds)
      .order("last_event_at", { ascending: false, nullsFirst: false });
    if (error) throw error;
    leads = data ?? [];
  }

  return { ...campaign, leadCount: leadIds.length, repliedCount: repliedIds.size, leads };
}

// -- Deliverability trends (Email health page) --------------------------
// All derived from webhook_events, which already has a timestamped record
// of every email_sent/email_bounced/reply_received -- no dependency on
// Instantly's analytics endpoints, which 404 with no working params (see
// INSTANTLY_API_LEARNINGS.md). One real source of truth, already stored.

export type DailyCounts = {
  date: string; // YYYY-MM-DD
  sent: number;
  replies: number;
  bounced: number;
};

export async function getDeliverabilityTrend(days = 30): Promise<DailyCounts[]> {
  const supabase = getSupabaseAdmin();
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

  const { data, error } = await supabase
    .from("webhook_events")
    .select("event_type, received_at")
    .gte("received_at", since)
    .in("event_type", ["email_sent", "email_bounced", "reply_received", "auto_reply_received"]);
  if (error) throw error;

  const byDay = new Map<string, DailyCounts>();
  const dayKey = (iso: string) => iso.slice(0, 10);

  // Pre-fill every day in range so the chart doesn't have gaps for
  // zero-activity days -- a line/bar chart with missing days misreads as
  // "no data" rather than "zero".
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(Date.now() - i * 24 * 60 * 60 * 1000);
    const key = d.toISOString().slice(0, 10);
    byDay.set(key, { date: key, sent: 0, replies: 0, bounced: 0 });
  }

  for (const row of data ?? []) {
    const key = dayKey(row.received_at);
    const entry = byDay.get(key);
    if (!entry) continue; // outside the pre-filled range (clock skew edge case)
    if (row.event_type === "email_sent") entry.sent += 1;
    else if (row.event_type === "email_bounced") entry.bounced += 1;
    else if (row.event_type === "reply_received" || row.event_type === "auto_reply_received")
      entry.replies += 1;
  }

  return Array.from(byDay.values());
}

export type WarmupTrendPoint = { date: string; email: string; warmup_score: number | null };

export async function getWarmupTrend(days = 30): Promise<WarmupTrendPoint[]> {
  const supabase = getSupabaseAdmin();
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await supabase
    .from("email_account_health")
    .select("email, warmup_score, synced_at")
    .gte("synced_at", since)
    .order("synced_at", { ascending: true });
  if (error) throw error;
  return (data ?? []).map((r) => ({
    date: r.synced_at.slice(0, 10),
    email: r.email,
    warmup_score: r.warmup_score,
  }));
}

// -- KPI trend deltas (Dashboard) ----------------------------------------
// "This many, up/down from last week" -- a bare count with no comparison
// tells you nothing about direction. Computed from the same webhook_events
// table as the deliverability trend above.

export type KpiDelta = { current: number; previous: number; pctChange: number | null };

export async function getKpiDeltas(): Promise<{
  emailsSent: KpiDelta;
  replies: KpiDelta;
  newLeads: KpiDelta;
}> {
  const supabase = getSupabaseAdmin();
  const now = Date.now();
  const weekAgo = new Date(now - 7 * 24 * 60 * 60 * 1000).toISOString();
  const twoWeeksAgo = new Date(now - 14 * 24 * 60 * 60 * 1000).toISOString();

  const [{ data: events }, { data: leads }] = await Promise.all([
    supabase
      .from("webhook_events")
      .select("event_type, received_at")
      .gte("received_at", twoWeeksAgo)
      .in("event_type", ["email_sent", "reply_received", "auto_reply_received"]),
    supabase.from("leads").select("created_at").gte("created_at", twoWeeksAgo),
  ]);

  const bucket = (rows: { at: string }[] | undefined) => {
    let current = 0;
    let previous = 0;
    for (const r of rows ?? []) {
      if (r.at >= weekAgo) current += 1;
      else previous += 1;
    }
    return { current, previous };
  };

  const delta = (b: { current: number; previous: number }): KpiDelta => ({
    ...b,
    pctChange: b.previous === 0 ? null : Math.round(((b.current - b.previous) / b.previous) * 100),
  });

  const sentRows = (events ?? [])
    .filter((e) => e.event_type === "email_sent")
    .map((e) => ({ at: e.received_at }));
  const replyRows = (events ?? [])
    .filter((e) => e.event_type === "reply_received" || e.event_type === "auto_reply_received")
    .map((e) => ({ at: e.received_at }));
  const leadRows = (leads ?? []).map((l) => ({ at: l.created_at }));

  return {
    emailsSent: delta(bucket(sentRows)),
    replies: delta(bucket(replyRows)),
    newLeads: delta(bucket(leadRows)),
  };
}

// -- Global search --------------------------------------------------------

export type SearchResult = {
  type: "lead" | "company";
  id: string; // lead id, or domain for a company (companies have no id column)
  label: string;
  sublabel: string | null;
};

export async function searchAll(term: string): Promise<SearchResult[]> {
  const q = term.trim();
  if (!q) return [];
  const supabase = getSupabaseAdmin();

  // Fetch a wider set of matching leads than we'll show, so it can also be
  // rolled up into distinct companies -- typing a company name should
  // surface the company page, not just a pile of its individual leads.
  const { data: matches, error } = await supabase
    .from("leads")
    .select("id, email, company, domain")
    .or(`email.ilike.%${q}%,company.ilike.%${q}%,domain.ilike.%${q}%`)
    .limit(40);
  if (error) throw error;

  const seenDomains = new Set<string>();
  const companyResults: SearchResult[] = [];
  for (const l of matches ?? []) {
    if (seenDomains.has(l.domain)) continue;
    seenDomains.add(l.domain);
    companyResults.push({
      type: "company",
      id: l.domain,
      label: l.company ?? l.domain,
      sublabel: l.company ? l.domain : null,
    });
    if (companyResults.length >= 3) break;
  }

  const leadResults: SearchResult[] = (matches ?? []).slice(0, 8).map((l) => ({
    type: "lead",
    id: l.id,
    label: l.email,
    sublabel: l.company ?? l.domain,
  }));

  return [...companyResults, ...leadResults].slice(0, 8);
}

// -- Per-account deliverability (Email health redesign) -------------------
// The old health page showed warmup score + daily limit per account, which
// doesn't answer the actual question: which inbox should I pause? This
// does -- send volume, reply rate, and bounce rate PER ACCOUNT, so problem
// accounts sort to the top. email_account isn't a first-class column on
// webhook_events (it's in the raw payload jsonb) -- parsed in JS here since
// volume is low; revisit with a real column if this ever gets slow.

export type AccountMetrics = {
  email: string;
  warmupScore: number | null;
  dailyLimit: number | null;
  status: string | null;
  sent7d: number;
  sent30d: number;
  replies30d: number;
  bounced30d: number;
  replyRate: number | null; // % of sent that got a reply, last 30d
  bounceRate: number | null; // % of sent that bounced, last 30d
};

export async function getAccountMetrics(): Promise<AccountMetrics[]> {
  const supabase = getSupabaseAdmin();
  const since30 = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const since7 = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

  const [{ data: health }, { data: events }] = await Promise.all([
    supabase
      .from("email_account_health")
      .select("email, warmup_score, daily_limit, status, synced_at")
      .order("synced_at", { ascending: false }),
    supabase
      .from("webhook_events")
      .select("event_type, received_at, payload")
      .gte("received_at", since30)
      .in("event_type", ["email_sent", "email_bounced", "reply_received", "auto_reply_received"]),
  ]);

  const latestHealthByEmail = new Map<string, AccountMetrics>();
  for (const row of health ?? []) {
    if (latestHealthByEmail.has(row.email)) continue;
    latestHealthByEmail.set(row.email, {
      email: row.email,
      warmupScore: row.warmup_score,
      dailyLimit: row.daily_limit,
      status: row.status,
      sent7d: 0,
      sent30d: 0,
      replies30d: 0,
      bounced30d: 0,
      replyRate: null,
      bounceRate: null,
    });
  }

  const ensure = (email: string) => {
    let m = latestHealthByEmail.get(email);
    if (!m) {
      m = {
        email,
        warmupScore: null,
        dailyLimit: null,
        status: null,
        sent7d: 0,
        sent30d: 0,
        replies30d: 0,
        bounced30d: 0,
        replyRate: null,
        bounceRate: null,
      };
      latestHealthByEmail.set(email, m);
    }
    return m;
  };

  for (const row of events ?? []) {
    const email: string | undefined = (row.payload as any)?.email_account;
    if (!email) continue;
    const m = ensure(email);
    if (row.event_type === "email_sent") {
      m.sent30d += 1;
      if (row.received_at >= since7) m.sent7d += 1;
    } else if (row.event_type === "email_bounced") {
      m.bounced30d += 1;
    } else if (row.event_type === "reply_received" || row.event_type === "auto_reply_received") {
      m.replies30d += 1;
    }
  }

  for (const m of latestHealthByEmail.values()) {
    m.replyRate = m.sent30d > 0 ? Math.round((m.replies30d / m.sent30d) * 1000) / 10 : null;
    m.bounceRate = m.sent30d > 0 ? Math.round((m.bounced30d / m.sent30d) * 1000) / 10 : null;
  }

  // Worst bounce rate first -- the accounts that need a look sort to the top.
  return Array.from(latestHealthByEmail.values()).sort(
    (a, b) => (b.bounceRate ?? -1) - (a.bounceRate ?? -1)
  );
}

// -- "Needs attention" digest (Dashboard) ----------------------------------
// The "self-sustaining sales system" ask: surface what actually needs a
// human decision right now, instead of making the user go hunting for it
// across five pages. Every item here links straight to the thing to act on.

export type AttentionItem = {
  kind: "follow_up" | "stale_interested" | "account_error" | "pending_draft";
  count: number;
  label: string;
  href: string;
};

export async function getNeedsAttention(): Promise<AttentionItem[]> {
  const supabase = getSupabaseAdmin();
  const items: AttentionItem[] = [];

  const { count: followUpCount } = await supabase
    .from("leads_due_for_follow_up")
    .select("id", { count: "exact", head: true });
  if ((followUpCount ?? 0) > 0) {
    items.push({
      kind: "follow_up",
      count: followUpCount!,
      label: `${followUpCount} lead${followUpCount === 1 ? "" : "s"} due for a 45-day follow-up`,
      href: "/follow-up",
    });
  }

  // Interested/meeting-booked leads gone quiet for 3+ days -- easy to lose
  // track of a hot lead once it drops off the top of the Pipeline board.
  const staleSince = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString();
  const { count: staleCount } = await supabase
    .from("leads")
    .select("id", { count: "exact", head: true })
    .in("reply_status", ["interested", "meeting_booked"])
    .lt("last_event_at", staleSince);
  if ((staleCount ?? 0) > 0) {
    items.push({
      kind: "stale_interested",
      count: staleCount!,
      label: `${staleCount} interested lead${staleCount === 1 ? "" : "s"} gone quiet for 3+ days`,
      href: "/leads?status=interested",
    });
  }

  const errorSince = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const { count: errorCount } = await supabase
    .from("webhook_events")
    .select("id", { count: "exact", head: true })
    .eq("event_type", "account_error")
    .gte("received_at", errorSince);
  if ((errorCount ?? 0) > 0) {
    items.push({
      kind: "account_error",
      count: errorCount!,
      label: `${errorCount} sending account error${errorCount === 1 ? "" : "s"} in the last 7 days`,
      href: "/webhooks",
    });
  }

  const { count: pendingCount } = await supabase
    .from("agent_actions")
    .select("id", { count: "exact", head: true })
    .eq("status", "pending");
  if ((pendingCount ?? 0) > 0) {
    items.push({
      kind: "pending_draft",
      count: pendingCount!,
      label: `${pendingCount} Slack-drafted repl${pendingCount === 1 ? "y" : "ies"} awaiting your approve/reject`,
      href: "/webhooks",
    });
  }

  return items;
}

// -- Pending Slack-agent approvals ------------------------------------------
// "Needs attention" links a pending-approvals count to /webhooks -- this is
// what actually renders there. Read-only: approve/reject stays in Slack
// (dashboard/app/api/slack/interactions/route.ts), matching the standing
// rule that every agent action requires explicit human approval there, not
// a second execute button living here too.

export type PendingAgentAction = {
  id: string;
  created_at: string;
  lead_id: string | null;
  lead_email: string | null;
  instruction: string | null;
  action_type: string;
  requested_by_slack_user: string | null;
};

export async function getPendingAgentActions(): Promise<PendingAgentAction[]> {
  const supabase = getSupabaseAdmin();
  const { data: actions, error } = await supabase
    .from("agent_actions")
    .select("id, created_at, lead_id, instruction, action_type, requested_by_slack_user")
    .eq("status", "pending")
    .order("created_at", { ascending: false });
  if (error) throw error;
  if (!actions || actions.length === 0) return [];

  const leadIds = Array.from(new Set(actions.map((a) => a.lead_id).filter((v): v is string => !!v)));
  let emailById = new Map<string, string>();
  if (leadIds.length > 0) {
    const { data: leads, error: leadError } = await supabase
      .from("leads")
      .select("id, email")
      .in("id", leadIds);
    if (leadError) throw leadError;
    emailById = new Map((leads ?? []).map((l) => [l.id, l.email]));
  }

  return actions.map((a) => ({
    ...a,
    lead_email: a.lead_id ? emailById.get(a.lead_id) ?? null : null,
  }));
}

// -- Lead notes -------------------------------------------------------------

export type LeadNote = { id: string; note: string; created_at: string };

export async function getLeadNotes(leadId: string): Promise<LeadNote[]> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("lead_notes")
    .select("id, note, created_at")
    .eq("lead_id", leadId)
    .order("created_at", { ascending: false });
  if (error) {
    // Fails closed to "no notes" rather than crashing the whole lead detail
    // page if the lead_notes table hasn't been created yet (schema.sql's
    // migration step is manual, run separately -- see the internal build log). A
    // missing feature shouldn't take down an unrelated page.
    console.error("getLeadNotes failed (has the migration run?)", error);
    return [];
  }
  return data ?? [];
}

export async function addLeadNote(leadId: string, note: string): Promise<void> {
  const supabase = getSupabaseAdmin();
  const { error } = await supabase.from("lead_notes").insert({ lead_id: leadId, note });
  if (error) throw error;
}
