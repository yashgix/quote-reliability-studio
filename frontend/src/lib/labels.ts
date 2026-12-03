import type { Document, EvalRun, Field, Investigation, Status, Value, Verdict } from "../api";

export const FIELDS: Field[] = [
  "premium",
  "taxes_fees",
  "total",
  "each_occurrence",
  "general_aggregate",
  "deductible",
];

export const FIELD_LABELS: Record<Field, string> = {
  premium: "Premium",
  taxes_fees: "Taxes & fees",
  total: "Total",
  each_occurrence: "Each occurrence",
  general_aggregate: "General aggregate",
  deductible: "Deductible",
};

/** Fields as the comparison groups them: what the quote costs, then what it covers. */
export const FIELD_GROUPS: { label: string; fields: Field[] }[] = [
  { label: "Pricing", fields: ["premium", "taxes_fees", "total"] },
  { label: "Coverage", fields: ["each_occurrence", "general_aggregate", "deductible"] },
];

export type DisplayStatus = Status | "approved";

export const STATUS_LABELS: Record<DisplayStatus, string> = {
  verified: "Checks passed",
  discrepancy: "A check failed",
  needs_review: "Needs review",
  missing: "Not found",
  approved: "Approved by reviewer",
};

/** What a finding claims, in words that hold whether or not a reviewer has agreed yet. */
export const VERDICT_LABELS: Record<Verdict, string> = {
  confirmed_error: "wrong value",
  no_error: "no error",
  insufficient_evidence: "not enough evidence",
};

/** Until a reviewer approves it, a finding is only the agent's claim and says so. */
export function verdictLabel(verdict: Verdict, review: Investigation["review"]): string {
  if (review === "approved") return `Reviewer: ${VERDICT_LABELS[verdict]}`;
  if (review === "rejected") return `Rejected: agent said ${VERDICT_LABELS[verdict]}`;
  return `Agent: ${VERDICT_LABELS[verdict]}`;
}

export const RUN_STATUS_LABELS: Record<Investigation["status"], string> = {
  running: "Running",
  cancelling: "Cancelling",
  done: "Done",
  failed: "Failed",
  stopped: "Stopped",
};

export const REVIEW_LABELS: Record<Investigation["review"], string> = {
  pending: "Awaiting review",
  approved: "Approved by reviewer",
  rejected: "Rejected by reviewer",
};

export const SPLIT_LABELS: Record<EvalRun["data_split"], string> = {
  dev: "Development",
  heldout: "Held-out (kept aside)",
  fresh: "Fresh confirmation",
  confirm: "Independent confirmation",
  confirm3: "Final confirmation",
  regression: "Regression",
};

const named = (split: string) =>
  SPLIT_LABELS[split as EvalRun["data_split"]] ?? split.charAt(0).toUpperCase() + split.slice(1);

/** A split with no label of its own still gets a readable name; a note in brackets means chosen cases. */
export function splitLabel(split: string): string {
  const [base = split, note] = split.split(" (");
  return note ? `${named(base)}, chosen cases run again` : named(split);
}

/** A development recheck: chosen cases of a set already seen, run again after changes. Never a frozen result. */
export const isRecheck = (run: Pick<EvalRun, "name" | "data_split">) =>
  /recheck/i.test(run.name) || /recheck|seen/i.test(run.data_split);

export const runSplitLabel = (run: Pick<EvalRun, "name" | "data_split">) =>
  isRecheck(run) ? "Run again (not a final result)" : splitLabel(run.data_split);

export const isActive = (status: Investigation["status"]) =>
  status === "running" || status === "cancelling";

export function displayStatus(value: Value): DisplayStatus {
  const action = value.decision?.action;
  return action === "approved" || action === "corrected" ? "approved" : value.status;
}

export function isFlagged(value: Value): boolean {
  const status = displayStatus(value);
  return status !== "verified" && status !== "approved";
}

export function shownAmount(value: Value): { cents?: number; text?: string } {
  const decision = value.decision;
  if (decision?.action === "corrected") {
    return { cents: decision.value_cents, text: decision.value_text };
  }
  return { cents: value.value_cents, text: value.value_text };
}

/** A value someone still has to look at: discrepancies and needs-review, not yet decided by a reviewer. */
export function isUnresolved(value: Value): boolean {
  const status = displayStatus(value);
  return status === "discrepancy" || status === "needs_review";
}

/** How many values are in each displayed status. */
export function countByStatus(values: Value[]): Record<DisplayStatus, number> {
  const counts = { verified: 0, needs_review: 0, discrepancy: 0, missing: 0, approved: 0 };
  for (const value of values) counts[displayStatus(value)] += 1;
  return counts;
}

/** Values that stand now: from the current extraction, on documents no later version replaced. */
export function standingValues(values: Value[], documents: Document[]): Value[] {
  const old = new Set(documents.filter((d) => d.superseded_by != null).map((d) => d.id));
  return values.filter((value) => value.current !== false && !old.has(value.document_id));
}

/** Unresolved values on current documents, kept apart from those on superseded versions of a quote. */
export function unresolvedByVersion(
  values: Value[],
  documents: Document[],
): { current: Value[]; superseded: Value[] } {
  const old = new Set(documents.filter((d) => d.superseded_by != null).map((d) => d.id));
  const unresolved = values.filter((value) => value.current !== false && isUnresolved(value));
  return {
    current: unresolved.filter((value) => !old.has(value.document_id)),
    superseded: unresolved.filter((value) => old.has(value.document_id)),
  };
}
