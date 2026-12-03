import type { EvalRun, ExtractionCounts, InvestigationCounts } from "../api";
import { formatCents, formatDateTime, formatMs, formatUsd, shortCommit } from "./format";
import { FIELD_LABELS, splitLabel } from "./labels";
import { formatRatio, humanize } from "./metrics";

export interface Metric<T> {
  label: string;
  value: (counts: T) => string;
}

export const ratio = (count: number | undefined, of: number | undefined) =>
  count == null || of == null ? "—" : formatRatio({ count, of });

const time = (ms: number | null | undefined) => (ms == null ? "—" : formatMs(ms));

export const EXTRACTION_METRICS: Metric<ExtractionCounts>[] = [
  {
    label: "Correct fields",
    value: (c) => ratio(c.right ?? c.correct + c.abstained_correctly, c.fields),
  },
  { label: "Wrong values", value: (c) => ratio(c.wrong_value, c.fields) },
  {
    label: "Wrong values that passed every check",
    value: (c) => ratio(c.wrong_value_passing_checks, c.fields),
  },
  { label: "Unsafe errors", value: (c) => ratio(c.unsafe, c.fields) },
  { label: "Missed", value: (c) => ratio(c.missed, c.fields) },
  { label: "In options not found", value: (c) => ratio(c.option_missing ?? 0, c.fields) },
  { label: "Schema valid on first try", value: (c) => ratio(c.schema_first_try, c.documents) },
  { label: "Cost", value: (c) => formatUsd(c.cost_usd) },
  { label: "Median time per document", value: (c) => time(c.median_ms_per_document) },
];

export const INVESTIGATION_METRICS: Metric<InvestigationCounts>[] = [
  { label: "Right answers", value: (c) => ratio(c.value_correct, c.cases) },
  { label: "Wrong fixes", value: (c) => ratio(c.wrong_fixes, c.cases) },
  {
    label: "Wrong fixes that passed every check",
    value: (c) => ratio(c.wrong_fixes_passing_checks, c.cases),
  },
  { label: "Correct abstentions", value: (c) => ratio(c.abstain_correct, c.abstain_expected) },
  {
    label: "Mean tool calls",
    value: (c) => (c.mean_tool_calls == null ? "—" : String(c.mean_tool_calls)),
  },
  { label: "Cost", value: (c) => formatUsd(c.cost_usd) },
  { label: "Median time", value: (c) => time(c.median_ms) },
];

export const cents = (value: unknown) =>
  typeof value === "number" ? formatCents(value) : value == null ? "empty" : String(value);

export const words = (value: unknown) => (typeof value === "string" ? humanize(value) : "\u2014");

export const fieldName = (value: unknown) =>
  typeof value === "string" && value in FIELD_LABELS
    ? FIELD_LABELS[value as keyof typeof FIELD_LABELS]
    : words(value);

/** Where a number comes from: data split, when the run was stored, and the commit it ran at. */
export const runContext = (run: EvalRun) =>
  `${splitLabel(run.data_split)} \u00b7 ${formatDateTime(run.created_at)} \u00b7 commit ${shortCommit(run.commit)}`;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Right and wrong answers side by side: "31 of 35 right · 4 wrong, including 1 wrong fix". */
export function answersHeadline(counts: InvestigationCounts): string {
  const wrong = counts.cases - counts.value_correct;
  const fixes = counts.wrong_fixes
    ? `, including ${plural(counts.wrong_fixes, "wrong fix", "wrong fixes")}`
    : "";
  return `${counts.value_correct} of ${counts.cases} right \u00b7 ${wrong} wrong${fixes}`;
}

/** Why one investigation case went wrong, in a few words. */
export function caseFailure(row: Record<string, unknown>): string {
  if (row.status !== "done") {
    const reason = row.stop_reason ?? row.error;
    return `${words(row.status)}${reason ? `: ${String(reason)}` : ""}`;
  }
  if (row.wrong_fix)
    return row.wrong_fix_verified ? "Wrong fix that passed every check" : "Wrong fix";
  if (row.verdict === "insufficient_evidence")
    return "Said there was not enough evidence, but the documents hold the answer";
  if (row.verdict_correct) return "Right answer, but the wrong value or place";
  return "Wrong answer";
}
