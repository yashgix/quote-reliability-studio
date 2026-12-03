import type { BaselineSummary, InvestigationEvalSummary, ModelComparisonSummary } from "../api";
import { isRatio } from "./metrics";

/**
 * Stored eval results keep the shape of the script version that wrote them, so each dedicated view checks for every
 * field it reads; anything else is shown by the generic renderer as an older result format.
 */
type Summary = Record<string, unknown>;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const numbers = (value: Record<string, unknown>, keys: string[]) =>
  keys.every((key) => typeof value[key] === "number");

function isTaskSelection(value: unknown): boolean {
  return isObject(value) && typeof value.model === "string" && typeof value.rule_met === "boolean";
}

export function isModelComparison(summary: Summary): boolean {
  const { models, selection } = summary;
  if (!isObject(models) || !isObject(selection)) return false;
  return (
    isObject(selection.selected) &&
    typeof selection.rule === "string" &&
    isTaskSelection(selection.extraction) &&
    isTaskSelection(selection.investigation) &&
    Object.values(models).every(
      (model) =>
        isObject(model) && isExtraction(model.extraction) && isInvestigation(model.investigation),
    )
  );
}

function isExtraction(value: unknown): boolean {
  return (
    isObject(value) &&
    numbers(value, ["fields", "correct", "abstained_correctly", "wrong_value", "missed"])
  );
}

const INVESTIGATION_COUNTS = [
  "cases",
  "verdict_correct",
  "value_correct",
  "wrong_fixes",
  "wrong_fixes_passing_checks",
  "abstain_expected",
  "abstain_correct",
  "stopped_or_failed",
  "cost_usd",
];

function isInvestigation(value: unknown): boolean {
  return isObject(value) && numbers(value, INVESTIGATION_COUNTS);
}

function isRates(value: unknown): boolean {
  if (!isObject(value) || !isObject(value.b2_status)) return false;
  if (!numbers(value, ["claims", "wrong", "right"])) return false;
  return ["B0", "B1", "B2"].every((baseline) => {
    const rates = value[baseline];
    return (
      isObject(rates) &&
      isRatio(rates.wrong_accepted) &&
      isRatio(rates.wrong_among_accepted) &&
      isRatio(rates.right_rejected)
    );
  });
}

/** The checks rerun on another system's stored extraction: rates without an extraction of their own. */
export function isChecksOnly(summary: Summary): boolean {
  return (
    summary.extraction === undefined &&
    isRates(summary.natural) &&
    ["injected", "challenge"].every((set) => summary[set] === undefined || isRates(summary[set]))
  );
}

export function isBaseline(summary: Summary): boolean {
  if (isChecksOnly(summary)) return true;
  return (
    typeof summary.model === "string" &&
    isExtraction(summary.extraction) &&
    ["natural", "injected", "challenge"].every(
      (set) => summary[set] === undefined || isRates(summary[set]),
    )
  );
}

export function isInvestigationEval(summary: Summary): boolean {
  return typeof summary.model === "string" && isInvestigation(summary);
}

export const asModelComparison = (summary: Summary) => summary as unknown as ModelComparisonSummary;
export const asBaseline = (summary: Summary) => summary as unknown as BaselineSummary;
export const asInvestigationEval = (summary: Summary) =>
  summary as unknown as InvestigationEvalSummary;
