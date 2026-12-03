import type { RegressionCase, ReplayMode, ReplayResult } from "../api";

export interface ScenarioGroup {
  key: string;
  /** The oldest case; its title and values describe the scenario. */
  first: RegressionCase;
  /** Every case of the scenario, oldest first. Nothing is merged or dropped. */
  cases: RegressionCase[];
  /** Every known replay of every case, newest first. */
  replays: ReplayResult[];
  /** False when a case came without its replay list, so older replays may be missing. */
  historyComplete: boolean;
}

export interface ModeSummary {
  latest?: ReplayResult;
  /** Replays of this mode before the latest one. */
  earlier: number;
  earlierFailed: number;
}

const time = (result: ReplayResult) => Date.parse(result.at) || 0;

const newestFirst = (a: ReplayResult, b: ReplayResult) =>
  time(b) - time(a) || (b.id ?? 0) - (a.id ?? 0);

const oldestFirst = (a: RegressionCase, b: RegressionCase) =>
  Date.parse(a.created_at) - Date.parse(b.created_at) || a.id - b.id;

export function scenarioKey(item: RegressionCase): string {
  return (
    item.scenario_key ??
    [item.account_id, item.document_id, item.option_name, item.field, item.expected_cents].join(":")
  );
}

function replaysOf(item: RegressionCase): ReplayResult[] {
  return item.replays ?? (item.last_result ? [item.last_result] : []);
}

function dedupe(results: ReplayResult[]): ReplayResult[] {
  const seen = new Set<string>();
  return results.filter((result) => {
    const id = result.id ?? `${result.case_id}|${result.mode}|${result.at}`;
    if (seen.has(String(id))) return false;
    seen.add(String(id));
    return true;
  });
}

/** One group per scenario, in the order each scenario first appears. */
export function groupScenarios(cases: RegressionCase[]): ScenarioGroup[] {
  const byKey = new Map<string, RegressionCase[]>();
  for (const item of cases) {
    const key = scenarioKey(item);
    byKey.set(key, [...(byKey.get(key) ?? []), item]);
  }
  const groups: ScenarioGroup[] = [];
  for (const [key, members] of byKey) {
    const [first, ...others] = [...members].sort(oldestFirst);
    if (!first) continue;
    groups.push({
      key,
      first,
      cases: [first, ...others],
      replays: dedupe(members.flatMap(replaysOf)).sort(newestFirst),
      historyComplete: members.every((item) => item.replays !== undefined),
    });
  }
  return groups;
}

export function summarizeMode(replays: ReplayResult[], mode: ReplayMode): ModeSummary {
  const ofMode = replays.filter((result) => result.mode === mode);
  const earlier = ofMode.slice(1);
  return {
    latest: ofMode[0],
    earlier: earlier.length,
    earlierFailed: earlier.filter((result) => !result.passed).length,
  };
}

export interface ModeTally {
  replayed: number;
  failed: number;
}

/** Per scenario, the latest replay of each mode: how many scenarios were replayed that way and how many failed. */
export function scenarioTally(groups: ScenarioGroup[]): Record<ReplayMode, ModeTally> {
  const tally = (mode: ReplayMode): ModeTally => {
    const latest = groups.map((group) => summarizeMode(group.replays, mode).latest);
    const replayed = latest.filter((result) => result !== undefined);
    return {
      replayed: replayed.length,
      failed: replayed.filter((result) => !result.passed).length,
    };
  };
  return { checks: tally("checks"), extract: tally("extract") };
}
