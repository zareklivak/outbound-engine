import { getPipeline, PIPELINE_STAGES } from "@/lib/queries";

export const dynamic = "force-dynamic";

export default async function PipelinePage() {
  const byStage = await getPipeline();

  return (
    <main className="page" style={{ maxWidth: "none" }}>
      <h1>Pipeline</h1>
      <p className="page-sub">
        Every lead grouped by reply stage. Read-only -- nothing here moves a
        lead automatically; stage changes come from real Instantly events.
      </p>

      <div className="kanban">
        {PIPELINE_STAGES.map((stage) => {
          const leads = byStage[stage.key] ?? [];
          return (
            <div className="kanban-col" key={stage.key}>
              <h3>
                <span>{stage.label}</span>
                <span>{leads.length}</span>
              </h3>
              {leads.slice(0, 50).map((lead) => (
                <a className="kanban-card" href={`/leads/${lead.id}`} key={lead.id}>
                  <div>{lead.email}</div>
                  {lead.company && <div className="card-company">{lead.company}</div>}
                </a>
              ))}
              {leads.length === 0 && (
                <div style={{ color: "var(--text-dim)", fontSize: "0.78rem" }}>Empty</div>
              )}
              {leads.length > 50 && (
                <a
                  href={`/leads?status=${stage.key}`}
                  style={{ display: "block", textAlign: "center", fontSize: "0.78rem", color: "var(--text-dim)", marginTop: "0.25rem" }}
                >
                  +{leads.length - 50} more &rarr;
                </a>
              )}
            </div>
          );
        })}
      </div>
    </main>
  );
}
