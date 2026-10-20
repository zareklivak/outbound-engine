import { getRecentWebhookEvents, getPendingAgentActions } from "@/lib/queries";

export const dynamic = "force-dynamic";

function fmt(iso: string) {
  return new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  });
}

export default async function WebhooksPage() {
  const [events, pendingActions] = await Promise.all([
    getRecentWebhookEvents(),
    getPendingAgentActions(),
  ]);

  return (
    <main className="page">
      <h1>Event log</h1>
      <p className="page-sub">
        Raw feed of every Instantly webhook event received, most recent
        first. This is the audit trail everything else on this dashboard is
        derived from.
      </p>

      {pendingActions.length > 0 && (
        <div className="section">
          <h3 className="section-title">Pending Slack approvals</h3>
          <p className="page-sub" style={{ marginTop: "-0.5rem" }}>
            Approve or reject these in the Slack thread they were drafted in --
            this is visibility only, nothing executes from here.
          </p>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Requested</th>
                  <th>Lead</th>
                  <th>Instruction</th>
                  <th>Requested by</th>
                </tr>
              </thead>
              <tbody>
                {pendingActions.map((a) => (
                  <tr key={a.id}>
                    <td>{fmt(a.created_at)}</td>
                    <td>
                      {a.lead_id ? (
                        <a href={`/leads/${a.lead_id}`} style={{ color: "inherit", textDecoration: "none" }}>
                          {a.lead_email ?? a.lead_id}
                        </a>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td>{a.instruction ?? "—"}</td>
                    <td>{a.requested_by_slack_user ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <h3 className="section-title">Raw events</h3>

      {events.length === 0 ? (
        <div className="empty-state">
          No webhook events received yet. Once a campaign starts sending,
          events should start landing here.
        </div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Received</th>
                <th>Event</th>
                <th>Lead</th>
                <th>Processed</th>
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
                  <td>
                    {e.processed ? (
                      "yes"
                    ) : (
                      <span title={e.processing_error ?? ""} style={{ color: "var(--red)" }}>
                        no
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}
