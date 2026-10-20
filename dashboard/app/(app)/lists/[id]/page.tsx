import { notFound } from "next/navigation";
import { getBatchById } from "@/lib/queries";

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

export default async function ListDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const batch = await getBatchById(id);
  if (!batch) notFound();

  const replied = Object.entries(batch.statusCounts)
    .filter(([status]) => status !== "none")
    .reduce((sum, [, count]) => sum + count, 0);
  const interested =
    (batch.statusCounts["interested"] ?? 0) +
    (batch.statusCounts["meeting_booked"] ?? 0) +
    (batch.statusCounts["meeting_completed"] ?? 0);

  return (
    <main className="page">
      <a href="/lists" className="back-link">&larr; All lead lists</a>

      <div className="detail-header">
        <div>
          <h1>{batch.list_name}</h1>
          <p className="page-sub">
            {batch.region} &middot; batch {batch.batch_number} &middot; imported {fmt(batch.created_at)}
          </p>
        </div>
        <span className={`badge ${batch.instantly_pushed ? "pushed" : "pending"}`}>
          {batch.instantly_pushed ? "pushed" : batch.dry_run ? "dry run" : "pending"}
        </span>
      </div>

      <div className="detail-grid">
        <div className="detail-field">
          <div className="field-label">Source file</div>
          <div className="field-value">{batch.source_file}</div>
        </div>
        <div className="detail-field">
          <div className="field-label">Instantly list id</div>
          <div className="field-value">{batch.instantly_list_id ?? "—"}</div>
        </div>
        <div className="detail-field">
          <div className="field-label">Leads</div>
          <div className="field-value">{batch.leadCount}</div>
        </div>
        <div className="detail-field">
          <div className="field-label">Replied</div>
          <div className="field-value">{replied}</div>
        </div>
        <div className="detail-field">
          <div className="field-label">Interested / booked</div>
          <div className="field-value">{interested}</div>
        </div>
        <div className="detail-field">
          <div className="field-label">Skipped (dup / no email)</div>
          <div className="field-value">{batch.skipped_exact_duplicate + batch.skipped_no_email}</div>
        </div>
        <div className="detail-field">
          <div className="field-label">Soft duplicates</div>
          <div className="field-value">{batch.soft_duplicate_count}</div>
        </div>
        <div className="detail-field">
          <div className="field-label">Row count (raw CSV)</div>
          <div className="field-value">{batch.row_count}</div>
        </div>
      </div>

      <div className="section">
        <h3 className="section-title">Leads in this list</h3>
        {batch.leads.length === 0 ? (
          <div className="empty-state">No leads in this batch.</div>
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
                  <th>Emails sent</th>
                </tr>
              </thead>
              <tbody>
                {batch.leads.map((l) => (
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
                    <td>{l.emails_sent_count}</td>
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
