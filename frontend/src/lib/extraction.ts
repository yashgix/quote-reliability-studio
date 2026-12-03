import { ApiError, type Account, type ExtractionRun, type Value } from "../api";
import { openCount } from "./accounts";

/**
 * Why the latest extraction cannot be trusted as complete, or undefined when it can. A run can finish as "done"
 * while some documents failed (its error then names each "file.pdf: reason"), or finish without reading any value.
 * Failed runs are reported separately by the extraction bar.
 */
export function incompleteExtraction(account: Account, valueCount?: number): string | undefined {
  const run = account.latest_run;
  if (run?.status !== "done") return undefined;
  if (run.error) {
    const failed = account.documents.filter((document) =>
      run.error?.includes(`${document.filename}:`),
    ).length;
    const attempted = account.documents.filter((document) => document.text_ok).length;
    const count =
      failed > 0 && attempted >= failed
        ? `${failed} of ${attempted} ${attempted === 1 ? "document" : "documents"} could not be extracted`
        : "Some documents could not be extracted";
    return `${count}: ${run.error}`;
  }
  if (valueCount === 0) {
    return "The extraction finished but read no values. Run it again, or check the documents.";
  }
  return undefined;
}

export type Stage = "attention" | "failed" | "incomplete" | "running" | "not_extracted" | "clear";

/** Where an account stands in the review queue; "clear" needs a complete run that read values. */
export function accountStage(account: Account, valueCount?: number): Stage {
  const run = account.latest_run;
  if (!run) return "not_extracted";
  if (run.status === "running") return "running";
  if (run.status === "failed") return "failed";
  if (incompleteExtraction(account, valueCount)) return "incomplete";
  return openCount(account) > 0 ? "attention" : "clear";
}

const STAGE_ORDER: Stage[] = [
  "attention",
  "failed",
  "incomplete",
  "running",
  "not_extracted",
  "clear",
];

/** Accounts with work waiting first, the most flagged values leading. */
export function byUrgency<T extends { stage: Stage; account: Account }>(a: T, b: T): number {
  const stage = STAGE_ORDER.indexOf(a.stage) - STAGE_ORDER.indexOf(b.stage);
  return stage || openCount(b.account) - openCount(a.account);
}

/** The finished run the shown values come from; falls back to latest_run when the API predates latest_done_run. */
export function valuesRun(account: Account): ExtractionRun | undefined {
  if (account.latest_done_run !== undefined) return account.latest_done_run ?? undefined;
  return account.latest_run?.status === "done" ? account.latest_run : undefined;
}

/** One line for a decision that cannot be made because a later extraction replaced the value's run. */
export function replacedReason(runId: number, latestDoneId: number | undefined | false): string {
  const later =
    latestDoneId && latestDoneId !== runId ? ` replaced by run ${latestDoneId}` : " replaced";
  return `From extraction run ${runId},${later}. Decide on the current value.`;
}

export interface Staleness {
  /** True while an extraction is still running; false once one has replaced the value. */
  replacing: boolean;
  reason: string;
}

/**
 * Why no decision can be made on this value now, or undefined when it can: an extraction is replacing it, or one
 * already did. Compared with the account's current run, so a value the page loaded earlier cannot slip through.
 */
export function staleness(value: Value, account: Account | undefined): Staleness | undefined {
  if (account?.latest_run?.status === "running") {
    return {
      replacing: true,
      reason: "An extraction is running and will replace this value. Decide when it has finished.",
    };
  }
  const current = account ? valuesRun(account)?.id : undefined;
  if (value.current === false || (current !== undefined && current !== value.run_id)) {
    return { replacing: false, reason: replacedReason(value.run_id, current) };
  }
  return undefined;
}

/** The value now standing where a replaced one stood: same document, option and field, from the current run. */
export function currentCounterpart(value: Value, values: Value[] | undefined): Value | undefined {
  return values?.find(
    (other) =>
      other.id !== value.id &&
      other.current !== false &&
      other.document_id === value.document_id &&
      other.option_name === value.option_name &&
      other.field === value.field,
  );
}

/** The server refused a decision because the value it named is no longer current. */
export const isStaleConflict = (error: unknown) =>
  error instanceof ApiError && error.status === 409;
