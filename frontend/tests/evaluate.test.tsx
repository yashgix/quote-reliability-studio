import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { EvalRun, RegressionCase } from "../src/api";
import { account, health } from "./fixtures";
import { mockApi, renderApp } from "./helpers";

const extraction = {
  fields: 90,
  right: 90,
  correct: 80,
  abstained_correctly: 10,
  wrong_value: 0,
  missed: 0,
  extraction_failed: 0,
  invented_option: 0,
  wrong_value_passing_checks: 0,
  documents: 10,
  schema_first_try: 10,
  cost_usd: 0.0104,
  median_ms_per_document: 5340,
};

const investigationCounts = {
  cases: 16,
  verdict_correct: 14,
  value_correct: 14,
  wrong_fixes: 2,
  wrong_fixes_passing_checks: 1,
  abstain_expected: 7,
  abstain_correct: 5,
  abstained_wrongly: 0,
  stopped_or_failed: 0,
  mean_tool_calls: 4.7,
  cost_usd: 1.0924,
  median_ms: 9012,
};

const modelRun = (id: number, commit: string, created_at: string): EvalRun => ({
  id,
  kind: "model_comparison",
  name: "model-comparison-dev",
  data_split: "dev",
  commit,
  created_at,
  summary: {
    models: {
      haiku: { extraction, investigation: { ...investigationCounts, value_correct: 10 } },
      sonnet: {
        extraction: { ...extraction, schema_first_try: 5 },
        investigation: investigationCounts,
      },
    },
    selection: {
      selected: { extraction: "haiku", investigation: "sonnet" },
      rule: "Pilot rule, set before the run.",
      extraction: { model: "haiku", rule_met: true, scores: {} },
      investigation: { model: "sonnet", rule_met: false, scores: {} },
    },
  },
  rows: [
    { task: "extraction", model: "haiku", packet: "dev-01", field: "premium", correct: true },
    {
      task: "investigation",
      model: "sonnet",
      packet: "dev-02",
      case: "dev-02-c1",
      expected_verdict: "no_error",
      verdict: "confirmed_error",
      status: "done",
      value_correct: false,
      wrong_fix: true,
      wrong_fix_verified: true,
    },
  ],
  notes: "Development packets only.",
});

const ratio = (count: number, of: number) => ({ count, of });
const rates = {
  claims: 8,
  wrong: 4,
  right: 4,
  could_not_check: 0,
  b2_status: { verified: 4, needs_review: 2, discrepancy: 2 },
  B0: {
    wrong_accepted: ratio(4, 4),
    wrong_among_accepted: ratio(4, 8),
    right_rejected: ratio(0, 4),
  },
  B1: {
    wrong_accepted: ratio(3, 4),
    wrong_among_accepted: ratio(3, 7),
    right_rejected: ratio(0, 4),
  },
  B2: {
    wrong_accepted: ratio(1, 4),
    wrong_among_accepted: ratio(1, 4),
    right_rejected: ratio(1, 4),
  },
};

const baselineRun: EvalRun = {
  id: 3,
  kind: "baseline",
  name: "baselines-dev",
  data_split: "dev",
  commit: "95b3a32",
  created_at: "2026-12-03T07:04:19Z",
  summary: { model: "haiku", unit: "one field value", extraction, natural: rates },
  rows: [
    {
      set: "natural",
      packet: "dev-03",
      field: "total",
      claimed: "$5,612.25",
      is_correct: false,
      B2: true,
      kind: "conflict",
    },
    {
      set: "natural",
      packet: "dev-04",
      field: "premium",
      claimed: "$4,200.00",
      is_correct: true,
      B2: false,
      kind: "right value",
    },
  ],
  notes: "",
};

const regressionCase: RegressionCase = {
  id: 3,
  account_id: 1,
  document_id: 10,
  option_name: "Option A",
  field: "total",
  expected_cents: 1_310_000,
  title: "Total for Option A",
  created_at: "2026-12-03T09:30:00Z",
};

const routes = {
  "GET /api/health": health,
  "GET /api/accounts": [account],
  "GET /api/evals": [
    baselineRun,
    modelRun(2, "95b3a32-dirty", "2026-12-03T07:02:14Z"),
    modelRun(1, "1111111aaa", "2026-12-03T06:52:49Z"),
  ],
  "GET /api/regressions": [regressionCase],
  "POST /api/regressions/replay": [
    {
      case_id: 3,
      mode: "extract",
      passed: true,
      detail: "Matches.",
      cost_usd: 0.02,
      at: "2026-12-03T10:00:00Z",
    },
  ],
};

