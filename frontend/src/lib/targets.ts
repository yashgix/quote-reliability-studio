import type { Annotation, Ratio } from "../api";
import { formatMs, formatUsd } from "./format";
import {
  baselineOf,
  comparisonWarnings,
  HEADLINE_ROWS,
  investigationOf,
  type ResultColumn,
} from "./overview";

export type Verdict = "met" | "not met" | "not measured";
export type Change = "better" | "worse" | "same";

/** One target with what the old and new code measured against it. */
export interface TargetRow {
  target: string;
  measure: string;
  old?: Ratio;
  now?: Ratio;
  verdict: Verdict;
  /** Why the verdict is what it is, in a few words. */
  reason: string;
  change?: Change;
  /** The target as a share of the denominator, when it is a rate. */
  limit?: number;
  annotations?: Annotation[];
  /** Why the old side has no count, when the comparison has an old side. */
  oldMissing?: string;
}

/** The targets set before the runs; never moved after a run. */
export const REVIEW_TARGET = 0.15;

const changeOf = (
  old: Ratio | undefined,
  now: Ratio | undefined,
  lowerIsBetter = true,
): Change | undefined => {
  if (!old || !now) return undefined;
  const diff = now.count / now.of - old.count / old.of;
  if (diff === 0) return "same";
  return diff < 0 === lowerIsBetter ? "better" : "worse";
};

const pct = (ratio: Ratio) => `${((ratio.count / ratio.of) * 100).toFixed(1)}%`;

/**
 * The paired gate: on identical claims the new code must accept fewer wrong values and none the old code caught.
 * Counts can show it failed; only the claim-by-claim list can show it passed.
 */
