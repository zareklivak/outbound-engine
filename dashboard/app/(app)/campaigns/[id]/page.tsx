import { notFound } from "next/navigation";
import { getCampaignById } from "@/lib/queries";

export const dynamic = "force-dynamic";

function fmt(iso: string | null) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export default async function CampaignDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const campaign = await getCampaignById(id);
  if (!campaign) notFound();

  return (
    <main className="page">
      <a href="/campaigns" className="back-link">&larr; All campaigns</a>

      <div className="detail-header">
        <div>
          <h1>{campaign.name ?? campaign.id}</h1>
          <p className="page-sub">Instantly campaign &middot; id {campaign.id}</p>
        </div>
        {campaign.status && <span className="badge pushed">{campaign.status}</span>}
      </div>

      <div className="detail-grid">
        <div className="detail-field">
          <div className="field-label">First seen</div>
          <div className="field-value">{fmt(campaign.first_seen_at)}</div>
        </div>
        <div className="detail-field">
          <div className="field-label">Last synced</div>
          <div className="field-value">{fmt(campaign.last_synced_at)}</div>
        </div>
        <div className="detail-field">
          <div className="field-label">Leads touched</div>
          <div className="field-value">{campaign.leadCount}</div>
        </div>
        <div className="detail-field">
          <div className="field-label">Replied</div>
          <div className="field-value">{campaign.repliedCount}</div>
        </div>
      </div>

      <div className="section">
        <h3 className="section-title">Leads in this campaign</h3>
        {campaign.leads.length === 0 ? (
          <div className="empty-state">
            No leads matched to this campaign yet -- events for it have arrived, but
            none carried a lead_email this system could match.
          </div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Email</th>
                  <th>Company</th>
                  <th>Status</th>
                  <th>Last event</th>
                  <th>When</th>
                </tr>
              </thead>
              <tbody>
                {campaign.leads.map((l) => (
                  <tr key={l.id}>
                    <td>
                      <a href={`/leads/${l.id}`} style={{ color: "inherit", textDecoration: "none" }}>
                        {l.email}
                      </a>
                    </td>
                    <td>{l.company ?? "—"}</td>
                    <td>
                      <span className={`status-pill ${l.reply_status}`}>{l.reply_status}</span>
                    </td>
                    <td>{l.last_event_type ?? "—"}</td>
                    <td>{fmt(l.last_event_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </main>
  );
}
