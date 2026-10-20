import { notFound } from "next/navigation";
import { getEventsForLead, getLeadById, getLeadCorrespondence, getLeadNotes } from "@/lib/queries";
import NotesSection from "@/components/NotesSection";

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

export default async function LeadDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const lead = await getLeadById(id);
  if (!lead) notFound();

  const [events, notes, correspondence] = await Promise.all([
    getEventsForLead(lead.email),
    getLeadNotes(lead.id),
    getLeadCorrespondence(lead.email),
  ]);

  return (
    <main className="page">
      <a href="/leads" className="back-link">&larr; All leads</a>

      <div className="detail-header">
        <div>
          <h1>{lead.email}</h1>
          <p className="page-sub">
            {[lead.first_name, lead.last_name].filter(Boolean).join(" ") || "No name on file"}
            {lead.company ? ` at ${lead.company}` : ""}
          </p>
        </div>
        <span className={`status-pill ${lead.reply_status}`} style={{ fontSize: "0.85rem" }}>
          {lead.reply_status}
        </span>
      </div>

      <div className="detail-grid">
        <div className="detail-field">
          <div className="field-label">Company</div>
          <div className="field-value">{lead.company ?? "—"}</div>
        </div>
        <div className="detail-field">
          <div className="field-label">Domain</div>
          <div className="field-value">{lead.domain}</div>
        </div>
        <div className="detail-field">
          <div className="field-label">Region</div>
          <div className="field-value">{lead.region ?? "—"}</div>
        </div>
        <div className="detail-field">
          <div className="field-label">City</div>
          <div className="field-value">{lead.city ?? "—"}</div>
        </div>
        <div className="detail-field">
          <div className="field-label">Phone</div>
          <div className="field-value">{lead.phone ?? "—"}</div>
        </div>
        <div className="detail-field">
          <div className="field-label">Website</div>
          <div className="field-value">{lead.website ?? "—"}</div>
        </div>
        <div className="detail-field">
          <div className="field-label">Campaign / list</div>
          <div className="field-value">{lead.list_name ?? "—"}</div>
        </div>
        <div className="detail-field">
          <div className="field-label">Imported</div>
          <div className="field-value">{fmt(lead.created_at)}</div>
        </div>
        <div className="detail-field">
          <div className="field-label">Emails sent</div>
          <div className="field-value">{lead.emails_sent_count}</div>
        </div>
        <div className="detail-field">
          <div className="field-label">Follow-ups sent</div>
          <div className="field-value">{lead.follow_up_count}</div>
        </div>
        <div className="detail-field">
          <div className="field-label">Pushed to Instantly</div>
          <div className="field-value">{lead.pushed_to_instantly ? "yes" : "no"}</div>
        </div>
        <div className="detail-field">
          <div className="field-label">Meeting booked</div>
          <div className="field-value">{fmt(lead.meeting_booked_at)}</div>
        </div>
      </div>

      <div className="section">
        <h3 className="section-title">Notes</h3>
        <NotesSection leadId={lead.id} initialNotes={notes} />
      </div>

      <div className="section">
        <h3 className="section-title">Correspondence</h3>
        {correspondence.length === 0 ? (
          <div className="empty-state">Nothing sent or received yet.</div>
        ) : (
          <div className="correspondence-list">
            {correspondence.map((c) => (
              <div className={`correspondence-item ${c.direction}`} key={c.id}>
                <div className="correspondence-meta">
                  <span className={`badge ${c.direction === "sent" ? "pushed" : "pending"}`}>
                    {c.direction === "sent" ? "sent" : "reply"}
                  </span>
                  {c.emailAccount && <span>from {c.emailAccount}</span>}
                  {c.step && <span>step {c.step}</span>}
                  <span className="t-time">{fmt(c.received_at)}</span>
                </div>
                {c.subject && <div className="correspondence-subject">{c.subject}</div>}
                {c.body ? (
                  <div className="correspondence-body">{c.body}</div>
                ) : (
                  <div className="correspondence-body empty">No content captured for this event.</div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="section">
        <h3 className="section-title">Activity timeline</h3>
        {events.length === 0 ? (
          <div className="empty-state">No webhook events recorded for this lead yet.</div>
        ) : (
          <div className="timeline">
            {events.map((e) => (
              <div className="timeline-item" key={e.id}>
                <div className="t-event">{e.event_type}</div>
                <div className="t-time">{fmt(e.received_at)}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    </main>
  );
}
