import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase";
import { listAccounts, listCampaigns } from "@/lib/instantly";

// Daily automated snapshot -- the "system of record" for outreach health and
// campaign changes over time (see the internal build log's 2026-08-19 entry). Triggered
// by Vercel Cron (see vercel.json), never by hand -- the whole point is to
// not depend on someone remembering to run outbound/sync_account_health.py,
// which is exactly the gap that let the sarah@ account warmup-score drop go
// unrecorded until it was investigated by hand on 2026-08-18.
//
// Two things happen here, independently (one failing doesn't block the
// other):
//   1. Email account health: one email_account_health row per account,
//      every run (this table is meant to be a real time series, not a
//      dedup'd "only when changed" log -- a flat trend line needs regular
//      points even when nothing moved).
//   2. Campaign versions: one campaign_versions row per campaign, but ONLY
//      when the fetched raw JSON actually differs from the last stored
//      version for that campaign_id -- this one *is* dedup'd, since the
//      point is a change history, not a daily snapshot flood.
//
// Auth: protected by Vercel's own CRON_SECRET convention -- when a
// `CRON_SECRET` env var is set, Vercel Cron automatically sends
// `Authorization: Bearer <CRON_SECRET>` on the scheduled invocation. Verify
// this is still accurate against Vercel's current docs before relying on it
// in production (same standard as everything else in this codebase --
// confirm against reality, not assume); manual testing can pass the same
// header by hand.

export const maxDuration = 60;

function unauthorized() {
  return NextResponse.json({ error: "unauthorized" }, { status: 401 });
}

export async function GET(req: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret) {
    const auth = req.headers.get("authorization");
    if (auth !== `Bearer ${cronSecret}`) return unauthorized();
  }

  const supabase = getSupabaseAdmin();
  const results: Record<string, unknown> = {};

  // -- 1. Email account health snapshot ------------------------------------
  try {
    const accounts = await listAccounts();
    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

    const { data: recentEvents } = await supabase
      .from("webhook_events")
      .select("event_type, payload")
      .gte("received_at", since24h)
      .in("event_type", ["email_sent", "email_bounced", "reply_received", "auto_reply_received"]);

    const byAccount = new Map<string, { sent: number; bounced: number; replied: number }>();
    for (const row of recentEvents ?? []) {
      const email: string | undefined = (row.payload as any)?.email_account;
      if (!email) continue;
      const entry = byAccount.get(email) ?? { sent: 0, bounced: 0, replied: 0 };
      if (row.event_type === "email_sent") entry.sent += 1;
      else if (row.event_type === "email_bounced") entry.bounced += 1;
      else entry.replied += 1;
      byAccount.set(email, entry);
    }

    const rows = accounts
      .filter((a: any) => a?.email)
      .map((a: any) => {
        const counts = byAccount.get(a.email) ?? { sent: 0, bounced: 0, replied: 0 };
        return {
          email: a.email,
          warmup_score: a.stat_warmup_score ?? null,
          daily_sent_count: counts.sent,
          daily_limit: a.daily_limit ?? null,
          bounce_rate: counts.sent > 0 ? Math.round((counts.bounced / counts.sent) * 1000) / 10 : null,
          status: a.status === 1 ? "active" : String(a.status),
          raw: a,
        };
      });

    if (rows.length > 0) {
      const { error } = await supabase.from("email_account_health").insert(rows);
      if (error) throw error;
    }
    results.health = { synced: rows.length };
  } catch (err) {
    console.error("daily-sync: health snapshot failed", err);
    results.health = { error: String(err) };
  }

  // -- 2. Campaign version diffing -----------------------------------------
  try {
    const campaigns = await listCampaigns();
    let versioned = 0;

    for (const c of campaigns) {
      if (!c?.id) continue;

      // Make sure the campaign row itself exists (webhook-driven insertion
      // only happens once a campaign starts sending -- this is a backstop
      // for campaigns that exist but haven't sent yet, e.g. a fresh Draft).
      const { data: existing } = await supabase
        .from("campaigns")
        .select("id")
        .eq("id", c.id)
        .maybeSingle();

      if (!existing) {
        await supabase.from("campaigns").insert({
          id: c.id,
          name: c.name ?? null,
          status: c.status != null ? String(c.status) : null,
          last_synced_at: new Date().toISOString(),
          raw: c,
        });
      } else {
        await supabase
          .from("campaigns")
          .update({
            name: c.name ?? null,
            status: c.status != null ? String(c.status) : null,
            last_synced_at: new Date().toISOString(),
            raw: c,
          })
          .eq("id", c.id);
      }

      const { data: lastVersion } = await supabase
        .from("campaign_versions")
        .select("raw")
        .eq("campaign_id", c.id)
        .order("captured_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      const changed = !lastVersion || JSON.stringify(lastVersion.raw) !== JSON.stringify(c);
      if (changed) {
        await supabase.from("campaign_versions").insert({
          campaign_id: c.id,
          trigger: lastVersion ? "daily_sync" : "created",
          raw: c,
        });
        versioned += 1;
      }
    }
    results.campaignVersions = { checked: campaigns.length, newVersions: versioned };
  } catch (err) {
    console.error("daily-sync: campaign version sync failed", err);
    results.campaignVersions = { error: String(err) };
  }

  return NextResponse.json({ ok: true, ranAt: new Date().toISOString(), ...results });
}
