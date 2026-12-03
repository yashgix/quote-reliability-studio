import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Account, EvalRun, Value } from "../src/api";
import { account, health, values } from "./fixtures";
import { mockApi, renderApp } from "./helpers";

const [current] = account.documents;
const [premium, total] = values;
if (!current || !premium || !total) throw new Error("fixture missing");
const run = account.latest_run;
if (!run) throw new Error("fixture missing");

const partial: Account = {
  ...account,
  open_flags: 0,
  documents: [current, { ...current, id: 12, filename: "second.pdf" }],
  latest_run: { ...run, error: "second.pdf: Broker budget exhausted" },
};

const reviewRoutes = (target: Account, accountValues: Value[]) => ({
  "GET /api/health": health,
  "GET /api/accounts": [target],
  "GET /api/accounts/1": target,
  "GET /api/accounts/1/values": accountValues,
});

describe("incomplete extraction", () => {
  it("warns in the account view when some documents failed", async () => {
    mockApi(reviewRoutes(partial, values));
    renderApp("/review/1");
    expect(
      await screen.findByText(
        "1 of 2 documents could not be extracted: second.pdf: Broker budget exhausted",
      ),
    ).toBeVisible();
    expect(screen.getByText("Extraction incomplete")).toBeVisible();
  });

  it("never says nothing is unresolved for a run with an error or no values", async () => {
    const empty = { ...account, id: 2, name: "Empty run", open_flags: 0 };
    const clean = { ...account, id: 3, name: "Clean run", open_flags: 0 };
    mockApi({
      "GET /api/health": health,
      "GET /api/accounts": [partial, empty, clean],
      "GET /api/accounts/1/values": values,
      "GET /api/accounts/2/values": [],
      "GET /api/accounts/3/values": values,
    });
    renderApp("/review");
    const rows = await screen.findAllByRole("row");
    const state = (name: string) => rows.find((row) => row.textContent?.includes(name));
    expect(
      await within(state("Empty run") as HTMLElement).findByText("Extraction incomplete"),
    ).toBeVisible();
    expect(
      within(state("Harbor Bakery") as HTMLElement).getByText("Extraction incomplete"),
    ).toBeVisible();
    expect(
      await within(state("Clean run") as HTMLElement).findByText("Nothing unresolved"),
    ).toBeVisible();
  });
});

describe("decided values", () => {
  it("shows the correction's own evidence first and labels the original", async () => {
    const corrected: Value = {
      ...total,
      decision: {
        id: 9,
        value_id: total.id,
        action: "corrected",
        value_text: "$13,100.00",
        value_cents: 1_310_000,
        created_at: "2026-12-03T10:00:00Z",
        evidence: { document_id: 10, page: 2, line_id: "p2-L3", quote: "Total $13,100.00" },
      },
    };
    mockApi(reviewRoutes(account, [premium, corrected]));
    renderApp("/review/1?value=101");
    const panel = await screen.findByRole("complementary", { name: "Evidence" });
    const headings = within(panel)
      .getAllByRole("heading", { level: 3 })
      .map((heading) => heading.textContent);
    expect(headings.indexOf("Approved correction")).toBeLessThan(
      headings.indexOf("Original extraction"),
    );
    expect(within(panel).getByText("Total $13,100.00")).toBeVisible();
  });
});

describe("older eval results", () => {
  const legacy: EvalRun = {
    id: 1,
    kind: "model_comparison",
    name: "model-comparison-dev",
    data_split: "dev",
    commit: "064ad27",
    created_at: "2026-12-03T06:52:49Z",
    summary: {
      models: { haiku: { extraction: {}, investigation: {} } },
      selection: { selected: { extraction: "haiku" }, rule: "Pilot rule", extraction_scores: {} },
    },
    rows: [],
    notes: "",
  };

  it("shows a result in an older format generically instead of crashing", async () => {
    mockApi({
      "GET /api/health": health,
      "GET /api/accounts": [],
      "GET /api/evals": [legacy],
      "GET /api/regressions": [],
    });
    renderApp("/evaluate?tab=models");
    expect(await screen.findByText("Older result format, shown as stored.")).toBeVisible();
  });

  it("counts fields whose option was not found", async () => {
    const baseline: EvalRun = {
      ...legacy,
      id: 2,
      kind: "baseline",
      name: "baselines-fresh",
      data_split: "fresh",
      summary: {
        model: "haiku",
        unit: "one field value",
        extraction: {
          fields: 102,
          correct: 81,
          abstained_correctly: 0,
          wrong_value: 0,
          missed: 9,
          extraction_failed: 0,
          option_missing: 12,
          invented_option: 0,
          cost_usd: 0.01,
        },
      },
    };
    mockApi({
      "GET /api/health": health,
      "GET /api/accounts": [],
      "GET /api/evals": [baseline],
      "GET /api/regressions": [],
    });
    renderApp("/evaluate?tab=baselines");
    const label = await screen.findByText("In options not found");
    expect(label.nextElementSibling).toHaveTextContent("12 of 102 (11.8%)");
  });
});
