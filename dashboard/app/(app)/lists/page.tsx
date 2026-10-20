import { getBatchesWithStatusCounts } from "@/lib/queries";

export const dynamic = "force-dynamic";

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export default async function ListsPage() {
  const batches = await getBatchesWithStatusCounts();

  // Group by import day to lay out as a rough horizontal timeline.
  const byDay = new Map<string, typeof batches>();
  for (const b of batches) {
    const day = formatDate(b.created_at);
    byDay.set(day, [...(byDay.get(day) ?? []), b]);
  }

  return (
    <main className="page">
      <h1>Lead lists</h1>
      <p className="page-sub">
        Every import batch, newest first -- this is what the pipeline
        produces (an Instantly lead list). For the campaigns built from
        these lists, see <a href="/campaigns">Campaigns</a>. Click a tile to
        see its leads.
      </p>

      {batches.length === 0 && <div className="empty-state">No batches imported yet.</div>}

      {Array.from(byDay.entries()).map(([day, dayBatches]) => (
        <div key={day} className="section">
          <h3 className="section-title">{day}</h3>
          <div className="tile-row">
            {dayBatches.map((b) => {
              const interested =
                (b.statusCounts["interested"] ?? 0) +
                (b.statusCounts["meeting_booked"] ?? 0) +
                (b.statusCounts["meeting_completed"] ?? 0);
              const replied = Object.entries(b.statusCounts)
                .filter(([status]) => status !== "none")
                .reduce((sum, [, count]) => sum + count, 0);

              return (
                <a
                  className="tile"
                  key={b.id}
                  href={`/lists/${b.id}`}
                  style={{ textDecoration: "none", color: "inherit" }}
                >
                  <span className={`badge ${b.instantly_pushed ? "pushed" : "pending"}`}>
                    {b.instantly_pushed ? "pushed" : b.dry_run ? "dry run" : "pending"}
                  </span>
                  <h3>{b.list_name}</h3>
                  <div className="date">
                    {b.region} &middot; batch {b.batch_number}
                  </div>
                  <div className="stat-row">
                    <span>Leads</span>
                    <span>{b.leadCount}</span>
                  </div>
                  <div className="stat-row">
                    <span>Replied</span>
                    <span>{replied}</span>
                  </div>
                  <div className="stat-row">
                    <span>Interested / booked</span>
                    <span>{interested}</span>
                  </div>
                  <div className="stat-row">
                    <span>Skipped (dup/no email)</span>
                    <span>{b.skipped_exact_duplicate + b.skipped_no_email}</span>
                  </div>
                </a>
              );
            })}
          </div>
        </div>
      ))}
    </main>
  );
}
