import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Link, useNavigate } from "react-router";
import type { Account, Value } from "../../api";
import { accountTitle } from "../../lib/accounts";
import { monotoneBand, monotonePath, type Point } from "../../lib/monotone";
import {
  queueHistory,
  SERIES_LABELS,
  type QueuePoint,
  type QueueSeries,
} from "../../lib/queueHistory";
import { standingValues } from "../../lib/labels";
import styles from "./QueueChart.module.css";

/** Bottom to top: finished work, values the checks cleared, then what still needs a person. */
const STACK: QueueSeries[] = ["decided", "passed", "waiting"];

/** The account list filter each series stands for; decided values have no filter of their own. */
const FILTER_OF: Partial<Record<QueueSeries, "attention" | "clear">> = {
  waiting: "attention",
  passed: "clear",
};

const HEIGHT = { wide: 220, narrow: 150 };
const PAD = { top: 12, right: 12, bottom: 26, left: 36 };

const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const dayAndClock = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

interface Props {
  accounts: Account[];
  valuesOf: Map<number, Value[]>;
  loading: boolean;
  onFilter: (filter: "attention" | "clear") => void;
}

/** The review queue as the current extractions and decisions built it, with where it stands now beside it. */
export function QueueChart({ accounts, valuesOf, loading, onFilter }: Props) {
  const points = queueHistory(accounts, valuesOf);
  const last = points.at(-1);
  return (
    <section className={styles.panel} aria-labelledby="queue-chart-title">
      <div className={styles.head}>
        <h2 id="queue-chart-title" className={styles.title}>
          Review queue over time
        </h2>
        <p className={styles.lede}>
          Each account&apos;s latest extraction adds its values, and each decision moves one value
          to &ldquo;Decided by a person&rdquo;.
        </p>
      </div>
      {loading && points.length === 0 ? (
        <div className={styles.skeleton} aria-label="Loading the review queue" />
      ) : !last ? (
        <p className={styles.empty}>
          Nothing to show yet. The chart starts when the first account has been extracted.
        </p>
      ) : (
        <div className={styles.body}>
          <Plot points={points} onFilter={onFilter} />
          <Summary accounts={accounts} valuesOf={valuesOf} last={last} />
        </div>
      )}
    </section>
  );
}

function useWidth(fallback: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.round(entry.contentRect.width));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}

/** A round step for the value axis: 1, 2 or 5 times a power of ten. */
function niceStep(max: number): number {
  const rough = Math.max(1, max / 3);
  const power = 10 ** Math.floor(Math.log10(rough));
  return ([1, 2, 5, 10].map((n) => n * power).find((step) => step >= rough) ??
    power * 10) as number;
}

interface PlotProps {
  points: QueuePoint[];
  onFilter: (filter: "attention" | "clear") => void;
}

