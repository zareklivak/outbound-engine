import { getLeadsPage, getLeadStatusSummary, type LeadListParams } from "@/lib/queries";

export const dynamic = "force-dynamic";

const STATUSES = [
  "none",
  "interested",
  "neutral",
  "not_interested",
  "meeting_booked",
  "meeting_completed",
  "closed",
  "out_of_office",
  "wrong_person",
  "bounced",
  "unsubscribed",
];

const PAGE_SIZE = 50;

function fmt(iso: string | null) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

type Params = {
  status?: string;
  q?: string;
  sort?: string;
  dir?: string;
  page?: string;
};

function buildUrl(params: Params, overrides: Partial<Params>) {
  const merged = { ...params, ...overrides };
  const usp = new URLSearchParams();
  if (merged.status) usp.set("status", merged.status);
  if (merged.q) usp.set("q", merged.q);
  if (merged.sort) usp.set("sort", merged.sort);
  if (merged.dir) usp.set("dir", merged.dir);
  if (merged.page && merged.page !== "1") usp.set("page", merged.page);
  const qs = usp.toString();
  return `/leads${qs ? `?${qs}` : ""}`;
}

function SortHeader({
  label,
  field,
  params,
}: {
  label: string;
  field: NonNullable<LeadListParams["sort"]>;
  params: Params;
}) {
  const currentSort = params.sort ?? "last_event_at";
  const currentDir = params.dir ?? "desc";
  const isActive = currentSort === field;
  const nextDir = isActive && currentDir === "desc" ? "asc" : "desc";
  return (
    <th className="sortable">
      <a href={buildUrl(params, { sort: field, dir: nextDir, page: "1" })}>
        {label} {isActive ? (currentDir === "desc" ? "↓" : "↑") : ""}
      </a>
    </th>
  );
}

export default async function LeadsPage({
  searchParams,
}: {
  searchParams: Promise<Params>;
}) {
  const params = await searchParams;
  const page = Math.max(1, parseInt(params.page ?? "1", 10) || 1);
  const sort = (params.sort as LeadListParams["sort"]) ?? "last_event_at";
  const sortDir = (params.dir as LeadListParams["sortDir"]) ?? "desc";

  const [{ leads, total }, summary] = await Promise.all([
    getLeadsPage({
      filterStatus: params.status,
      search: params.q,
      sort,
      sortDir,
      page,
      pageSize: PAGE_SIZE,
    }),
    getLeadStatusSummary(),
  ]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <main className="page">
      <h1>Leads</h1>
      <p className="page-sub">
        {total} lead{total === 1 ? "" : "s"} total. Click a row for the full record.
      </p>

      <form action="/leads" method="get" style={{ marginBottom: "1rem" }}>
        {params.status && <input type="hidden" name="status" value={params.status} />}
        <input
          type="text"
          name="q"
          defaultValue={params.q ?? ""}
          placeholder="Filter by email, company, or domain..."
          className="search-bar"
          style={{
            width: "100%",
            maxWidth: "360px",
            padding: "0.5rem 0.75rem",
            borderRadius: "8px",
            border: "1px solid var(--border)",
            background: "var(--bg-card)",
            color: "var(--text)",
            fontSize: "0.85rem",
          }}
        />
      </form>

      <div className="filter-row">
        <a href={buildUrl(params, { status: undefined, page: "1" })} className={!params.status ? "active" : ""}>
          all ({Object.values(summary).reduce((a, b) => a + b, 0)})
        </a>
        {STATUSES.filter((s) => summary[s]).map((s) => (
          <a
            key={s}
            href={buildUrl(params, { status: s, page: "1" })}
            className={params.status === s ? "active" : ""}
          >
            {s} ({summary[s]})
          </a>
        ))}
      </div>

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <SortHeader label="Email" field="email" params={params} />
              <SortHeader label="Company" field="company" params={params} />
              <th>Status</th>
              <th>Last event</th>
              <th>When</th>
              <SortHeader label="Emails sent" field="emails_sent_count" params={params} />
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
      {leads.length === 0 && <div className="empty-state">No leads match this filter.</div>}

      {totalPages > 1 && (
        <div className="pagination">
          {page > 1 ? (
            <a href={buildUrl(params, { page: String(page - 1) })}>&larr; Prev</a>
          ) : (
            <span className="disabled">&larr; Prev</span>
          )}
          <span>
            Page {page} of {totalPages}
          </span>
          {page < totalPages ? (
            <a href={buildUrl(params, { page: String(page + 1) })}>Next &rarr;</a>
          ) : (
            <span className="disabled">Next &rarr;</span>
          )}
        </div>
      )}
    </main>
  );
}
