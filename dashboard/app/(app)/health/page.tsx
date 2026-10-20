import { getAccountMetrics, getWarmupTrend, getDeliverabilityTrend } from "@/lib/queries";
import { WarmupTrendChart, DeliverabilityChart } from "@/components/charts";

export const dynamic = "force-dynamic";

function fmt(iso: string) {
  return new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export default async function HealthPage() {
  const [accounts, warmupTrend, deliverability] = await Promise.all([
    getAccountMetrics(),
    getWarmupTrend(30),
    getDeliverabilityTrend(30),
  ]);

  const totalSent = deliverability.reduce((s, d) => s + d.sent, 0);
  const totalBounced = deliverability.reduce((s, d) => s + d.bounced, 0);
  const overallBounceRate = totalSent > 0 ? ((totalBounced / totalSent) * 100).toFixed(1) : "0.0";

  return (
    <main className="page">
      <h1>Email account health</h1>
      <p className="page-sub">
        Per-account send volume, reply rate, and bounce rate -- sorted worst
        bounce rate first, so a problem account is the first thing you see.
        Derived from Instantly's webhook events, not their (currently broken)
        analytics endpoints -- see <code>INSTANTLY_API_LEARNINGS.md</code>.
        Warmup score is the latest snapshot (run{" "}
        <code>python -m outbound.sync_account_health</code> to refresh).
      </p>

      <div className="kpi-row" style={{ marginBottom: "1.5rem" }}>
        <div className="kpi-card">
          <div className="kpi-value">{totalSent}</div>
          <div className="kpi-label">Sent, last 30 days</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-value">{overallBounceRate}%</div>
          <div className="kpi-label">Overall bounce rate</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-value">{accounts.length}</div>
          <div className="kpi-label">Sending accounts</div>
        </div>
      </div>

      {accounts.length === 0 ? (
        <div className="empty-state">No health data synced yet.</div>
      ) : (
        <div className="table-wrap" style={{ marginBottom: "2rem" }}>
          <table>
            <thead>
              <tr>
                <th>Account</th>
                <th>Status</th>
                <th>Warmup</th>
                <th>Daily limit</th>
                <th>Sent (7d)</th>
                <th>Sent (30d)</th>
                <th>Reply rate</th>
                <th>Bounce rate</th>
              </tr>
            </thead>
            <tbody>
              {accounts.map((a) => {
                const bounceBad = a.bounceRate !== null && a.bounceRate >= 5;
                const bounceOk = a.bounceRate !== null && a.bounceRate < 2;
                const replyGood = a.replyRate !== null && a.replyRate >= 10;
                return (
                  <tr key={a.email}>
                    <td>{a.email}</td>
                    <td>
                      <span className={`badge ${a.status === "active" ? "pushed" : "pending"}`}>
                        {a.status ?? "unknown"}
                      </span>
                    </td>
                    <td>{a.warmupScore ?? "—"}</td>
                    <td>{a.dailyLimit ?? "—"}</td>
                    <td>{a.sent7d}</td>
                    <td>{a.sent30d}</td>
                    <td className={replyGood ? "metric-good" : undefined}>
                      {a.replyRate !== null ? `${a.replyRate}%` : "—"}
                    </td>
                    <td className={bounceBad ? "metric-bad" : bounceOk ? "metric-good" : undefined}>
                      {a.bounceRate !== null ? `${a.bounceRate}%` : "—"}
                      {bounceBad && " ⚠️ consider pausing"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <div className="section">
        <h3 className="section-title">Send / reply / bounce volume, all accounts combined</h3>
        <DeliverabilityChart data={deliverability} />
      </div>

      <div className="section">
        <h3 className="section-title">Warmup score trend, per account</h3>
        <WarmupTrendChart data={warmupTrend} />
      </div>
    </main>
  );
}
