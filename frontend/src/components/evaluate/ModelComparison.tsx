import type {
  EvalRun,
  ExtractionCounts,
  ModelComparisonSummary,
  ModelInfo,
  Ratio,
} from "../../api";
import {
  cents,
  EXTRACTION_METRICS,
  ratio,
  runContext,
  fieldName,
  INVESTIGATION_METRICS,
  words,
  type Metric,
} from "../../lib/evalMetrics";
import { formatMs, formatUsd } from "../../lib/format";
import { formatRatio } from "../../lib/metrics";
import { modelLabel, useHealth } from "../../lib/queries";
import { wilson } from "../../lib/stats";
import { RateBar, Scatter, ValueBars } from "./Charts";
import { Tag } from "../Tag";
import { Conclusion, type ConclusionItem } from "./Conclusion";
import styles from "./Evaluate.module.css";
import { Failures, type FailureColumn } from "./Failures";

interface Props {
  summary: ModelComparisonSummary;
  run: EvalRun;
}

/** Models in the order /health lists them (cheapest first), then any others. */
function modelOrder(ids: string[], models: ModelInfo[] | undefined): string[] {
  const known = (models ?? []).map((model) => model.id).filter((id) => ids.includes(id));
  return [...known, ...ids.filter((id) => !known.includes(id))];
}

/** What the selection did when no model met the rule; older runs fell back to the most accurate model. */
function ruleLine(met: boolean, rule: string): string {
  if (met) return "Rule met";
  return /fewest unsafe/i.test(rule)
    ? "Rule not met: fewest unsafe errors used, then accuracy"
    : "Rule not met: most accurate model used";
}

const extractionUnsafe = (c: ExtractionCounts) => c.unsafe ?? c.wrong_value_passing_checks;

type Counts = ModelComparisonSummary["models"][string];

/** The safety criterion of the selection rule, as each model scored on it. */
function observed(
  summary: ModelComparisonSummary,
  ids: string[],
  label: (id: string) => string,
  score: (counts: Counts) => string,
): string {
  const scores = ids.flatMap((id) => {
    const counts = summary.models[id];
    return counts ? [{ id, value: score(counts) }] : [];
  });
  const values = new Set(scores.map((item) => item.value));
  if (values.size === 1) return `${scores[0]?.value ?? "\u2014"} for every model`;
  return scores.map((item) => `${label(item.id)} ${item.value}`).join(", ");
}

/** The selected model per task, whether the selection rule held, what the rule asks and what was seen. */
function conclusions(
  summary: ModelComparisonSummary,
  ids: string[],
  label: (id: string) => string,
): ConclusionItem[] {
  const { selection, models } = summary;
  const extraction = models[selection.extraction.model]?.extraction;
  const investigation = models[selection.investigation.model]?.investigation;
  const rule = (met: boolean) => ({ met, text: ruleLine(met, selection.rule) });
  const unsafeLabel =
    extraction?.unsafe != null ? "Unsafe errors" : "Wrong values that passed every check";
  return [
    {
      title: "Extraction",
      lead: label(selection.extraction.model),
      rule: {
        ...rule(selection.extraction.rule_met),
        criterion:
          extraction?.unsafe != null
            ? "the cheapest model within 2 points of the best accuracy, with no unsafe error (an invented option, or a wrong value that passed every check)."
            : "the cheapest model within 2 points of the best accuracy, with no wrong value that passed every check.",
        observed: `${unsafeLabel.toLowerCase()}, ${observed(summary, ids, label, (c) =>
          ratio(extractionUnsafe(c.extraction), c.extraction.fields),
        )}.`,
      },
      facts: extraction
        ? [
            {
              label: unsafeLabel,
              value: ratio(extractionUnsafe(extraction), extraction.fields),
              alert: (extractionUnsafe(extraction) ?? 0) > 0,
            },
            {
              label: "Correct fields",
              value: ratio(
                extraction.right ?? extraction.correct + extraction.abstained_correctly,
                extraction.fields,
              ),
            },
          ]
        : [],
    },
    {
      title: "Investigation",
      lead: label(selection.investigation.model),
      rule: {
        ...rule(selection.investigation.rule_met),
        criterion:
          "the cheapest model within 2 points of the best accuracy, with no wrong fix that passed every check.",
        observed: `wrong fixes that passed every check, ${observed(summary, ids, label, (c) =>
          ratio(c.investigation.wrong_fixes_passing_checks, c.investigation.cases),
        )}.`,
      },
      facts: investigation
        ? [
            {
              label: "Wrong fixes that passed every check",
              value: ratio(investigation.wrong_fixes_passing_checks, investigation.cases),
              alert: investigation.wrong_fixes_passing_checks > 0,
            },
            {
              label: "Right answers",
              value: ratio(investigation.value_correct, investigation.cases),
            },
          ]
        : [],
    },
  ];
}

