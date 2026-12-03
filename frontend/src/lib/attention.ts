import type { Check, Document, Evidence, Field, Value } from "../api";
import { formatAmount } from "./format";
import { lineRefs, type LineRef } from "./issues";

export interface AttentionItem {
  check: string;
  tone: "bad" | "warn";
  /** The point in one plain sentence. */
  text: string;
  /** The raw sentence behind it, when the text above is a digest of it. */
  detail?: string;
  /** The decisive alternative, e.g. the current version's evidence for a superseded value. */
  alternative?: { label: string; evidence: Evidence };
  lines: LineRef[];
}

/** Mirrors the server's status rule: a failed check, or a review check that could not run, needs attention. */
export const needsAttention = (check: Check) =>
  check.passed === false || (check.passed === null && check.severity === "review");

const isFailedDiscrepancy = (check: Check) =>
  check.passed === false && check.severity === "discrepancy";

/** The same field and option in the newer document; a single-option document matches on field alone. */
function currentVersionValue(value: Value, documents: Document[], values: Value[]) {
  const own = documents.find((document) => document.id === value.document_id);
  const newer = documents.find((document) => document.id === own?.superseded_by);
  if (!newer) return { newer: undefined, current: undefined };
  const candidates = values.filter((v) => v.document_id === newer.id && v.field === value.field);
  const current =
    candidates.find((v) => v.option_name === value.option_name) ??
    (candidates.length === 1 ? candidates[0] : undefined);
  return { newer, current };
}

function supersededItem(check: Check, value: Value, documents: Document[], values: Value[]) {
  const { newer, current } = currentVersionValue(value, documents, values);
  const amount = current && formatAmount(current.value_cents, current.value_text);
  const item: AttentionItem = { check: check.name, tone: "warn", text: check.detail, lines: [] };
  if (!newer || !current) return item;
  if (!amount) {
    return {
      ...item,
      text: `This is an older version of the quote. The current version, ${newer.filename}, leaves this empty.`,
    };
  }
  const page = current.evidence ? ` on page ${current.evidence.page}` : "";
  return {
    ...item,
    text: `This is an older version of the quote. The current version prints ${amount}${page}.`,
    alternative: current.evidence && {
      label: `Show the current version's evidence`,
      evidence: current.evidence,
    },
  };
}

const PRINTED: Record<Field, string> = {
  premium: "premiums",
  taxes_fees: "taxes and fees amounts",
  total: "totals",
  each_occurrence: "each occurrence limits",
  general_aggregate: "general aggregate limits",
  deductible: "deductibles",
};

const NUMBER_WORDS = ["", "One", "Two", "Three", "Four", "Five"];

/** "Two printed totals disagree: $5,612.25 vs $5,662.25", when the lines name more than one amount. */
function disagreement(field: Field, amounts: string[]): string | undefined {
  const distinct = [...new Set(amounts)];
  if (distinct.length < 2) return undefined;
  const count = NUMBER_WORDS[distinct.length] ?? String(distinct.length);
  const list =
    distinct.length === 2
      ? distinct.join(" vs ")
      : `${distinct.slice(0, -1).join(", ")} and ${distinct.at(-1) ?? ""}`;
  return `${count} printed ${PRINTED[field]} disagree: ${list}`;
}

/** Competing amounts lead with the disagreement itself; the check's own sentence moves to a detail. */
function conflictItem(check: Check, value: Value, text: string): AttentionItem {
  const lines = lineRefs(text);
  const cited =
    check.name === "competing_value"
      ? formatAmount(value.value_cents, value.value_text)
      : undefined;
  const amounts = [cited, ...lines.map((line) => line.amount)].filter(
    (amount): amount is string => !!amount,
  );
  const summary = disagreement(value.field, amounts);
  const tone = isFailedDiscrepancy(check) ? "bad" : "warn";
  return summary
    ? { check: check.name, tone, text: summary, detail: text, lines }
    : { check: check.name, tone, text, lines };
}

/** The reason alone: the value's own label already says it was left empty. */
function leftEmptyText(check: Check, value: Value): string {
  return value.note ?? check.detail.replace(/^The extraction left this empty:\s*/, "");
}

/** Why a value is not verified, worst first, each with the line or document that decides it. */
export function attentionItems(
  value: Value,
  documents: Document[],
  values: Value[],
): AttentionItem[] {
  return value.checks
    .filter(needsAttention)
    .toSorted((a, b) => Number(isFailedDiscrepancy(b)) - Number(isFailedDiscrepancy(a)))
    .map((check) => {
      if (check.name === "latest_version" && check.passed === false) {
        return supersededItem(check, value, documents, values);
      }
      const text = check.name === "left_empty" ? leftEmptyText(check, value) : check.detail;
      if (check.name === "left_empty" || check.name === "competing_value") {
        return conflictItem(check, value, text);
      }
      return {
        check: check.name,
        tone: isFailedDiscrepancy(check) ? "bad" : "warn",
        text,
        lines: lineRefs(text),
      };
    });
}