function Plot({ points, onFilter }: PlotProps) {
  const { ref, width } = useWidth(640);
  const navigate = useNavigate();
  const [active, setActive] = useState<number>();
  const [focus, setFocus] = useState<QueueSeries>();
  const narrow = width < 520;
  const height = narrow ? HEIGHT.narrow : HEIGHT.wide;
  const total = (point: QueuePoint) => point.decided + point.passed + point.waiting;
  const step = niceStep(Math.max(...points.map(total)));
  const top = Math.max(step, Math.ceil(Math.max(...points.map(total)) / step) * step);
  const inner = { w: Math.max(1, width - PAD.left - PAD.right), h: height - PAD.top - PAD.bottom };
  // Events are evenly spaced in time order: many land within minutes, so a time scale would hide them.
  const x = (i: number) =>
    PAD.left + (points.length === 1 ? inner.w / 2 : (i * inner.w) / (points.length - 1));
  const y = (count: number) => PAD.top + inner.h - (count / top) * inner.h;
  const layers = stackLayers(points, x, y);
  const ticks = Array.from({ length: top / step + 1 }, (_, i) => i * step);
  const shown = active === undefined ? undefined : points[active];

  const open = (i: number) => {
    const point = points[i];
    if (point) navigate(`/review/${point.event.accountId}`);
  };
  const onKey = (event: KeyboardEvent<SVGRectElement>, i: number) => {
    const next = event.key === "ArrowRight" ? i + 1 : event.key === "ArrowLeft" ? i - 1 : undefined;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      open(i);
    } else if (next !== undefined && points[next]) {
      event.preventDefault();
      (event.currentTarget.parentElement?.children[next] as SVGRectElement | undefined)?.focus();
    }
  };

  return (
    <figure className={styles.figure}>
      <Legend
        last={points.at(-1) as QueuePoint}
        focus={focus}
        onFocus={(series) => {
          setFocus(series === focus ? undefined : series);
          const filter = FILTER_OF[series];
          if (filter && series !== focus) onFilter(filter);
        }}
      />
      <div ref={ref} className={styles.plotWrap} onMouseLeave={() => setActive(undefined)}>
        <svg
          className={styles.svg}
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          role="group"
          aria-label={`Review queue after each of ${points.length} events. Use the arrow keys to move between them. The table below lists every number.`}
        >
          <defs>
            {STACK.map((series) => (
              <linearGradient key={series} id={`queue-fill-${series}`} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" className={styles[`stop-${series}`]} stopOpacity={0.32} />
                <stop offset="100%" className={styles[`stop-${series}`]} stopOpacity={0.04} />
              </linearGradient>
            ))}
          </defs>
          {ticks.map((tick) => (
            <g key={tick}>
              <line
                className={styles.grid}
                x1={PAD.left}
                x2={width - PAD.right}
                y1={y(tick)}
                y2={y(tick)}
              />
              <text
                className={styles.tick}
                x={PAD.left - 8}
                y={y(tick)}
                dy="0.32em"
                textAnchor="end"
              >
                {tick}
              </text>
            </g>
          ))}
          <g className={styles.areas}>
            {STACK.map((series) => (
              <g
                key={series}
                className={focus && focus !== series ? styles.dimmed : undefined}
                data-series={series}
              >
                <path d={layers[series].band} fill={`url(#queue-fill-${series})`} />
                <path
                  d={layers[series].line}
                  className={`${styles.line} ${styles[`line-${series}`]}`}
                />
              </g>
            ))}
          </g>
          <XLabels points={points} x={x} y={height - 8} narrow={narrow} />
          {shown && active !== undefined && (
            <g className={styles.cursor}>
              <line x1={x(active)} x2={x(active)} y1={PAD.top} y2={PAD.top + inner.h} />
              {STACK.map((series) => (
                <circle
                  key={series}
                  cx={x(active)}
                  cy={y(cumulative(shown, series))}
                  r={3.5}
                  className={styles[`dot-${series}`]}
                />
              ))}
            </g>
          )}
          <g>
            {points.map((point, i) => (
              <rect
                key={`${point.event.at}-${i}`}
                className={styles.hit}
                x={x(i) - inner.w / Math.max(1, points.length - 1) / 2}
                y={PAD.top}
                width={inner.w / Math.max(1, points.length - 1)}
                height={inner.h}
                tabIndex={0}
                role="button"
                aria-label={`${pointTime(point)}. ${point.event.text} Open ${point.event.account}.`}
                onMouseEnter={() => setActive(i)}
                onFocus={() => setActive(i)}
                onBlur={() => setActive(undefined)}
                onClick={() => open(i)}
                onKeyDown={(event) => onKey(event, i)}
              />
            ))}
          </g>
        </svg>
        {shown && active !== undefined && <Tooltip point={shown} left={x(active)} width={width} />}
      </div>
      <p className={styles.mobileEvent} aria-hidden>
        {pointTime(shown ?? (points.at(-1) as QueuePoint))}. {(shown ?? points.at(-1))?.event.text}
      </p>
      <figcaption className={styles.caption}>
        Each step is one event, in time order, so the spacing is not to scale. Only current
        extractions are shown: values from replaced runs and superseded quote versions are left out,
        as in the counts below. Select a point to open that account.
      </figcaption>
      <PointTable points={points} />
    </figure>
  );
}

const cumulative = (point: QueuePoint, series: QueueSeries) =>
  STACK.slice(0, STACK.indexOf(series) + 1).reduce((sum, name) => sum + point[name], 0);

function stackLayers(
  points: QueuePoint[],
  x: (i: number) => number,
  y: (count: number) => number,
): Record<QueueSeries, { band: string; line: string }> {
  const edge = (series?: QueueSeries): Point[] =>
    points.map((point, i) => [x(i), y(series ? cumulative(point, series) : 0)]);
  const entries = STACK.map((series, index) => {
    const upper = edge(series);
    return [
      series,
      { band: monotoneBand(upper, edge(STACK[index - 1])), line: monotonePath(upper) },
    ];
  });
  return Object.fromEntries(entries) as Record<QueueSeries, { band: string; line: string }>;
}

const sameDay = (a: string, b: string) => a.slice(0, 10) === b.slice(0, 10);

function pointTime(point: QueuePoint): string {
  return dayAndClock.format(new Date(point.event.at));
}

interface XLabelsProps {
  points: QueuePoint[];
  x: (i: number) => number;
  y: number;
  narrow: boolean;
}

/** The first and last event times, and the middle one when there is room. */
function XLabels({ points, x, y, narrow }: XLabelsProps) {
  const first = points[0];
  const lastIndex = points.length - 1;
  const oneDay = !!first && points.every((point) => sameDay(point.event.at, first.event.at));
  const format = (point: QueuePoint) =>
    (oneDay ? clock : dayAndClock).format(new Date(point.event.at));
  const marks = [0, ...(narrow || lastIndex < 4 ? [] : [Math.round(lastIndex / 2)]), lastIndex];
  return (
    <g>
      {[...new Set(marks)].map((i) => {
        const point = points[i];
        if (!point) return null;
        const anchor = i === 0 ? "start" : i === lastIndex ? "end" : "middle";
        return (
          <text key={i} className={styles.tick} x={x(i)} y={y} textAnchor={anchor}>
            {format(point)}
          </text>
        );
      })}
    </g>
  );
}

