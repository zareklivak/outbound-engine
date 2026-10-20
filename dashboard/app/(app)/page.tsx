import {
  getKpis,
  getKpiDeltas,
  getRecentWebhookEvents,
  getBatchesWithStatusCounts,
  getDeliverabilityTrend,
  getNeedsAttention,
  type KpiDelta,
} from "@/lib/queries";
import { DeliverabilityChart } from "@/components/charts";

export const dynamic = "force-dynamic";

function fmt(iso: string) {
  return new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function Trend({ delta }: { delta: KpiDelta }) {
  if (delta.pctChange === null) {
    return <span className="kpi-trend flat">new this week</span>;
  }
  if (delta.pctChange === 0) {
    return <span className="kpi-trend flat">flat vs last week</span>;
  }
  const up = delta.pctChange > 0;
  return (
    <span className={`kpi-trend ${up ? "up" : "down"}`}>
      {up ? "↑" : "↓"} {Math.abs(delta.pctChange)}% vs last week
    </span>
  );
}

export default async function DashboardPage() {
  const [kpis, deltas, events, batches, trend, attention] = await Promise.all([
    getKpis(),
    getKpiDeltas(),
    getRecentWebhookEvents(8),
    getBatchesWithStatusCounts(),
    getDeliverabilityTrend(30),
    getNeedsAttention(),
  ]);

  const replyRate = kpis.totalLeads > 0 ? Math.round((kpis.repliedCount / kpis.totalLeads) * 100) : 0;
  const recentBatches = batches.slice(0, 4);

  return (
    <main className="page">
      <h1>Dashboard</h1>
      <p className="page-sub">Overview across every campaign, lead, and reply.</p>

      {attention.length > 0 && (
        <div className="section">
          <h3 className="section-title">Needs attention</h3>
          <div className="attention-list">
            {attention.map((item) => (
              <a
                href={item.href}
                key={item.kind}
                className={`attention-item${item.kind === "account_error" ? " critical" : ""}`}
              >
                <span>{item.label}</span>
                <span className="attention-count">{item.count}</span>
              </a>
            ))}
          </div>
        </div>
      )}

      <div className="kpi-row">
        <a className="kpi-card" href="/leads">
          <div className="kpi-top">
            <span className="kpi-icon">👤</span>
          </div>
          <div className="kpi-value">{kpis.totalLeads}</div>
          <div className="kpi-label">Total leads</div>
          <Trend delta={deltas.newLeads} />
        </a>
        <a className="kpi-card" href="/lists">
          <div className="kpi-top">
            <span className="kpi-icon">📣</span>
          </div>
          <div className="kpi-value">{kpis.totalCampaigns}</div>
          <div className="kpi-label">Campaigns / lists</div>
        </a>
        <a className="kpi-card" href="/pipeline">
          <div className="kpi-top">
            <span className="kpi-icon">💬</span>
          </div>
          <div className="kpi-value">{replyRate}%</div>
          <div className="kpi-label">Reply rate</div>
          <Trend delta={deltas.replies} />
        </a>
        <a className="kpi-card" href="/leads?status=interested">
          <div className="kpi-top">
            <span className="kpi-icon">🌟</span>
          </div>
          <div className="kpi-value">{kpis.interestedCount}</div>
          <div className="kpi-label">Interested</div>
        </a>
        <a className="kpi-card" href="/leads?status=meeting_booked">
          <div className="kpi-top">
            <span className="kpi-icon">📅</span>
          </div>
          <div className="kpi-value">{kpis.meetingsBooked}</div>
          <div className="kpi-label">Meetings booked</div>
        </a>
        <a className="kpi-card" href="/health">
          <div className="kpi-top">
            <span className="kpi-icon">✉️</span>
          </div>
          <div className="kpi-value">{kpis.emailsSent}</div>
          <div className="kpi-label">Emails sent</div>
          <Trend delta={deltas.emailsSent} />
        </a>
      </div>

      <div className="section">
        <h3 className="section-title">Send &amp; reply activity, last 30 days</h3>
        <DeliverabilityChart data={trend} />
      </div>

      <div className="section">
        <h3 className="section-title">Recent lead lists</h3>
        {recentBatches.length === 0 ? (
          <div className="empty-state">No lists imported yet.</div>
        ) : (
          <div className="tile-row">
            {recentBatches.map((b) => (
              <a href={`/lists/${b.id}`} className="tile" key={b.id} style={{ textDecoration: "none", color: "inherit" }}>
                <span className={`badge ${b.instantly_pushed ? "pushed" : "pending"}`}>
                  {b.instantly_pushed ? "pushed" : b.dry_run ? "dry run" : "pending"}
                </span>
                <h3>{b.list_name}</h3>
                <div className="date">{b.region} &middot; {b.leadCount} leads</div>
              </a>
            ))}
          </div>
        )}
      </div>

      <div className="section">
        <h3 className="section-title">Recent activity</h3>
        {events.length === 0 ? (
          <div className="empty-state">No events yet -- nothing has sent from Instantly.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>When</th>
                  <th>Event</th>
                  <th>Lead</th>
                </tr>
              </thead>
              <tbody>
                {events.map((e) => (
                  <tr key={e.id}>
                    <td>{fmt(e.received_at)}</td>
                    <td>{e.event_type}</td>
                    <td>
                      {e.matched_lead_id ? (
                        <a href={`/leads/${e.matched_lead_id}`} style={{ color: "inherit", textDecoration: "none" }}>
                          {e.lead_email ?? "—"}
                        </a>
                      ) : (
                        e.lead_email ?? "—"
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="page-sub" style={{ marginTop: "0.75rem" }}>
          <a href="/webhooks">Full activity log &rarr;</a>
        </p>
      </div>
    </main>
  );
}
