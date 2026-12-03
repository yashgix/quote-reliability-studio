import type { Value } from "../api";

export interface LineRef {
  lineId: string;
  page: number;
  amount?: string;
}

export interface ValueIssue {
  /** Short state for a table cell. */
  cellLabel: string;
  title: string;
  reason: string;
  lines: LineRef[];
}

const LINE_ID = /\bp(\d+)L\d+\b/g;
const MONEY = /\$\d[\d,]*(?:\.\d+)?/g;

/**
 * The checks name competing lines only inside a sentence ("Line p2L9 ... prints $5,662.25"), so each line id is
 * paired with the closest amount in the same text.
 */
export function lineRefs(text: string): LineRef[] {
  const amounts = [...text.matchAll(MONEY)].map((match) => ({ at: match.index, text: match[0] }));
  const refs = new Map<string, LineRef>();
  for (const match of text.matchAll(LINE_ID)) {
    const distance = (amount: { at: number }) => Math.abs(amount.at - match.index);
    const closest = amounts.toSorted((a, b) => distance(a) - distance(b))[0];
    refs.set(match[0], { lineId: match[0], page: Number(match[1]), amount: closest?.text });
  }
  return [...refs.values()];
}

/** A failed competing_value or left_empty check: the unresolved states that need their competing lines shown. */
export function valueIssue(value: Value): ValueIssue | undefined {
  const failed = (name: string) =>
    value.checks.find((check) => check.name === name && check.passed === false);
  const conflict = failed("competing_value");
  if (conflict) {
    return {
      cellLabel: "Conflicting",
      title: "Conflicting amounts",
      reason: conflict.detail,
      lines: lineRefs(conflict.detail),
    };
  }
  const empty = failed("left_empty");
  if (!empty) return undefined;
  const why = value.note ?? empty.detail.replace(/^The extraction left this empty:\s*/, "");
  const lines = lineRefs(why);
  const conflicting = new Set(lines.map((line) => line.amount)).size > 1;
  return {
    cellLabel: conflicting ? "Conflicting" : "Left empty",
    title: conflicting ? "Conflicting amounts" : "Left empty",
    reason: why,
    lines,
  };
}
