export type Outcome =
  | "right"
  | "wrong_fix_checked"
  | "wrong_fix"
  | "wrong_no_error"
  | "wrongly_abstained"
  | "stopped"
  | "other_wrong";

export const OUTCOME_LABELS: Record<Outcome, string> = {
  right: "Right",
  wrong_fix_checked: "Wrong fix that passed every check",
  wrong_fix: "Wrong fix, caught by the checks",
  wrong_no_error: "Said no error, but there was one",
  wrongly_abstained: "Said there was not enough evidence, but there was",
  stopped: "Stopped before giving an answer",
  other_wrong: "Right answer, but the wrong value or place",
};

export const OUTCOME_ORDER = Object.keys(OUTCOME_LABELS) as Outcome[];

/** How one stored investigation case ended, worst kinds of wrong kept apart. */
export function caseOutcome(row: Record<string, unknown>): Outcome {
  if (row.status !== undefined && row.status !== "done") return "stopped";
  if (row.value_correct === true) return "right";
  if (row.wrong_fix) return row.wrong_fix_verified ? "wrong_fix_checked" : "wrong_fix";
  const verdict = row.verdict;
  if (verdict !== row.expected_verdict && verdict === "no_error") return "wrong_no_error";
  if (verdict !== row.expected_verdict && verdict === "insufficient_evidence") {
    return "wrongly_abstained";
  }
  return "other_wrong";
}

export function outcomeCounts(rows: Record<string, unknown>[]): Record<Outcome, number> {
  const counts = Object.fromEntries(OUTCOME_ORDER.map((outcome) => [outcome, 0])) as Record<
    Outcome,
    number
  >;
  for (const row of rows) counts[caseOutcome(row)] += 1;
  return counts;
}
