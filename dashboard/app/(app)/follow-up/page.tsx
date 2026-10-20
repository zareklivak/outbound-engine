import { getFollowUpDue } from "@/lib/queries";

export const dynamic = "force-dynamic";

function daysSince(iso: string | null) {
  if (!iso) return "—";
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / (1000 * 60 * 60 * 24));
  return `${days}d ago`;
}

export default async function FollowUpPage() {
  const leads = await getFollowUpDue();

  return (
    <main className="page">
      <h1>Due for follow-up</h1>
      <p className="page-sub">
        Visibility only -- 45+ days since first send, no reply, fewer than 2
        follow-ups sent. Nothing here is sent automatically; this is a list
        to act on manually.
      </p>

      {leads.length === 0 ? (
        <div className="empty-state">
          Nothing due yet -- no lead has crossed the 45-day mark with no reply.
        </div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Email</th>
                <th>Company</th>
                <th>First sent</th>
                <th>Follow-ups sent</th>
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
                  <td>{l.company ?? "—"}</td>
                  <td>{daysSince(l.last_email_sent_at)}</td>
                  <td>{l.follow_up_count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}
