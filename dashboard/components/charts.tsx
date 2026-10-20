// Plain inline SVG charts -- no charting library. Colors are the dark-mode
// values from the dataviz skill's validated default palette (categorical +
// status), not invented ad hoc. One shared linear axis per chart (never
// dual-axis) -- combo marks here (bars + line) are legal because both
// series share the same unit (count of emails/day), not different scales.

import type { DailyCounts, WarmupTrendPoint } from "@/lib/queries";

const CATEGORICAL = {
  blue: "#3987e5",
  orange: "#d95926",
  aqua: "#199e70",
  yellow: "#c98500",
  magenta: "#d55181",
  green: "#008300",
  violet: "#9085e9",
  red: "#e66767",
};
const STATUS = {
  good: "#0ca30c",
  warning: "#fab219",
  serious: "#ec835a",
  critical: "#d03b3b",
};

const CHART_W = 720;
const CHART_H = 220;
const PAD_L = 32;
const PAD_B = 24;
const PAD_T = 12;
const PAD_R = 12;

function fmtDay(iso: string) {
  const d = new Date(iso + "T00:00:00");
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function DeliverabilityChart({ data }: { data: DailyCounts[] }) {
  const w = CHART_W - PAD_L - PAD_R;
  const h = CHART_H - PAD_T - PAD_B;
  const maxVal = Math.max(1, ...data.map((d) => Math.max(d.sent, d.replies + d.bounced)));
  const barW = Math.max(2, (w / data.length) * 0.6);
  const x = (i: number) => PAD_L + (i + 0.5) * (w / data.length);
  const y = (v: number) => PAD_T + h - (v / maxVal) * h;

  const linePoints = data.map((d, i) => `${x(i)},${y(d.replies)}`).join(" ");

  // Show at most ~6 date labels so they don't collide.
  const labelStride = Math.max(1, Math.ceil(data.length / 6));

  return (
    <div className="chart-wrap">
      <svg viewBox={`0 0 ${CHART_W} ${CHART_H}`} className="chart-svg" role="img">
        {/* gridlines */}
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <line
            key={f}
            x1={PAD_L}
            x2={CHART_W - PAD_R}
            y1={PAD_T + h * (1 - f)}
            y2={PAD_T + h * (1 - f)}
            className="chart-gridline"
          />
        ))}
        {/* sent bars */}
        {data.map((d, i) => (
          <rect
            key={d.date}
            x={x(i) - barW / 2}
            y={y(d.sent)}
            width={barW}
            height={h - (y(d.sent) - PAD_T)}
            fill={CATEGORICAL.blue}
            opacity={0.85}
          >
            <title>{`${fmtDay(d.date)}: ${d.sent} sent, ${d.replies} replies, ${d.bounced} bounced`}</title>
          </rect>
        ))}
        {/* bounced markers */}
        {data.map(
          (d, i) =>
            d.bounced > 0 && (
              <circle key={`b-${d.date}`} cx={x(i)} cy={y(d.bounced)} r={3} fill={STATUS.critical}>
                <title>{`${fmtDay(d.date)}: ${d.bounced} bounced`}</title>
              </circle>
            )
        )}
        {/* reply line */}
        <polyline points={linePoints} fill="none" stroke={CATEGORICAL.aqua} strokeWidth={2} />
        {data.map(
          (d, i) =>
            d.replies > 0 && (
              <circle key={`r-${d.date}`} cx={x(i)} cy={y(d.replies)} r={3} fill={CATEGORICAL.aqua} />
            )
        )}
        {/* x labels */}
        {data.map(
          (d, i) =>
            i % labelStride === 0 && (
              <text key={`lbl-${d.date}`} x={x(i)} y={CHART_H - 4} className="chart-axis-label" textAnchor="middle">
                {fmtDay(d.date)}
              </text>
            )
        )}
      </svg>
      <div className="chart-legend">
        <span className="chart-legend-item">
          <span className="chart-swatch" style={{ background: CATEGORICAL.blue }} /> Sent
        </span>
        <span className="chart-legend-item">
          <span className="chart-swatch" style={{ background: CATEGORICAL.aqua }} /> Replies
        </span>
        <span className="chart-legend-item">
          <span className="chart-swatch" style={{ background: STATUS.critical }} /> Bounced
        </span>
      </div>
    </div>
  );
}

const LINE_COLORS = [
  CATEGORICAL.blue,
  CATEGORICAL.orange,
  CATEGORICAL.aqua,
  CATEGORICAL.yellow,
  CATEGORICAL.magenta,
  CATEGORICAL.violet,
  CATEGORICAL.red,
];

export function WarmupTrendChart({ data }: { data: WarmupTrendPoint[] }) {
  const emails = Array.from(new Set(data.map((d) => d.email)));
  const dates = Array.from(new Set(data.map((d) => d.date))).sort();
  if (dates.length < 2) {
    // A single point can't draw a line -- shows as a near-blank chart with
    // just a legend, which reads as broken. Say plainly what's missing.
    return (
      <div className="empty-state">
        Not enough history yet to show a trend -- only {dates.length === 0 ? "no" : "one"} day
        of data so far. Run <code>python -m outbound.sync_account_health</code> on a schedule
        (or a few more times manually) and this fills in.
      </div>
    );
  }

  const w = CHART_W - PAD_L - PAD_R;
  const h = CHART_H - PAD_T - PAD_B;
  const x = (i: number) => PAD_L + (dates.length === 1 ? w / 2 : (i / (dates.length - 1)) * w);
  const y = (v: number) => PAD_T + h - (Math.max(0, Math.min(100, v)) / 100) * h;
  const labelStride = Math.max(1, Math.ceil(dates.length / 6));

  return (
    <div className="chart-wrap">
      <svg viewBox={`0 0 ${CHART_W} ${CHART_H}`} className="chart-svg" role="img">
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <line
            key={f}
            x1={PAD_L}
            x2={CHART_W - PAD_R}
            y1={PAD_T + h * (1 - f)}
            y2={PAD_T + h * (1 - f)}
            className="chart-gridline"
          />
        ))}
        {emails.slice(0, 8).map((email, ei) => {
          const points = dates
            .map((date, i) => {
              const point = data.find((d) => d.email === email && d.date === date);
              return point && point.warmup_score != null ? `${x(i)},${y(point.warmup_score)}` : null;
            })
            .filter(Boolean)
            .join(" ");
          return (
            <polyline key={email} points={points} fill="none" stroke={LINE_COLORS[ei % LINE_COLORS.length]} strokeWidth={2} />
          );
        })}
        {dates.map(
          (date, i) =>
            i % labelStride === 0 && (
              <text key={date} x={x(i)} y={CHART_H - 4} className="chart-axis-label" textAnchor="middle">
                {fmtDay(date)}
              </text>
            )
        )}
      </svg>
      <div className="chart-legend">
        {emails.slice(0, 8).map((email, ei) => (
          <span className="chart-legend-item" key={email}>
            <span className="chart-swatch" style={{ background: LINE_COLORS[ei % LINE_COLORS.length] }} /> {email}
          </span>
        ))}
      </div>
    </div>
  );
}
