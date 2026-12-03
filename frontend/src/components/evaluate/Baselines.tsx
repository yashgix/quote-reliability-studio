import type {
  Baseline,
  BaselineRates,
  BaselineSummary,
  EvalRun,
  ExtractionCounts as Counts,
} from "../../api";
import { cents, fieldName, ratio, runContext, words } from "../../lib/evalMetrics";
import { formatUsd } from "../../lib/format";
import { formatRatio } from "../../lib/metrics";
import { modelLabel, useHealth } from "../../lib/queries";
import { OutcomeMatrix, RateBar } from "./Charts";
import { Conclusion, type ConclusionItem } from "./Conclusion";
import styles from "./Evaluate.module.css";
import { Failures, type FailureColumn } from "./Failures";
import { extractionColumns } from "./ModelComparison";

type Row = Record<string, unknown>;

const SETS = [
  { key: "natural", title: "Natural errors" },
  { key: "injected", title: "Injected errors" },
  { key: "challenge", title: "Challenge set" },
  { key: "ambiguous", title: "Documents whose version is unclear" },
] as const;

const BASELINES: { id: Baseline; meaning: string }[] = [
  { id: "B0", meaning: "accepts every value" },
  { id: "B1", meaning: "checks only that the quote is on the cited page" },
  { id: "B2", meaning: "runs every check" },
];

/** Per error set: how many wrong values the full checks let through, and what they cost in right values. */
function conclusions(summary: BaselineSummary): ConclusionItem[] {
  return SETS.flatMap(({ key, title }) => {
    const rates = summary[key];
    if (!rates) return [];
    return [
      {
        title,
        lead: `B2 accepted ${formatRatio(rates.B2.wrong_accepted)} wrong values`,
        leadAlert: rates.B2.wrong_accepted.count > 0,
        facts: [
          { label: "Right values B2 rejected", value: formatRatio(rates.B2.right_rejected) },
          { label: "Wrong values B1 accepted", value: formatRatio(rates.B1.wrong_accepted) },
          { label: "Claims", value: `${rates.claims}: ${rates.wrong} wrong, ${rates.right} right` },
        ],
      },
    ];
  });
}

export function Baselines({ summary, run }: { summary: BaselineSummary; run: EvalRun }) {
  const rows: Row[] = run.rows;
  const health = useHealth();
  const label = (id: string) => modelLabel(health.data?.models, id);
  return (
    <>
      <Conclusion items={conclusions(summary)} context={runContext(run)} />
      <p className="meta">
        {summary.model
          ? `Values extracted by ${label(summary.model)}. `
          : "The checks ran again on values extracted earlier. "}
        {summary.unit && `One claim is ${summary.unit}. `}
        {BASELINES.map((b) => `${b.id} ${b.meaning}`).join(", ")}.
      </p>
      {SETS.map(({ key, title }) => {
        const rates = summary[key];
        return rates ? <RatesTable key={key} title={title} rates={rates} /> : null;
      })}
      {summary.extraction && <ExtractionCounts counts={summary.extraction} />}
      <Failures
        groups={[
          {
            title: "Wrong values accepted by B2",
            rows: rows.filter((row) => row.is_correct === false && row.B2 === true),
            columns: CLAIM_COLUMNS,
          },
          {
            title: "Right values rejected by B2",
            rows: rows.filter((row) => row.is_correct === true && row.B2 === false),
            columns: CLAIM_COLUMNS,
          },
          {
            title: "Extraction",
            rows: rows.filter((row) => row.set === "extraction" && row.correct === false),
            columns: extractionColumns(label).filter((column) => column.key !== "model"),
          },
        ]}
      />
    </>
  );
}

function RatesTable({ title, rates }: { title: string; rates: BaselineRates }) {
  const status = rates.b2_status;
  return (
    <section className={styles.subsection}>
      <h3>{title}</h3>
      <p className="muted num">
        {rates.claims} values: {rates.wrong} wrong and {rates.right} right.{" "}
        {rates.could_not_check > 0 && `${rates.could_not_check} could not be checked. `}
        With the full checks (B2), {status.verified} passed every check, {status.needs_review} went
        to review and {status.discrepancy} failed a check.
      </p>
      <div className={styles.tradeOff}>
        <figure className={styles.tradeChart}>
          <figcaption className="meta">
            Each baseline: wrong values it lets through, and right values it sends to a person
          </figcaption>
          <table className={styles.tradeTable}>
            <thead>
              <tr>
                <th />
                <th scope="col">Wrong values accepted</th>
                <th scope="col">Right values sent to review</th>
              </tr>
            </thead>
            <tbody>
              {BASELINES.map(({ id, meaning }) => (
                <tr key={id}>
                  <th scope="row">
                    <span className={styles.baselineId}>{id}</span>
                    <span className="meta">{meaning}</span>
                  </th>
                  <td>
                    <RateBar
                      ratio={rates[id].wrong_accepted}
                      tone={rates[id].wrong_accepted.count ? "bad" : "ok"}
                      interval={false}
                    />
                  </td>
                  <td>
                    <RateBar ratio={rates[id].right_rejected} tone="warn" interval={false} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </figure>
        <figure className={styles.matrixFigure}>
          <figcaption className="meta">B2, every check</figcaption>
          <OutcomeMatrix
            right={rates.right}
            wrong={rates.wrong}
            rightSentToReview={rates.B2.right_rejected.count}
            wrongAccepted={rates.B2.wrong_accepted.count}
          />
        </figure>
      </div>
      <details className={`disclosure ${styles.scroll}`}>
        <summary>The same rates as a table</summary>
        <table className={`table ${styles.metrics} ${styles.compact}`}>
          <thead>
            <tr>
              <th>Baseline</th>
              <th className="right">Wrong values accepted</th>
              <th className="right">Wrong among accepted</th>
              <th className="right">Right values rejected</th>
            </tr>
          </thead>
          <tbody>
            {BASELINES.map(({ id }) => (
              <tr key={id}>
                <th scope="row" className={styles.metricName}>
                  {id}
                </th>
                <td className="right num">{formatRatio(rates[id].wrong_accepted)}</td>
                <td className="right num">{formatRatio(rates[id].wrong_among_accepted)}</td>
                <td className="right num">{formatRatio(rates[id].right_rejected)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </section>
  );
}

function ExtractionCounts({ counts: c }: { counts: Counts }) {
  const items: [string, string][] = [
    ["Correct", ratio(c.correct, c.fields)],
    ["Correctly left empty", ratio(c.abstained_correctly, c.fields)],
    ["Wrong values", ratio(c.wrong_value, c.fields)],
    ["Missed", ratio(c.missed, c.fields)],
    ["Extraction failed", ratio(c.extraction_failed, c.fields)],
    ["In options not found", ratio(c.option_missing ?? 0, c.fields)],
    ["Invented options", String(c.invented_option)],
    ["Cost", formatUsd(c.cost_usd)],
  ];
  return (
    <section className={styles.subsection}>
      <h3>Extraction</h3>
      <dl className={styles.summary}>
        {items.map(([name, value]) => (
          <div key={name}>
            <dt className="muted">{name}</dt>
            <dd className="num">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

const CLAIM_COLUMNS: FailureColumn[] = [
  { key: "set", label: "Set", format: words },
  { key: "packet", label: "Quote set" },
  { key: "document", label: "Document" },
  { key: "option", label: "Option" },
  { key: "field", label: "Field", format: fieldName },
  { key: "claimed", label: "Value read", format: cents },
  { key: "kind", label: "Error type" },
  { key: "status", label: "Result of every check", format: words },
];