function Tooltip({ point, left, width }: { point: QueuePoint; left: number; width: number }) {
  const flip = left > width * 0.6;
  return (
    <div
      className={styles.tooltip}
      style={flip ? { right: width - left + 12 } : { left: left + 12 }}
      role="status"
    >
      <span className={styles.tooltipTime}>{pointTime(point)}</span>
      <span className={styles.tooltipText}>{point.event.text}</span>
      <dl className={styles.tooltipCounts}>
        {STACK.toReversed().map((series) => (
          <div key={series}>
            <dt>
              <span className={`${styles.swatch} ${styles[`swatch-${series}`]}`} aria-hidden />
              {SERIES_LABELS[series]}
            </dt>
            <dd>{point[series]}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

interface LegendProps {
  last: QueuePoint;
  focus?: QueueSeries;
  onFocus: (series: QueueSeries) => void;
}

function Legend({ last, focus, onFocus }: LegendProps) {
  return (
    <div className={styles.legend} role="group" aria-label="Series">
      {STACK.toReversed().map((series) => (
        <button
          key={series}
          type="button"
          className={styles.legendItem}
          aria-pressed={focus === series}
          title={
            FILTER_OF[series]
              ? "Highlight this series and filter the accounts below"
              : "Highlight this series"
          }
          onClick={() => onFocus(series)}
        >
          <span className={`${styles.swatch} ${styles[`swatch-${series}`]}`} aria-hidden />
          {SERIES_LABELS[series]}
          <span className={styles.legendCount}>{last[series]}</span>
        </button>
      ))}
    </div>
  );
}

/** The chart as a table, for screen readers and for checking every number. */
function PointTable({ points }: { points: QueuePoint[] }) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className={`disclosure ${styles.table}`}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Show the chart as a table</summary>
      {open && (
        <table className="table">
          <thead>
            <tr>
              <th>Time</th>
              <th>What happened</th>
              {STACK.toReversed().map((series) => (
                <th key={series} className="right">
                  {SERIES_LABELS[series]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {points.map((point, i) => (
              <tr key={`${point.event.at}-${i}`}>
                <td className="num">{pointTime(point)}</td>
                <td>{point.event.text}</td>
                {STACK.toReversed().map((series) => (
                  <td key={series} className="right num">
                    {point[series]}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </details>
  );
}

interface SummaryProps {
  accounts: Account[];
  valuesOf: Map<number, Value[]>;
  last: QueuePoint;
}

/** Where the queue stands now: what waits, how the values split, which account to open next. */
const counted = (n: number, kind: string) => `${n} ${kind} ${n === 1 ? "account" : "accounts"}`;

function originLine(samples: number, uploaded: number): string {
  if (uploaded === 0) return `${counted(samples, "synthetic sample")} counted.`;
  return `${counted(samples, "synthetic sample")} and ${counted(uploaded, "uploaded")} are counted together.`;
}

function Summary({ accounts, valuesOf, last }: SummaryProps) {
  const waitingBy = accounts
    .map((account) => {
      const values = standingValues(valuesOf.get(account.id) ?? [], account.documents);
      const waiting = values.filter((value) => !value.decision && value.status !== "verified");
      return { account, waiting: waiting.length };
    })
    .filter((item) => item.waiting > 0)
    .toSorted((a, b) => b.waiting - a.waiting);
  const next = waitingBy[0];
  const total = last.decided + last.passed + last.waiting;
  const uploaded = accounts.filter((account) => account.origin === "upload").length;
  return (
    <aside className={styles.summary} aria-label="The queue now">
      <p className={styles.bigNumber}>
        <span className="num">{last.waiting}</span>
      </p>
      <p className={styles.bigLabel}>
        {last.waiting === 1 ? "value waits" : "values wait"} for review in {waitingBy.length}{" "}
        {waitingBy.length === 1 ? "account" : "accounts"}.
      </p>
      <div
        className={styles.split}
        role="img"
        aria-label={`Of ${total} values, ${last.passed} passed every check, ${last.waiting} wait for review and ${last.decided} were decided by a person.`}
      >
        {STACK.toReversed().map((series) => (
          <span
            key={series}
            className={styles[`swatch-${series}`]}
            style={{ flexGrow: last[series] }}
          />
        ))}
      </div>
      <p className={styles.splitText}>
        Of {total} values, {last.passed} passed every check and {last.decided}{" "}
        {last.decided === 1 ? "was" : "were"} decided by a person.
      </p>
      {next && (
        <p className={styles.next}>
          Next: <Link to={`/review/${next.account.id}`}>{accountTitle(next.account)}</Link>,{" "}
          {next.waiting} to review.
        </p>
      )}
      <p className={styles.origin}>{originLine(accounts.length - uploaded, uploaded)}</p>
    </aside>
  );
}
