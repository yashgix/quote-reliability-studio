import type { CSSProperties } from "react";
import type { Ratio } from "../../api";
import { formatUsd } from "../../lib/format";
import { percent } from "../../lib/metrics";
import { wilson } from "../../lib/stats";
import styles from "./Charts.module.css";

export type ChartTone = "ok" | "warn" | "bad" | "accent" | "agent" | "neutral" | "ink";

interface RateProps {
  ratio: Ratio;
  tone: ChartTone;
  /** Draw the 95% Wilson interval, for small samples. */
  interval?: boolean;
}

/** A proportion on a 0 to 100% track: the bar, its interval, and "count of n" with the percentage. */
export function RateBar({ ratio, tone, interval = true }: RateProps) {
  const share = ratio.of ? ratio.count / ratio.of : 0;
  const [low, high] = wilson(ratio);
  const pct = percent(ratio);
  return (
    <div className={styles.rate}>
      <div
        className={styles.track}
        role="img"
        aria-label={`${ratio.count} of ${ratio.of}${pct ? `, ${pct}` : ""}${
          interval && ratio.of
            ? `, 95% interval ${Math.round(low * 100)} to ${Math.round(high * 100)}%`
            : ""
        }`}
      >
        <span className={`${styles.fill} ${styles[tone]}`} style={{ width: `${share * 100}%` }} />
        {interval && ratio.of > 0 && (
          <span
            className={styles.interval}
            style={{ left: `${low * 100}%`, width: `${(high - low) * 100}%` }}
          />
        )}
      </div>
      <span className={`num ${styles.rateLabel}`}>
        <strong>{ratio.count}</strong> of {ratio.of}
        {pct && <span className={styles.pct}>{pct}</span>}
      </span>
    </div>
  );
}

export interface BarItem {
  label: string;
  value: number;
  display: string;
  tone?: ChartTone;
  note?: string;
}

/** Bars for amounts such as cost or time, scaled to the largest, each labelled with its value. */
export function ValueBars({ items, caption }: { items: BarItem[]; caption: string }) {
  const max = Math.max(...items.map((item) => item.value), 0) || 1;
  return (
    <figure className={styles.bars}>
      <figcaption className={styles.caption}>{caption}</figcaption>
      <ul>
        {items.map((item) => (
          <li key={item.label}>
            <span className={styles.barLabel}>
              {item.label}
              {item.note && <span className={styles.barNote}>{item.note}</span>}
            </span>
            <span className={styles.barTrack}>
              <span
                className={`${styles.fill} ${styles[item.tone ?? "neutral"]}`}
                style={{ width: `max(2px, ${(item.value / max) * 100}%)` }}
              />
            </span>
            <span className={`num ${styles.barValue}`}>{item.display}</span>
          </li>
        ))}
      </ul>
    </figure>
  );
}

export interface Segment {
  key: string;
  label: string;
  count: number;
  tone: ChartTone;
}