describe("Evaluate", () => {
  it("compares models metric by metric with the selection outcome", async () => {
    mockApi(routes);
    renderApp("/evaluate?tab=models");
    const [table] = await screen.findAllByRole("table");
    if (!table) throw new Error("no metrics table");
    expect(within(table).getByRole("row", { name: /Right answers/ })).toHaveTextContent(
      "10 of 16 (62.5%)14 of 16 (87.5%)",
    );
    expect(within(table).getByRole("row", { name: /Schema valid/ })).toHaveTextContent(
      "10 of 10 (100%)5 of 10 (50%)",
    );
    expect(screen.getByText("Rule met")).toBeVisible();
    expect(
      screen.getByText(
        "Observed: wrong fixes that passed every check, 1 of 16 (6.3%) for every model.",
      ),
    ).toBeVisible();
    expect(screen.getAllByText(/Development · .* · commit 95b3a32-dirty/).length).toBeGreaterThan(
      1,
    );
    const safety = screen.getAllByText("Wrong fixes that passed every check")[0]
      ?.nextElementSibling;
    expect(safety).toHaveTextContent("1 of 16 (6.3%)");
    expect(screen.getByText("Rule not met: most accurate model used")).toBeVisible();
    expect(screen.getByText("Development")).toBeVisible();
    expect(screen.getByText("95b3a32-dirty").closest("details")).toHaveTextContent(
      /^Method and technical details/,
    );
  });

  it("lists failures in a disclosure and switches to an earlier run", async () => {
    const user = userEvent.setup();
    mockApi(routes);
    renderApp("/evaluate?tab=models");

    await user.click(await screen.findByText("Rows that went wrong (1)"));
    expect(screen.getByText("Yes, passed every check")).toBeVisible();
    await user.click(screen.getByRole("button", { name: /commit 1111111/ }));
    expect(screen.getByText("1111111")).toBeInTheDocument();
    expect(screen.getByText("Other runs")).toBeVisible();
  });

  it("shows baseline rates as x of n per set", async () => {
    mockApi(routes);
    renderApp("/evaluate?tab=baselines");
    expect(await screen.findAllByRole("heading", { name: "Natural errors" })).toHaveLength(2);
    expect(screen.getByText("B2 accepted 1 of 4 (25%) wrong values")).toBeVisible();
    const rates = screen
      .getAllByRole("table")
      .find((table) => table.textContent?.includes("Wrong among accepted"));
    if (!rates) throw new Error("no rates table");
    expect(within(rates).getByRole("row", { name: /^B2/ })).toHaveTextContent(
      "1 of 4 (25%)1 of 4 (25%)1 of 4 (25%)",
    );
    const matrix = screen.getByText("B2, every check").closest("figure");
    expect(
      within(matrix as HTMLElement).getByRole("row", { name: /^Wrong values/ }),
    ).toHaveTextContent("1 of 43 of 4");
    expect(
      screen.getByText(/With the full checks \(B2\), 4 passed every check, 2 went to review/),
    ).toBeVisible();
    expect(screen.getByText("Rows that went wrong (2)")).toBeVisible();
  });

  it("explains an empty section and how to fill it", async () => {
    mockApi(routes);
    renderApp("/evaluate?tab=investigations");
    expect(await screen.findByText(/Investigation results will appear here/)).toBeVisible();
  });

  it("shows investigation reliability counts as x of n", async () => {
    const investigationRun: EvalRun = {
      ...baselineRun,
      id: 4,
      kind: "investigation",
      name: "investigations-dev-sonnet",
      summary: {
        model: "sonnet",
        extraction_model: "haiku",
        unit: "one case",
        ...investigationCounts,
      },
      rows: [],
    };
    mockApi({
      ...routes,
      "GET /api/evals": [investigationRun, modelRun(2, "95b3a32-dirty", "2026-12-03T07:02:14Z")],
    });
    renderApp("/evaluate?tab=investigations");
    expect(await screen.findAllByText("14 of 16 (87.5%)")).toHaveLength(2);
    expect(screen.getByText("14 of 16 right · 2 wrong, including 2 wrong fixes")).toBeVisible();
    expect(screen.getAllByText("5 of 7 (71.4%)")).toHaveLength(2);
    expect(screen.getByText("No failures in this run.")).toBeVisible();
    expect(screen.getByText(/Separate run from the model comparison/)).toHaveTextContent(
      "There, Sonnet had 1 of 16 (6.3%) wrong fixes that passed every check.",
    );
  });

  it("shows the re-extract cost before running it", async () => {
    const user = userEvent.setup();
    const fetchMock = mockApi(routes);
    renderApp("/evaluate?tab=regressions");

    await user.click(await screen.findByRole("button", { name: "Read again with the model" }));
    const run = await screen.findByRole("button", { name: "Read them again, about $0.02" });
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
    await user.click(run);
    expect(await screen.findByText(/passed\. Cost/)).toHaveTextContent(
      "Reading again with the model: 1 of 1 passed",
    );
  });

  it("moves between result tabs with the arrow keys", async () => {
    const user = userEvent.setup();
    mockApi({
      "GET /api/health": health,
      "GET /api/accounts": [],
      "GET /api/evals": [],
      "GET /api/regressions": [],
    });
    renderApp("/evaluate");
    const overview = await screen.findByRole("tab", { name: "Overview" });
    overview.focus();
    await user.keyboard("{ArrowRight}");
    const models = screen.getByRole("tab", { name: "Model comparison" });
    expect(models).toHaveFocus();
    expect(models).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(screen.getByRole("tab", { name: "Regression cases" })).toHaveFocus();
  });
});
