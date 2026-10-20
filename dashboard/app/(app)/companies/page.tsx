import { getCompanies } from "@/lib/queries";

export const dynamic = "force-dynamic";

export default async function CompaniesPage() {
  const companies = await getCompanies();

  return (
    <main className="page">
      <h1>Companies</h1>
      <p className="page-sub">
        Leads rolled up by domain -- useful when a company shows up more than
        once across imports. Click a row to see its leads.
      </p>

      {companies.length === 0 ? (
        <div className="empty-state">No companies yet.</div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Company</th>
                <th>Domain</th>
                <th>Leads</th>
                <th>Replied</th>
                <th>Interested</th>
              </tr>
            </thead>
            <tbody>
              {companies.map((c) => (
                <tr key={c.domain}>
                  <td>
                    <a
                      href={`/companies/${encodeURIComponent(c.domain)}`}
                      style={{ color: "inherit", textDecoration: "none" }}
                    >
                      {c.company ?? "—"}
                    </a>
                  </td>
                  <td>
                    <a
                      href={`/companies/${encodeURIComponent(c.domain)}`}
                      style={{ color: "inherit", textDecoration: "none" }}
                    >
                      {c.domain}
                    </a>
                  </td>
                  <td>{c.leadCount}</td>
                  <td>{c.repliedCount}</td>
                  <td>{c.interestedCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}
