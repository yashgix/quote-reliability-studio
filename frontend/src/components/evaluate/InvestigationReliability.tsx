import type { EvalRun, InvestigationEvalSummary, ModelComparisonSummary } from "../../api";
import {
  answersHeadline,
  caseFailure,
  INVESTIGATION_METRICS,
  ratio,
  runContext,
  words,
} from "../../lib/evalMetrics";
import { formatDateTime, shortCommit } from "../../lib/format";
import { modelLabel, useEvals, useHealth } from "../../lib/queries";
import { Conclusion } from "./Conclusion";
import styles from "./Evaluate.module.css";
import { Failures, type FailureColumn } from "./Failures";
import { CaseGrid } from "./CaseGrid";
import { InvestigationOutcomes } from "./Outcomes";

const CASE_COLUMNS: FailureColumn[] = [
  { key: "case", label: "Case" },
  { key: "expected_verdict", label: "Expected", format: words },
  { key: "verdict", label: "Got", format: words },
  { key: "why", label: "Why", format: (_, row) => caseFailure(row) },
];

interface Props {
  summary: InvestigationEvalSummary;
  run: EvalRun;
}

const packets = (run: EvalRun) => (run.summary.inputs as { packets?: string } | undefined)?.packets;

/**
 * The same model can score differently here and in the model comparison because they are separate runs; this
 * names both runs and the comparison's own number so the reader does not have to reconcile them.
 */
function separateRunNote(
  run: EvalRun,
  summary: InvestigationEvalSummary,
  comparison: EvalRun | undefined,
  label: (id: string) => string,
): string | undefined {
  if (!comparison) return undefined;
  const there = (comparison.summary as unknown as ModelComparisonSummary).models?.[summary.model]
    ?.investigation;
  const theirs = there
    ? ` There, ${label(summary.model)} had ${ratio(there.wrong_fixes_passing_checks, there.cases)} wrong fixes that passed every check.`
    : "";
  const known = packets(run) && packets(comparison);
  const samePackets = packets(run) === packets(comparison);
  const inputs = known ? (samePackets ? " Same packets." : " Different packets.") : "";
  return (
    `Separate run from the model comparison: this one ran ${formatDateTime(run.created_at)} at commit ` +
    `${shortCommit(run.commit)}, the comparison ${formatDateTime(comparison.created_at)} at commit ` +
    `${shortCommit(comparison.commit)}.${theirs}${inputs}`
  );
}

export function InvestigationReliability({ summary, run }: Props) {
  const health = useHealth();
  const evals = useEvals();
  const label = (id: string) => modelLabel(health.data?.models, id);
  const comparison = evals.data?.find(
    (other) => other.kind === "model_comparison" && other.data_split === run.data_split,
  );
  const items: [string, string][] = [
    ...INVESTIGATION_METRICS.map((metric): [string, string] => [
      metric.label,
      metric.value(summary),
    ]),
    ["Right verdicts", ratio(summary.verdict_correct, summary.cases)],
    ["Abstained when an answer existed", ratio(summary.abstained_wrongly, summary.cases)],
    ["Stopped or failed", ratio(summary.stopped_or_failed, summary.cases)],
  ];
  const conclusion = {
    title: `Investigation by ${label(summary.model)}`,
    lead: answersHeadline(summary),
    leadAlert: summary.value_correct < summary.cases,
    facts: [
      {
        label: "Wrong fixes that passed every check",
        value: ratio(summary.wrong_fixes_passing_checks, summary.cases),
        alert: summary.wrong_fixes_passing_checks > 0,
      },
      {
        label: "Correct abstentions",
        value: ratio(summary.abstain_correct, summary.abstain_expected),
      },
      { label: "Stopped or failed", value: ratio(summary.stopped_or_failed, summary.cases) },
    ],
    note: separateRunNote(run, summary, comparison, label),
  };
  return (
    <>
      <Conclusion items={[conclusion]} context={runContext(run)} />
      {run.rows.length > 0 && (
        <div className={styles.reliability}>
          <figure className={styles.chartPanel}>
            <figcaption className="meta">How the {run.rows.length} cases ended</figcaption>
            <InvestigationOutcomes run={run} />
          </figure>
          <figure className={styles.chartPanel}>
            <figcaption className="meta">Every case, in run order</figcaption>
            <CaseGrid rows={run.rows} />
          </figure>
        </div>
      )}
      <h3>All counts</h3>
      <p className="meta">
        Investigated by {label(summary.model)}, values extracted by{" "}
        {label(summary.extraction_model)}. Unit: {summary.unit}.
      </p>
      <dl className={styles.summary}>
        {items.map(([name, value]) => (
          <div key={name}>
            <dt className="muted">{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <Failures
        open
        groups={[
          {
            title: "Wrong answers",
            rows: run.rows.filter((row) => row.value_correct === false),
            columns: CASE_COLUMNS,
          },
        ]}
      />
    </>
  );
}