/** One whole split into parts, such as investigation outcomes, with a legend of counts. */
export function StackedBar({ segments, total }: { segments: Segment[]; total: number }) {
  const shown = segments.filter((segment) => segment.count > 0);
  return (
    <div className={styles.stacked}>
      <div
        className={styles.stack}
        role="img"
        aria-label={shown.map((segment) => `${segment.count} ${segment.label}`).join(", ")}
      >
        {shown.map((segment) => (
          <span
            key={segment.key}
            className={`${styles.fill} ${styles[segment.tone]}`}
            style={{ flexGrow: segment.count }}
          />
        ))}
      </div>
      <ul className={styles.legend}>
        {segments.map((segment) => (
          <li key={segment.key} className={segment.count ? undefined : styles.zero}>
            <span className={`${styles.swatch} ${styles[segment.tone]}`} aria-hidden />
            <span className="num">
              <strong>{segment.count}</strong> of {total}
            </span>
            <span className={styles.legendLabel}>{segment.label}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

interface MatrixProps {
  right: number;
  wrong: number;
  rightSentToReview: number;
  wrongAccepted: number;
}

/** Right and wrong values crossed with what the checks did: accepted, or sent to a person. */
export function OutcomeMatrix({ right, wrong, rightSentToReview, wrongAccepted }: MatrixProps) {
  const cells = [
    {
      row: "Right values",
      accepted: right - rightSentToReview,
      review: rightSentToReview,
      of: right,
    },
    { row: "Wrong values", accepted: wrongAccepted, review: wrong - wrongAccepted, of: wrong },
  ];
  return (
    <table className={styles.matrix}>
      <thead>
        <tr>
          <th />
          <th scope="col">Accepted</th>
          <th scope="col">Sent to review</th>
        </tr>
      </thead>
      <tbody>
        {cells.map((cell) => (
          <tr key={cell.row}>
            <th scope="row">{cell.row}</th>
            <MatrixCell
              count={cell.accepted}
              of={cell.of}
              tone={cell.row === "Right values" ? "ok" : "bad"}
            />
            <MatrixCell
              count={cell.review}
              of={cell.of}
              tone={cell.row === "Right values" ? "warn" : "ok"}
            />
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function MatrixCell({ count, of, tone }: { count: number; of: number; tone: ChartTone }) {
  const share = of ? count / of : 0;
  return (
    <td
      className={`${styles.cell} ${count ? styles[tone] : ""}`}
      style={{ "--share": share } as CSSProperties}
    >
      <span className="num">
        <strong>{count}</strong> of {of}
      </span>
    </td>
  );
}

export interface Point {
  label: string;
  x: number;
  y: number;
  xLabel: string;
  yLabel: string;
  highlight?: boolean;
}

/** A labelled scatter of a few points, both axes from zero. */
export function Scatter({
  points,
  xTitle,
  yTitle,
}: {
  points: Point[];
  xTitle: string;
  yTitle: string;
}) {
  const width = 320;
  const height = 160;
  const pad = { left: 36, right: 16, top: 12, bottom: 34 };
  const maxX = Math.max(...points.map((point) => point.x)) * 1.15 || 1;
  const x = (value: number) => pad.left + (value / maxX) * (width - pad.left - pad.right);
  const y = (value: number) => height - pad.bottom - value * (height - pad.top - pad.bottom);
  return (
    <figure className={styles.scatter}>
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${yTitle} against ${xTitle}`}>
        {[0, 0.5, 1].map((tick) => (
          <g key={tick}>
            <line
              x1={pad.left}
              x2={width - pad.right}
              y1={y(tick)}
              y2={y(tick)}
              className={styles.grid}
            />
            <text x={pad.left - 6} y={y(tick) + 3} className={styles.tick} textAnchor="end">
              {tick * 100}%
            </text>
          </g>
        ))}
        {[0, 0.5, 1].map((share) => (
          <text
            key={share}
            x={x(share * maxX)}
            y={height - 14}
            className={styles.tick}
            textAnchor={share === 0 ? "start" : share === 1 ? "end" : "middle"}
          >
            {formatUsd(share * maxX)}
          </text>
        ))}
        <text x={(width + pad.left) / 2} y={height - 2} className={styles.tick} textAnchor="middle">
          {xTitle}
        </text>
        {points.map((point) => (
          <g key={point.label}>
            <circle
              cx={x(point.x)}
              cy={y(point.y)}
              r={point.highlight ? 6 : 4.5}
              className={point.highlight ? styles.dotSelected : styles.dot}
            >
              <title>{`${point.label}: ${point.yLabel}, ${point.xLabel}`}</title>
            </circle>
            <text
              x={x(point.x) + (x(point.x) > width * 0.7 ? -9 : 9)}
              y={y(point.y) + 4}
              textAnchor={x(point.x) > width * 0.7 ? "end" : "start"}
              className={styles.pointLabel}
            >
              {point.label}
            </text>
          </g>
        ))}
      </svg>
      <figcaption className={styles.caption}>{yTitle}, by cost</figcaption>
    </figure>
  );
}
