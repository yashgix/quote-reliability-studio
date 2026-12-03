import type { EvalRun } from "../../api";
import { OUTCOME_LABELS, OUTCOME_ORDER, outcomeCounts, type Outcome } from "../../lib/outcomes";
import { StackedBar, type ChartTone } from "./Charts";

const OUTCOME_TONES: Record<Outcome, ChartTone> = {
  right: "ok",
  wrong_fix_checked: "bad",
  wrong_fix: "warn",
  wrong_no_error: "agent",
  wrongly_abstained: "neutral",
  stopped: "ink",
  other_wrong: "accent",
};

/** How the cases of one investigation run ended, by kind of outcome. */
export function InvestigationOutcomes({ run }: { run: EvalRun }) {
  const counts = outcomeCounts(run.rows);
  return (
    <StackedBar
      total={run.rows.length}
      segments={OUTCOME_ORDER.map((outcome) => ({
        key: outcome,
        label: OUTCOME_LABELS[outcome],
        count: counts[outcome],
        tone: OUTCOME_TONES[outcome],
      }))}
    />
  );
}
