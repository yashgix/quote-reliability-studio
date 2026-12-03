import type { Check, Verification } from "../api";

export type ReaderResult = "agrees" | "disagrees" | "unclear" | "failed";

const isReaderNote = (check: Check) => check.name === "second_reader";

/** A label or option check that the second reader settled says so in its sentence. */
const settledByReader = (check: Check) =>
  !isReaderNote(check) && /second reader/i.test(check.detail);

/** Code checks apart from the second reader's note and the checks it settled. */
export function splitChecks(checks: Check[]): { code: Check[]; reader: Check[] } {
  return {
    code: checks.filter((check) => !isReaderNote(check) && !settledByReader(check)),
    reader: checks.filter(settledByReader),
  };
}

/** The second reader's outcome, from the API's summary or, failing that, from the checks as the server derives it. */
export function readerResult(
  checks: Check[],
  verification?: Verification | null,
): { result: ReaderResult; detail: string } | undefined {
  const note = checks.find(isReaderNote);
  if (!note && !verification) return undefined;
  const detail = verification?.reason ?? note?.detail ?? "";
  if (/could not run/i.test(detail)) return { result: "failed", detail };
  const given = verification?.result;
  if (given === "agrees" || given === "disagrees" || given === "unclear") {
    return { result: given, detail };
  }
  const placed = checks.filter(
    (check) => check.name === "option_matches" && settledByReader(check),
  );
  if (placed.some((check) => check.passed === false)) return { result: "disagrees", detail };
  return { result: note?.passed ? "agrees" : "unclear", detail };
}

/** The model the second reader used, as its note names it. */
export const readerModel = (detail: string) =>
  /Second reader \(([^)]+)\)/.exec(detail)?.[1] ?? "a second model";
