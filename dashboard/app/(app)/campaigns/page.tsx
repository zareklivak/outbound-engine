import { getCampaigns } from "@/lib/queries";

export const dynamic = "force-dynamic";

function fmt(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export default async function CampaignsPage() {
  const campaigns = await getCampaigns();

  return (
    <main className="page">
      <h1>Campaigns</h1>
      <p className="page-sub">
        Real Instantly campaigns -- built and launched by hand in the
        Instantly dashboard, same as always. There's no signal when a
        campaign is merely created; a row appears here the moment it starts
        actually sending (its first webhook event). For the lists this
        pipeline pushes leads into, see <a href="/lists">Lead lists</a>. Click
        a row for the leads it's touched.
      </p>

      {campaigns.length === 0 ? (
        <div className="empty-state">
          No campaigns detected yet. Once you launch one in Instantly and it
          sends its first email, it'll show up here automatically.
        </div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Status</th>
                <th>First seen</th>
                <th>Leads active</th>
                <th>Replied</th>
              </tr>
            </thead>
            <tbody>
              {campaigns.map((c) => (
                <tr key={c.id}>
                  <td>
                    <a href={`/campaigns/${c.id}`} style={{ color: "inherit", textDecoration: "none" }}>
                      {c.name ?? c.id}
                    </a>
                  </td>
                  <td>{c.status ?? "—"}</td>
                  <td>{fmt(c.first_seen_at)}</td>
                  <td>{c.leadCount}</td>
                  <td>{c.repliedCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}
