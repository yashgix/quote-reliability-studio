import { useState } from "react";
import type { EvalRun } from "../../api";
import {
  asBaseline,
  asInvestigationEval,
  asModelComparison,
  isBaseline,
  isInvestigationEval,
  isModelComparison,
} from "../../lib/evalShapes";
import { Baselines } from "./Baselines";
import { EvalFrame } from "./EvalFrame";
import { GenericEval } from "./GenericEval";
import { InvestigationReliability } from "./InvestigationReliability";
import { ModelComparison } from "./ModelComparison";

/** Runs sharing one name, newest first: shows the newest unless another is picked. */
export function EvalGroup({ runs }: { runs: EvalRun[] }) {
  const [pickedId, setPickedId] = useState<number>();
  const run = runs.find((item) => item.id === pickedId) ?? runs[0];
  if (!run) return null;
  return (
    <EvalFrame
      run={run}
      method={selectionRule(run)}
      others={runs.filter((item) => item !== run)}
      othersLabel={run === runs[0] ? "Earlier runs" : "Other runs"}
      onPick={(item) => setPickedId(item.id)}
    >
      <EvalBody run={run} />
    </EvalFrame>
  );
}

function selectionRule(run: EvalRun): string | undefined {
  const selection = run.summary.selection as { rule?: unknown } | undefined;
  return typeof selection?.rule === "string" ? selection.rule : undefined;
}

function EvalBody({ run }: { run: EvalRun }) {
  const summary = run.summary;
  if (run.kind === "model_comparison" && isModelComparison(summary)) {
    return <ModelComparison summary={asModelComparison(summary)} run={run} />;
  }
  if (run.kind === "baseline" && isBaseline(summary)) {
    return <Baselines summary={asBaseline(summary)} run={run} />;
  }
  if (run.kind === "investigation" && isInvestigationEval(summary)) {
    return <InvestigationReliability summary={asInvestigationEval(summary)} run={run} />;
  }
  return (
    <>
      {run.kind !== "replay" && <p className="meta">Older result format, shown as stored.</p>}
      <GenericEval run={run} />
    </>
  );
}

const SPLIT_ORDER: EvalRun["data_split"][] = ["heldout", "fresh", "dev", "regression"];

/**
 * Groups runs by name, newest first inside each group, and orders the groups by importance rather than recency:
 * held-out, then fresh confirmation, then development. Older runs of a name stay in its group as history.
 */
export function groupByName(runs: EvalRun[]): EvalRun[][] {
  const groups = new Map<string, EvalRun[]>();
  for (const run of runs) groups.set(run.name, [...(groups.get(run.name) ?? []), run]);
  const rank = (group: EvalRun[]) => SPLIT_ORDER.indexOf(group[0]?.data_split ?? "dev");
  return [...groups.values()].toSorted((a, b) => rank(a) - rank(b));
}