export function ModelComparison({ summary, run }: Props) {
  const rows = run.rows;
  const health = useHealth();
  const models = health.data?.models;
  const ids = modelOrder(Object.keys(summary.models), models);
  const label = (id: string) => modelLabel(models, id);
  const { selection } = summary;

  return (
    <>
      <Conclusion items={conclusions(summary, ids, label)} context={runContext(run)} />
      <div className={styles.chartGrid}>
        <TaskCharts
          title="Extraction"
          ids={ids}
          selected={selection.selected.extraction}
          label={label}
          accuracy={(id) => {
            const c = summary.models[id]?.extraction;
            return c && { count: c.right ?? c.correct + c.abstained_correctly, of: c.fields };
          }}
          accuracyCaption="Correct fields"
          cost={(id) => summary.models[id]?.extraction.cost_usd}
          time={(id) => summary.models[id]?.extraction.median_ms_per_document ?? undefined}
          timeCaption="Median time per document"
        />
        <TaskCharts
          title="Investigation"
          ids={ids}
          selected={selection.selected.investigation}
          label={label}
          accuracy={(id) => {
            const c = summary.models[id]?.investigation;
            return c && { count: c.value_correct, of: c.cases };
          }}
          accuracyCaption="Right answers"
          cost={(id) => summary.models[id]?.investigation.cost_usd}
          time={(id) => summary.models[id]?.investigation.median_ms ?? undefined}
          timeCaption="Median time per case"
        />
      </div>
      <h3>All metrics</h3>
      <div className={styles.scroll}>
        <table className={`table ${styles.metrics}`}>
          <thead>
            <tr>
              <th>Metric</th>
              {ids.map((id) => (
                <th key={id} className="right">
                  {label(id)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <MetricGroup
              title="Extraction"
              ids={ids}
              selected={selection.selected.extraction}
              metrics={EXTRACTION_METRICS}
              counts={(id) => summary.models[id]?.extraction}
            />
            <MetricGroup
              title="Investigation"
              ids={ids}
              selected={selection.selected.investigation}
              metrics={INVESTIGATION_METRICS}
              counts={(id) => summary.models[id]?.investigation}
            />
          </tbody>
        </table>
      </div>
      <Failures
        groups={[
          {
            title: "Extraction",
            rows: rows.filter((row) => row.task === "extraction" && row.correct === false),
            columns: extractionColumns(label),
          },
          {
            title: "Investigation",
            rows: rows.filter((row) => row.task === "investigation" && row.value_correct === false),
            columns: investigationColumns(label),
          },
        ]}
      />
    </>
  );
}

interface GroupProps<T> {
  title: string;
  ids: string[];
  selected: string;
  metrics: Metric<T>[];
  counts: (id: string) => T | undefined;
}

function MetricGroup<T>({ title, ids, selected, metrics, counts }: GroupProps<T>) {
  return (
    <>
      <tr className={styles.groupRow}>
        <th scope="rowgroup">{title}</th>
        {ids.map((id) => (
          <td key={id} className="right">
            {id === selected && <Tag tone="accent">Selected</Tag>}
          </td>
        ))}
      </tr>
      {metrics.map((metric) => (
        <tr key={metric.label}>
          <th scope="row" className={styles.metricName}>
            {metric.label}
          </th>
          {ids.map((id) => {
            const value = counts(id);
            return (
              <td key={id} className="right num">
                {value ? metric.value(value) : "—"}
              </td>
            );
          })}
        </tr>
      ))}
    </>
  );
}

export function extractionColumns(label: (id: string) => string): FailureColumn[] {
  return [
    { key: "model", label: "Model", format: (value) => label(String(value)) },
    { key: "packet", label: "Packet" },
    { key: "document", label: "Document" },
    { key: "option", label: "Option" },
    { key: "field", label: "Field", format: fieldName },
    { key: "expected", label: "Expected", format: cents },
    { key: "got", label: "Extracted", format: cents },
    { key: "outcome", label: "Outcome", format: words },
    { key: "status", label: "Status", format: words },
  ];
}

export function investigationColumns(label: (id: string) => string): FailureColumn[] {
  return [
    { key: "model", label: "Model", format: (value) => label(String(value)) },
    { key: "packet", label: "Packet" },
    { key: "case", label: "Case" },
    { key: "expected_verdict", label: "Expected", format: words },
    { key: "verdict", label: "Verdict", format: words },
    {
      key: "wrong_fix",
      label: "Wrong fix",
      format: (value, row) =>
        value ? (row.wrong_fix_verified ? "Yes, passed every check" : "Yes") : "No",
    },
    {
      key: "status",
      label: "Run",
      format: (value, row) =>
        row.stop_reason ? `${words(value)}: ${String(row.stop_reason)}` : words(value),
    },
  ];
}

const preciseUsd = (usd: number) => `$${usd.toFixed(usd < 0.1 ? 4 : 2)}`;

/** A scatter only says something when the points differ on its vertical axis. */
const distinct = (values: number[]) => values.length > 1 && new Set(values).size === values.length;

interface TaskProps {
  title: string;
  ids: string[];
  selected: string;
  label: (id: string) => string;
  accuracy: (id: string) => Ratio | undefined;
  accuracyCaption: string;
  cost: (id: string) => number | undefined;
  time: (id: string) => number | undefined;
  timeCaption: string;
}

const overlaps = (a: Ratio, b: Ratio) => {
  const [aLow, aHigh] = wilson(a);
  const [bLow, bHigh] = wilson(b);
  return aLow <= bHigh && bLow <= aHigh;
};

/** What the accuracy bars can and cannot say: a set every model aced, or a pick within the noise. */
function accuracyNote(
  ids: string[],
  selected: string,
  accuracy: (id: string) => Ratio | undefined,
  short: (id: string) => string,
): string | undefined {
  const ratios = ids.flatMap((id) => {
    const ratio = accuracy(id);
    return ratio ? [{ id, ratio }] : [];
  });
  if (ratios.length > 1 && ratios.every(({ ratio }) => ratio.count === ratio.of)) {
    return "Every model got all of these right, so this development set cannot tell them apart.";
  }
  const pick = ratios.find(({ id }) => id === selected)?.ratio;
  const close = ratios.filter(({ id, ratio }) => id !== selected && pick && overlaps(pick, ratio));
  if (!pick || close.length === 0) return undefined;
  return `Chosen by the rule. Its lead over ${close.map(({ id }) => short(id)).join(" and ")} is within the 95% interval, so this set does not show it is more accurate.`;
}

/** Accuracy, cost and time per model for one task, plus accuracy against cost; the selected model is marked. */
function TaskCharts({
  title,
  ids,
  selected,
  label,
  accuracy,
  accuracyCaption,
  cost,
  time,
  timeCaption,
}: TaskProps) {
  const note = (id: string) => (id === selected ? "Selected" : undefined);
  const short = (id: string) => label(id).replace(/^Claude /, "");
  const bars = (value: (id: string) => number | undefined, display: (n: number) => string) =>
    ids.flatMap((id) => {
      const n = value(id);
      return n == null
        ? []
        : [
            {
              label: short(id),
              value: n,
              display: display(n),
              note: note(id),
              tone: id === selected ? ("accent" as const) : ("neutral" as const),
            },
          ];
    });
  const points = ids.flatMap((id) => {
    const ratio = accuracy(id);
    const usd = cost(id);
    return ratio && usd != null && ratio.of
      ? [
          {
            label: short(id),
            x: usd,
            y: ratio.count / ratio.of,
            xLabel: formatUsd(usd),
            yLabel: formatRatio(ratio),
            highlight: id === selected,
          },
        ]
      : [];
  });
  return (
    <section className={styles.chartPanel} aria-label={`${title} by model`}>
      <h3>{title}</h3>
      {accuracyNote(ids, selected, accuracy, short) && (
        <p className={styles.chartNote}>{accuracyNote(ids, selected, accuracy, short)}</p>
      )}
      <figure className={styles.rates}>
        <figcaption className="meta">{accuracyCaption}</figcaption>
        <ul>
          {ids.map((id) => {
            const ratio = accuracy(id);
            return ratio ? (
              <li key={id}>
                <span className={styles.rateModel}>
                  {short(id)}
                  {note(id) && <span className={styles.selectedNote}>Selected</span>}
                </span>
                <RateBar ratio={ratio} tone={id === selected ? "accent" : "neutral"} />
              </li>
            ) : null;
          })}
        </ul>
      </figure>
      <ValueBars caption="Cost of the run" items={bars(cost, preciseUsd)} />
      <ValueBars
        caption={`${timeCaption} (median only is recorded)`}
        items={bars(time, formatMs)}
      />
      {distinct(points.map((point) => point.y)) && (
        <Scatter points={points} xTitle="cost of the run" yTitle={accuracyCaption} />
      )}
    </section>
  );
}
