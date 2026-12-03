import type { Account, Value } from "../api";
import { accountTitle } from "./accounts";
import { valuesRun } from "./extraction";
import { FIELD_LABELS, standingValues } from "./labels";

export type QueueSeries = "passed" | "waiting" | "decided";

export const SERIES_LABELS: Record<QueueSeries, string> = {
  passed: "Passed every check",
  waiting: "Waiting for review",
  decided: "Decided by a person",
};

export interface QueueEvent {
  at: string;
  accountId: number;
  account: string;
  /** What happened, in whole sentences. */
  text: string;
}

/** The queue right after one event: every standing value is in exactly one series. */
export interface QueuePoint extends Record<QueueSeries, number> {
  event: QueueEvent;
}

interface Change {
  at: string;
  accountId: number;
  text: string;
  delta: Record<QueueSeries, number>;
}

const NONE: Record<QueueSeries, number> = { passed: 0, waiting: 0, decided: 0 };

/** Where a value sat before any decision: verified values passed, every other status waits for a person. */
const checkedSeries = (value: Value): QueueSeries =>
  value.status === "verified" ? "passed" : "waiting";

const ACTION_WORDS = {
  approved: "approved",
  corrected: "corrected",
  rejected: "rejected",
} as const;

function extraction(account: Account, title: string, values: Value[]): Change | undefined {
  const at = valuesRun(account)?.finished_at;
  if (!at || values.length === 0) return undefined;
  const delta = { ...NONE };
  for (const value of values) delta[checkedSeries(value)] += 1;
  const result = delta.waiting
    ? `${delta.passed} of ${values.length} values passed every check and ${delta.waiting} wait for review.`
    : `All ${values.length} values passed every check.`;
  return {
    at,
    accountId: account.id,
    text: `The model read the quotes of ${title}. ${result}`,
    delta,
  };
}

function decisions(account: Account, title: string, values: Value[]): Change[] {
  return values.flatMap((value) => {
    const decision = value.decision;
    if (!decision) return [];
    const delta = { ...NONE, decided: 1 };
    delta[checkedSeries(value)] -= 1;
    const what = `the ${FIELD_LABELS[value.field].toLowerCase()} of ${value.option_name}`;
    const text = `A reviewer ${ACTION_WORDS[decision.action]} ${what} for ${title}.`;
    return [{ at: decision.created_at, accountId: account.id, text, delta }];
  });
}

/**
 * The review queue after each event, oldest first: each account's current extraction adds its standing values
 * (current run, current documents) and each decision moves one of them to "decided". Replaced runs are not in the
 * API, so they are not here.
 */
export function queueHistory(accounts: Account[], valuesOf: Map<number, Value[]>): QueuePoint[] {
  const titles = new Map(accounts.map((account) => [account.id, accountTitle(account)]));
  const changes = accounts.flatMap((account) => {
    const title = accountTitle(account);
    const values = standingValues(valuesOf.get(account.id) ?? [], account.documents);
    const added = extraction(account, title, values);
    return added ? [added, ...decisions(account, title, values)] : [];
  });
  const totals = { ...NONE };
  return changes
    .toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .map(({ at, accountId, text, delta }) => {
      for (const series of Object.keys(totals) as QueueSeries[]) totals[series] += delta[series];
      const account = titles.get(accountId) ?? `Account ${accountId}`;
      return { ...totals, event: { at, accountId, account, text } };
    });
}
