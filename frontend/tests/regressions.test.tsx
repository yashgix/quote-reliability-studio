import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { RegressionCase, ReplayResult } from "../src/api";
import { groupScenarios, summarizeMode } from "../src/lib/regressions";
import { mockApi, renderApp } from "./helpers";

const base: RegressionCase = {
  id: 3,
  account_id: 1,
  document_id: 10,
  option_name: "Option A",
  field: "total",
  expected_cents: 1_310_000,
  title: "Total for Option A",
  original: { value_cents: 1_301_000 },
  investigation_id: 7,
  created_at: "2026-12-03T09:30:00Z",
};

const replay = (
  id: number,
  case_id: number,
  mode: "checks" | "extract",
  passed: boolean,
  at: string,
) =>
  ({
    id,
    case_id,
    mode,
    passed,
    detail: `detail ${id}`,
    cost_usd: mode === "extract" ? 0.02 : 0,
    at,
  }) satisfies ReplayResult;

const failedExtract = replay(1, 3, "extract", false, "2026-12-03T10:00:00Z");
const passedChecks = replay(2, 4, "checks", true, "2026-12-03T11:00:00Z");

const duplicates: RegressionCase[] = [
  {
    ...base,
    replays: [failedExtract],
    last_result: failedExtract,
    scenario_key: "k",
    scenario_case_ids: [3, 4],
  },
  {
    ...base,
    id: 4,
    investigation_id: 9,
    created_at: "2026-12-03T10:30:00Z",
    replays: [passedChecks],
    last_result: passedChecks,
    scenario_key: "k",
    scenario_case_ids: [3, 4],
  },
];

function closest(element: HTMLElement, selector: string): HTMLElement {
  const found = element.closest<HTMLElement>(selector);
  if (!found) throw new Error(`no ${selector} around the element`);
  return found;
}

const replayLine = (name: string) => closest(screen.getByRole("heading", { name }), "div");

const open = (cases: RegressionCase[]) => {
  mockApi({ "GET /api/accounts": [], "GET /api/regressions": cases });
  renderApp("/evaluate?tab=regressions");
};

describe("regression grouping helpers", () => {
  it("groups by scenario key and sorts replays newest first", () => {
    const [group, ...rest] = groupScenarios(duplicates);
    if (!group) throw new Error("no group");
    expect(rest).toHaveLength(0);
    expect(group.cases.map((item) => item.id)).toEqual([3, 4]);
    expect(group.replays.map((item) => item.id)).toEqual([2, 1]);
    expect(group.historyComplete).toBe(true);
  });

  it("falls back to account, document, option, field and value without a key", () => {
    const groups = groupScenarios([
      { ...base },
      { ...base, id: 4 },
      { ...base, id: 5, expected_cents: 5 },
    ]);
    expect(groups.map((group) => group.cases.length)).toEqual([2, 1]);
    expect(groups[0]?.historyComplete).toBe(false);
  });

  it("counts earlier failures per mode", () => {
    const replays = [
      replay(5, 3, "extract", true, "2026-12-03T12:00:00Z"),
      replay(4, 3, "extract", false, "2026-12-03T11:00:00Z"),
      replay(3, 3, "extract", true, "2026-12-03T10:00:00Z"),
      replay(2, 3, "checks", true, "2026-12-03T09:00:00Z"),
    ];
    expect(summarizeMode(replays, "extract")).toMatchObject({ earlier: 2, earlierFailed: 1 });
    expect(summarizeMode(replays, "checks")).toMatchObject({ earlier: 0, earlierFailed: 0 });
    expect(summarizeMode([], "checks").latest).toBeUndefined();
  });
});

describe("Regression cases", () => {
  it("shows two copies of one correction as one scenario with both cases and anchors", async () => {
    open(duplicates);
    expect(await screen.findByText("Total for Option A")).toBeVisible();
    expect(screen.getAllByText("Total for Option A")).toHaveLength(1);
    expect(screen.getByText(/2 cases/, { selector: "strong" })).toBeVisible();
    for (const id of [3, 4]) expect(document.getElementById(`case-${id}`)).not.toBeNull();
    expect(screen.getByRole("link", { name: "From investigation #7" })).toBeVisible();
    expect(screen.getByRole("link", { name: "From investigation #9" })).toBeVisible();
  });

  it("keeps a failed extraction visible next to a later passing checks replay", async () => {
    open(duplicates);
    await screen.findByText("Total for Option A");
    const checks = replayLine("Running the checks again");
    const extract = replayLine("Reading the document again");
    expect(within(checks).getByText("Passed")).toBeVisible();
    expect(within(extract).getByText("Failed")).toBeVisible();
    expect(within(extract).getByText("detail 1")).toBeVisible();
  });

  it("notes earlier failed extraction replays after a later pass", async () => {
    const later = replay(6, 3, "extract", true, "2026-12-03T12:00:00Z");
    open([{ ...base, replays: [later, failedExtract], last_result: later }]);
    await screen.findByText("Total for Option A");
    const extract = replayLine("Reading the document again");
    expect(within(extract).getByText("Passed")).toBeVisible();
    expect(extract).toHaveTextContent("Failed 1 of 1 earlier new readings");
  });

  it("lists every replay of every case in the history", async () => {
    open(duplicates);
    await screen.findByText("Total for Option A");
    const summary = screen.getByText(/Every time it was tested again/);
    expect(summary).toHaveTextContent("Every time it was tested again (2)");
    const items = within(closest(summary, "details")).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent("Running the checks again");
    expect(items[1]).toHaveTextContent("Reading the document again");
    expect(items[1]).toHaveTextContent("Failed");
  });

  it("works without the new fields, says older replays were not returned and shows no count", async () => {
    const last = replay(8, 3, "extract", false, "2026-12-03T10:00:00Z");
    open([
      { ...base, last_result: last },
      { ...base, id: 4, created_at: "2026-12-03T10:30:00Z" },
    ]);
    await screen.findByText("Total for Option A");
    expect(screen.getByText(/2 cases/, { selector: "strong" })).toBeVisible();
    expect(screen.getByText(/Older test runs were not returned/)).toBeInTheDocument();
    // Only the latest result is known, so the count would be a guess.
    const summary = screen.getByText(/Every time it was tested again/);
    expect(summary.textContent).toBe("Every time it was tested again");
  });
});
