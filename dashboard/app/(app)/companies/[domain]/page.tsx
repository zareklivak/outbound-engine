import { notFound } from "next/navigation";
import { getLeadsForDomain } from "@/lib/queries";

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

export default async function CompanyDetailPage({
  params,
}: {
  params: Promise<{ domain: string }>;
}) {
  const { domain: rawDomain } = await params;
  const domain = decodeURIComponent(rawDomain);
  const leads = await getLeadsForDomain(domain);
  if (leads.length === 0) notFound();

  const company = leads.find((l) => l.company)?.company ?? null;
  const replied = leads.filter((l) => l.reply_status !== "none").length;
  const interested = leads.filter((l) =>
    ["interested", "meeting_booked", "meeting_completed"].includes(l.reply_status)
  ).length;

  return (
    <main className="page">
      <a href="/companies" className="back-link">&larr; All companies</a>

      <div className="detail-header">
        <div>
          <h1>{company ?? domain}</h1>
          <p className="page-sub">{domain}</p>
        </div>
      </div>

      <div className="detail-grid">
        <div className="detail-field">
          <div className="field-label">Leads</div>
          <div className="field-value">{leads.length}</div>
        </div>
        <div className="detail-field">
          <div className="field-label">Replied</div>
          <div className="field-value">{replied}</div>
        </div>
        <div className="detail-field">
          <div className="field-label">Interested / booked</div>
          <div className="field-value">{interested}</div>
        </div>
      </div>

      <div className="section">
        <h3 className="section-title">Leads at this company</h3>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Email</th>
                <th>Status</th>
                <th>Last event</th>
                <th>When</th>
                <th>Emails sent</th>
              </tr>
            </thead>
            <tbody>
              {leads.map((l) => (
                <tr key={l.id}>
                  <td>
                    <a href={`/leads/${l.id}`} style={{ color: "inherit", textDecoration: "none" }}>
                      {l.email}
                    </a>
                  </td>
                  <td>
                    <span className={`status-pill ${l.reply_status}`}>{l.reply_status}</span>
                  </td>
                  <td>{l.last_event_type ?? "—"}</td>
                  <td>{fmt(l.last_event_at)}</td>
                  <td>{l.emails_sent_count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </main>
  );
}