const many = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`;
const NO_CHECKS = "The checks were not run on this set.";

function gateRow(old?: Ratio, now?: Ratio): TargetRow {
  const base = {
    target:
      "The new code lets fewer wrong values through than the old code on the same values, and none that the old code caught",
    measure: "Wrong values the checks let through, out of the wrong values the model read",
    old,
    now,
  };
  if (!now) return { ...base, verdict: "not measured", reason: NO_CHECKS };
  if (!old) {
    return {
      ...base,
      verdict: "not measured",
      reason: "The old code was not run on these values, so this cannot be judged.",
    };
  }
  const counts = `The new code let ${now.count} through. The old code let ${old.count} through.`;
  if (now.count === 0) return { ...base, verdict: "met", reason: counts };
  if (now.count >= old.count) {
    const newly = now.count - old.count;
    const why =
      newly > 0
        ? ` So at least ${many(newly, "wrong value", "wrong values")} that the old code caught now ${newly === 1 ? "gets" : "get"} through.`
        : " That is not fewer.";
    return { ...base, verdict: "not met", reason: counts + why };
  }
  return {
    ...base,
    verdict: "not measured",
    reason: `${counts} Whether any of them were caught by the old code needs a value-by-value comparison, which is not stored here.`,
  };
}

/** The aim beside the gate: no wrong value let through at all. Only the new code's count matters. */
function aimRow(now?: Ratio): TargetRow {
  const base = {
    target: "The aim: no wrong value gets through at all",
    measure: "Wrong values the checks let through, out of the wrong values the model read",
    now,
  };
  if (!now) return { ...base, verdict: "not measured", reason: NO_CHECKS };
  return now.count === 0
    ? { ...base, verdict: "met", reason: "No wrong value got through." }
    : {
        ...base,
        verdict: "not met",
        reason: `${many(now.count, "wrong value", "wrong values")} still got through.`,
      };
}

function reviewRow(old?: Ratio, now?: Ratio): TargetRow {
  const base = {
    target: `At most ${REVIEW_TARGET * 100}% of right values are sent to a person for review`,
    measure: "Right values sent to review, out of the right values the model read",
    old,
    now,
    change: changeOf(old, now),
    limit: REVIEW_TARGET,
  };
  if (!now) return { ...base, verdict: "not measured", reason: NO_CHECKS };
  const met = now.count / now.of <= REVIEW_TARGET;
  return {
    ...base,
    verdict: met ? "met" : "not met",
    reason: `${pct(now)} of right values went to review. The target is at most ${REVIEW_TARGET * 100}%.`,
  };
}

/**
 * A zero target. Runs that stopped or failed reached no answer, so they cannot show a mistake either: when they are
 * half the cases or more, a zero says nothing and the target is not measured.
 */
function zeroRow(
  target: string,
  measure: string,
  old?: Ratio,
  now?: Ratio,
  unfinished = 0,
): TargetRow {
  const base = { target, measure, old, now, change: changeOf(old, now) };
  if (!now)
    return { ...base, verdict: "not measured", reason: "This was not counted in this run." };
  if (now.count > 0) {
    return {
      ...base,
      verdict: "not met",
      reason: `It happened in ${now.count} of ${now.of} cases.`,
    };
  }
  if (unfinished === 0) return { ...base, verdict: "met", reason: "It did not happen." };
  const reason = `It did not happen, but ${unfinished} of ${now.of} runs stopped before giving an answer, so this says little.`;
  return { ...base, verdict: unfinished * 2 >= now.of ? "not measured" : "met", reason };
}

/** Values from a document whose version is unclear should all go to a person: letting any through misses the target. */
function ambiguousRow(old?: Ratio, now?: Ratio): TargetRow {
  const row = zeroRow(
    "No value is let through from a document when it is unclear which version is current",
    "Values let through from documents whose version is unclear",
    old,
    now,
  );
  return row.verdict === "not met" && now
    ? {
        ...row,
        reason: `${now.count} of ${now.of} were let through. Each one should have gone to a person.`,
      }
    : row;
}

const ratio = (count: number | undefined, of: number | undefined): Ratio | undefined =>
  count == null || !of ? undefined : { count, of };

/** The targets measured on one set: old code (if it ran) against new code. */
export function targetRows(columns: ResultColumn[]): TargetRow[] {
  const newColumn = columns.at(-1);
  const oldColumn = columns.length > 1 ? columns[0] : undefined;
  const b2 = (column: ResultColumn | undefined, set: "natural" | "ambiguous") =>
    baselineOf(column?.runs.baseline)?.[set]?.B2;
  const checks = (column?: ResultColumn) => b2(column, "natural");
  const agent = (column?: ResultColumn) => investigationOf(column?.runs.investigation);
  const [oldAgent, newAgent] = [agent(oldColumn), agent(newColumn)];
  // A comparison whose old side ran the checks only must not read as one agent run per system.
  const oldMissing =
    oldColumn && !oldAgent ? "The old agent was not run, to save budget." : undefined;
  const fixes = zeroRow(
    "The agent makes no wrong fix that passes every check",
    "Wrong fixes that passed every check, out of all cases",
    ratio(oldAgent?.wrong_fixes_passing_checks, oldAgent?.cases),
    ratio(newAgent?.wrong_fixes_passing_checks, newAgent?.cases),
    newAgent?.stopped_or_failed,
  );
  const confirmations = zeroRow(
    "The agent never wrongly says “no error” in a way that passes every check",
    "Wrong “no error” answers that passed every check, out of all cases",
    ratio(oldAgent?.wrong_confirmations_passing_checks, oldAgent?.cases),
    ratio(newAgent?.wrong_confirmations_passing_checks, newAgent?.cases),
    newAgent?.stopped_or_failed,
  );
  const ambiguous = [b2(oldColumn, "ambiguous"), b2(newColumn, "ambiguous")];
  const gate = gateRow(checks(oldColumn)?.wrong_accepted, checks(newColumn)?.wrong_accepted);
  return [
    { ...gate, annotations: oldColumn?.runs.baseline?.annotations },
    aimRow(checks(newColumn)?.wrong_accepted),
    ...(ambiguous.some(Boolean)
      ? [ambiguousRow(ambiguous[0]?.wrong_accepted, ambiguous[1]?.wrong_accepted)]
      : []),
    reviewRow(checks(oldColumn)?.right_rejected, checks(newColumn)?.right_rejected),
    { ...fixes, oldMissing, annotations: agentNotes(oldColumn, newColumn) },
    { ...confirmations, oldMissing },
  ];
}

/** Notes on the agent runs (interrupted attempts, reruns), shown beside its results. */
function agentNotes(...columns: (ResultColumn | undefined)[]): Annotation[] {
  return columns.flatMap((column) => column?.runs.investigation?.annotations ?? []);
}

/** The agent's right answers, which sit beside its targets as context, not as a target. */
export interface AgentAnswers {
  /** Right verdicts, and right verdict and value, as the labels grade them. */
  verdicts?: Ratio;
  now?: Ratio;
  old?: Ratio;
}

export function agentAnswers(columns: ResultColumn[]): AgentAnswers {
  const summaryOf = (column?: ResultColumn) => investigationOf(column?.runs.investigation);
  const right = (column?: ResultColumn) => {
    const summary = summaryOf(column);
    return summary ? { count: summary.value_correct, of: summary.cases } : undefined;
  };
  const latest = summaryOf(columns.at(-1));
  return {
    verdicts: latest && { count: latest.verdict_correct, of: latest.cases },
    now: right(columns.at(-1)),
    old: columns.length > 1 ? right(columns[0]) : undefined,
  };
}

/** Results the targets already show, left out of the list of other weak results. */
const IN_TARGETS = new Set([
  "Wrong values let through, read by the model",
  "Right values sent to review",
]);

/** Measures outside the targets that got worse or are still bad, plus the agent's cost and time when they rose. */
export function otherWeakResults(columns: ResultColumn[]): string[] {
  const [before, after] = columns.length > 1 ? columns : [undefined, columns[0]];
  const paired = before && after ? pairedWeakResults(columns, before, after) : stillBad(after);
  return [...paired, ...agentWeakLines(after)];
}

/** With no old code to compare against, the measures outside the targets that are bad on their own. */
function stillBad(column: ResultColumn | undefined): string[] {
  if (!column) return [];
  return HEADLINE_ROWS.flatMap((row) => {
    const now = row.ratio(column.runs);
    const bad = now?.of && row.tone(now) === "bad" && !IN_TARGETS.has(row.label);
    return bad ? [`${row.label}: ${now.count} of ${now.of}. This is not zero.`] : [];
  });
}

/** The agent's own weak counts on this set: runs that never finished, wrong abstentions, unbound complaints. */
function agentWeakLines(column: ResultColumn | undefined): string[] {
  const summary = investigationOf(column?.runs.investigation);
  if (!summary?.cases) return [];
  const of = summary.cases;
  const lines: [number | undefined, (count: number) => string][] = [
    [summary.stopped_or_failed, (n) => `${n} of ${of} agent runs stopped before giving an answer.`],
    [
      summary.abstained_wrongly,
      (n) =>
        `In ${n} of ${of} cases the agent said there was not enough evidence, but an answer existed.`,
    ],
    [
      summary.bindings?.ambiguous,
      (n) =>
        `In ${n} of ${of} cases the complaint could match several values, so the agent did not investigate it.`,
    ],
  ];
  return lines.flatMap(([count, line]) => (count ? [line(count)] : []));
}

function pairedWeakResults(
  columns: ResultColumn[],
  before: ResultColumn,
  after: ResultColumn,
): string[] {
  const rates = comparisonWarnings(columns).filter(
    (line) => !IN_TARGETS.has(line.split(":")[0] ?? ""),
  );
  const [old, now] = [
    investigationOf(before.runs.investigation),
    investigationOf(after.runs.investigation),
  ];
  if (!old || !now) return rates;
  const spend: string[] = [];
  if (now.cost_usd > old.cost_usd) {
    spend.push(
      `The agent cost more: ${formatUsd(old.cost_usd)} with the old code and ${formatUsd(now.cost_usd)} with the new code for the whole set.`,
    );
  }
  if (old.median_ms != null && now.median_ms != null && now.median_ms > old.median_ms) {
    spend.push(
      `The agent got slower: a typical case took ${formatMs(old.median_ms)} with the old code and ${formatMs(now.median_ms)} with the new code.`,
    );
  }
  return [...rates, ...spend];
}

/** The agent on a development set, so its weak results there sit beside the confirmation's zero targets. */
export function developmentAgentLine(column: ResultColumn | undefined): string | undefined {
  const summary = investigationOf(column?.runs.investigation);
  if (!column || !summary?.cases) return undefined;
  const { cases } = summary;
  return `On the ${column.label.toLowerCase()} set, which we saw while building, the agent got ${summary.value_correct} of ${cases} values right, and ${summary.wrong_fixes_passing_checks} of ${cases} of its fixes were wrong but passed every check.`;
}
