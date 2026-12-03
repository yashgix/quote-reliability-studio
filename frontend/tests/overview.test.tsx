import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { EvalRun } from "../src/api";
import { overviewParagraph } from "../src/lib/overview";
import { account, health } from "./fixtures";
import { mockApi, renderApp } from "./helpers";

const ratio = (count: number, of: number) => ({ count, of });
const rates = (wrong: [number, number], right: [number, number]) => ({
  claims: wrong[1] + right[1],
  wrong: wrong[1],
  right: right[1],
  could_not_check: 0,
  b2_status: { verified: 0, needs_review: 0, discrepancy: 0 },
  B0: {
    wrong_accepted: ratio(wrong[1], wrong[1]),
    wrong_among_accepted: ratio(1, 1),
    right_rejected: ratio(0, right[1]),
  },
  B1: {
    wrong_accepted: ratio(wrong[1], wrong[1]),
    wrong_among_accepted: ratio(1, 1),
    right_rejected: ratio(0, right[1]),
  },
  B2: {
    wrong_accepted: ratio(...wrong),
    wrong_among_accepted: ratio(1, 1),
    right_rejected: ratio(...right),
  },
});

const packetRows = Array.from({ length: 16 }, (_, index) => ({
  set: "natural",
  packet: `ho-${index}`,
}));

const heldoutBaseline: EvalRun = {
  id: 11,
  kind: "baseline",
  name: "baselines-heldout",
  data_split: "heldout",
  commit: "8145d38",
  created_at: "2026-12-03T07:43:08Z",
  summary: {
    model: "haiku",
    unit: "one field value",
    extraction: {
      fields: 216,
      correct: 193,
      abstained_correctly: 15,
      wrong_value: 8,
      missed: 0,
      extraction_failed: 0,
      invented_option: 0,
      cost_usd: 0.027,
    },
    natural: rates([0, 32], [86, 169]),
    injected: rates([0, 239], [86, 169]),
    challenge: rates([1, 21], [9, 14]),
    inputs: { packets: "1b3e0bc71d321417" },
  },
  rows: packetRows,
  notes: "",
};

const heldoutInvestigation: EvalRun = {
  id: 13,
  kind: "investigation",
  name: "investigations-heldout-opus",
  data_split: "heldout",
  commit: "cf79df3",
  created_at: "2026-12-03T07:51:23Z",
  summary: {
    model: "sonnet",
    extraction_model: "haiku",
    unit: "one investigation case",
    cases: 35,
    verdict_correct: 33,
    value_correct: 31,
    wrong_fixes: 1,
    wrong_fixes_passing_checks: 0,
    abstain_expected: 6,
    abstain_correct: 6,
    abstained_wrongly: 1,
    stopped_or_failed: 0,
    mean_tool_calls: 4.8,
    cost_usd: 2.6371,
    median_ms: 9481,
  },
  rows: [
    {
      case: "ho-03-c2",
      expected_verdict: "confirmed_error",
      verdict: "confirmed_error",
      status: "done",
      value_correct: false,
      verdict_correct: true,
      wrong_fix: true,
      wrong_fix_verified: false,
    },
  ],
  notes: "",
};

const devBaseline: EvalRun = {
  ...heldoutBaseline,
  id: 17,
  name: "baselines-dev",
  data_split: "dev",
  commit: "db44f79",
  created_at: "2026-12-03T08:07:10Z",
};

const routes = (evals: EvalRun[]) => ({
  "GET /api/health": health,
  "GET /api/accounts": [account],
  "GET /api/evals": evals,
  "GET /api/regressions": [],
});

describe("Evaluate overview", () => {
  it("keeps the held-out results under development, least flattering numbers included", async () => {
    const user = userEvent.setup();
    mockApi(routes([devBaseline, heldoutInvestigation, heldoutBaseline]));
    renderApp("/evaluate");

    expect(screen.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true");
    await user.click(
      await screen.findByText("The first stored run on the held-out and fresh sets"),
    );
    const headline = await screen.findByRole("region", { name: "Headline results" });
    expect(
      within(headline)
        .getAllByRole("columnheader")
        .map((cell) => cell.textContent),
    ).toEqual(["Metric", expect.stringMatching(/^Held-out \(kept aside\)16 quote sets/)]);
    const [review] = within(headline).getAllByRole("row", { name: /^Right values sent to review/ });
    expect(review).toHaveTextContent(/86 of 169\s*50\.9%/);
    expect(
      within(headline).getByRole("row", { name: /^Wrong values let through, tricky test values/ }),
    ).toHaveTextContent(/1 of 21\s*4\.8%/);
    expect(within(headline).getByRole("row", { name: /^Right answers/ })).toHaveTextContent(
      /31 of 35\s*88\.6%/,
    );
    const matrix = screen.getByRole("region", { name: "What the checks did" });
    expect(within(matrix).getByRole("row", { name: /^Right values/ })).toHaveTextContent(
      "83 of 16986 of 169",
    );
    const outcomes = screen.getByRole("region", { name: "How investigations ended" });
    expect(
      within(outcomes).getByText("Wrong fix, caught by the checks").previousElementSibling,
    ).toHaveTextContent("1 of 1");

    expect(
      screen.getByText(
        "This is the frozen held-out set, with 16 sets of quotes written separately from the code. Of the wrong values the model read from the documents, the checks let 0 of 32 through. Of the tricky test values written separately from the checks, they let 1 of 21 wrong ones through. They sent 86 of 169 right values to a person for review (50.9%). They sent 9 of 14 right tricky test values to review. The investigation agent got 31 of 35 cases right and 4 wrong. 0 of its wrong fixes passed every check.",
      ),
    ).toBeVisible();
    expect(
      screen.getByText(
        /^Held-out \(kept aside\) · 3 Dec 2026, \d\d:\d\d · commit 8145d38 · quote set 1b3e0bc7$/,
      ),
    ).toBeVisible();
    expect(
      screen.getByText(
        "These results come from made-up sample PDFs with a text layer. They show what happened on these runs. They are not guarantees.",
      ),
    ).toBeVisible();
    expect(screen.queryByText("Fresh confirmation")).not.toBeInTheDocument();
  });

  it("adds the fresh confirmation set when one exists and links to development tabs", async () => {
    const user = userEvent.setup();
    const fresh = {
      ...heldoutBaseline,
      id: 20,
      name: "baselines-fresh",
      data_split: "fresh" as const,
    };
    mockApi(routes([fresh, heldoutBaseline]));
    renderApp("/evaluate");

    await user.click(
      await screen.findByText("The first stored run on the held-out and fresh sets"),
    );
    expect(await screen.findByRole("columnheader", { name: /^Fresh confirmation/ })).toBeVisible();
    expect(screen.getByText(/^Fresh confirmation · 3 Dec 2026/)).toBeVisible();
    const links = screen.getByRole("navigation", { name: "All results" });
    await user.click(within(links).getByRole("button", { name: "Simple rules compared" }));
    expect(screen.getByRole("tab", { name: "Simple rules compared" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("sets old and new code side by side on a later set and keeps rechecks apart", async () => {
    const later = (id: number, name: string, commit: string) => ({
      ...heldoutBaseline,
      id,
      name,
      commit,
      data_split: "confirm" as const,
    });
    const recheck = {
      ...heldoutInvestigation,
      id: 40,
      name: "investigations-heldout-recheck-claude-opus-5-5",
      data_split: "heldout (seen, recheck of chosen cases)" as EvalRun["data_split"],
    };
    mockApi(
      routes([
        recheck,
        later(31, "baselines-confirm", "3d37137"),
        later(30, "baselines-confirm-old", "6d98c85"),
        heldoutBaseline,
      ]),
    );
    const user = userEvent.setup();
    renderApp("/evaluate");

    const confirmation = await screen.findByRole("region", { name: "Earlier confirmation" });
    expect(
      within(confirmation).getByText(/^Earlier results for the code frozen before this test/),
    ).toBeVisible();
    expect(within(confirmation).getByText(/^Frozen code: 3d37137\./)).not.toBeVisible();
    const targets = within(confirmation).getAllByRole("listitem");
    // Bad results first: the missed target leads, the met ones follow in the spec's order.
    expect(targets[0]).toHaveTextContent(
      /^Not met.*At most 15%.*86 of 169.*50\.9% of right values went to review\. The target is at most 15%\./,
    );
    const met = targets.filter((target) => target.textContent?.startsWith("Met"));
    expect(targets.indexOf(met[0] as HTMLElement)).toBeGreaterThan(1);
    expect(met[0]).toHaveTextContent(
      /^Met.*fewer wrong values through than the old code.*The new code let 0 through\. The old code let 0 through\./,
    );
    expect(met[1]).toHaveTextContent(/^Met.*The aim: no wrong value gets through at all/);
    await user.click(within(confirmation).getByText(/^Every number on this set/));
    const [headline] = within(confirmation).getAllByRole("region", { name: "Headline results" });
    expect(
      within(headline as HTMLElement)
        .getAllByRole("columnheader")
        .map((cell) => cell.textContent),
    ).toEqual(["Metric", expect.stringMatching(/^Old code/), expect.stringMatching(/^New code/)]);
    expect(within(headline as HTMLElement).getByText(/commit 6d98c85/)).toBeVisible();
    const development = screen.getByRole("region", { name: "Development results" });
    await user.click(within(development).getByText(/^The first stored run/));
    const earlier = within(development).getByRole("region", { name: "Results" });
    expect(within(earlier).queryByText(/recheck/)).toBeNull();
    const rechecks = screen.getByRole("region", { name: "Development rechecks" });
    expect(
      within(rechecks).getByText("Held-out (kept aside), chosen cases run again"),
    ).toBeVisible();
    expect(within(rechecks).queryByText(recheck.name)).toBeNull();
    expect(screen.queryByText(/undefined/)).toBeNull();
  });

  it("lists held-out runs before newer development runs", async () => {
    mockApi(routes([devBaseline, heldoutBaseline]));
    renderApp("/evaluate?tab=baselines");
    const names = await screen.findAllByText(/^baselines-(heldout|dev)$/);
    expect(names.map((node) => node.textContent)).toEqual(["baselines-heldout", "baselines-dev"]);
  });

  it("shows a correction under the card of the run it corrects, and in that run's frame", async () => {
    const corrected = {
      ...heldoutInvestigation,
      annotations: [
        {
          kind: "correction" as const,
          text: "The code that ran was f53b9d7.",
          created_at: "2026-12-03T08:18:57Z",
        },
      ],
    };
    mockApi(routes([corrected, heldoutBaseline]));
    const { unmount } = renderApp("/evaluate");
    const correction = await screen.findByText("The code that ran was f53b9d7.");
    expect(correction.closest("section")).toHaveTextContent("Investigation agent");
    expect(correction.parentElement).toHaveTextContent(/^Correction · 3 Dec 2026/);
    unmount();

    renderApp("/evaluate?tab=investigations");
    expect(await screen.findByText("The code that ran was f53b9d7.")).toBeVisible();
  });

  it("keeps notes added later behind a closed disclosure under each target", async () => {
    const user = userEvent.setup();
    const text = "Cases 4 to 7 ran again from code version a1b2c3-dirty.";
    const confirm = (id: number, name: string) => ({
      ...heldoutBaseline,
      id,
      name,
      data_split: "confirm" as const,
    });
    const oldChecks = {
      ...confirm(30, "baselines-confirm-old"),
      annotations: [{ kind: "note" as const, text, created_at: "2026-12-03T08:18:57Z" }],
    };
    mockApi(routes([confirm(31, "baselines-confirm"), oldChecks, heldoutBaseline]));
    renderApp("/evaluate");
    const summary = (await screen.findAllByText("Notes added later (1)"))[0];
    const details = summary?.closest("details");
    expect(details).not.toHaveAttribute("open");
    expect(within(details as HTMLElement).getByText(text)).not.toBeVisible();
    await user.click(summary as HTMLElement);
    expect(within(details as HTMLElement).getByText(text)).toBeVisible();
  });

  it("shows held-out investigation failures open, with why each went wrong", async () => {
    mockApi(routes([heldoutInvestigation]));
    renderApp("/evaluate?tab=investigations");
    expect(
      await screen.findByText("31 of 35 right · 4 wrong, including 1 wrong fix"),
    ).toBeVisible();
    expect(screen.getByRole("row", { name: /ho-03-c2/ })).toHaveTextContent("Wrong fix");
  });
});

describe("overview paragraph", () => {
  it("adds a cause sentence only from a cause annotation", () => {
    const withCause = {
      ...heldoutBaseline,
      annotations: [
        {
          kind: "cause" as const,
          text: "Most rejections came from one layout.",
          created_at: "2026-12-03T08:18:57Z",
        },
      ],
    };
    expect(overviewParagraph({ baseline: withCause }, "frozen held-out set")).toMatch(
      /right tricky test values to review\. Most rejections came from one layout\.$/,
    );
    expect(overviewParagraph({ baseline: heldoutBaseline }, "frozen held-out set")).not.toMatch(
      /layout/,
    );
  });
});

describe("Evaluate overview, ordering and regressions", () => {
  const confirmRun = (id: number, name: string, split: EvalRun["data_split"], at: string) => ({
    ...heldoutBaseline,
    id,
    name,
    commit: `c0ffee${id}`,
    data_split: split,
    created_at: at,
  });

  it("leads with the final confirmation, the earlier one below as history", async () => {
    mockApi(
      routes([
        confirmRun(31, "baselines-confirm", "confirm", "2026-12-03T15:07:30Z"),
        confirmRun(30, "baselines-confirm-old", "confirm", "2026-12-03T15:00:00Z"),
        confirmRun(51, "baselines-confirm3", "confirm3", "2026-12-04T09:00:00Z"),
        confirmRun(50, "baselines-confirm3-old", "confirm3", "2026-12-04T08:50:00Z"),
      ]),
    );
    renderApp("/evaluate");
    const final = await screen.findByRole("region", { name: "Final confirmation" });
    const earlier = screen.getByRole("region", { name: "Earlier confirmation" });
    expect(final.compareDocumentPosition(earlier) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(final).getByText(/^Results for the code frozen before this test/)).toBeVisible();
    expect(within(final).getByText(/^Frozen code: ca18c54\./)).toBeInTheDocument();
    expect(within(earlier).getByText(/^Earlier results/)).toBeVisible();
  });

  it("summarises regressions by scenario with each replay mode on its own", async () => {
    const replay = (id: number, mode: "checks" | "extract", passed: boolean, at: string) => ({
      id,
      case_id: 1,
      mode,
      passed,
      detail: "",
      at,
    });
    const scenario = {
      id: 1,
      account_id: 4,
      document_id: 6,
      option_name: "Quote",
      field: "general_aggregate" as const,
      expected_cents: 300_000_000,
      title: "General aggregate",
      created_at: "2026-12-03T09:00:00Z",
      scenario_key: "4:6:Quote:general_aggregate",
      // A later free checks pass must not hide the failed paid re-extraction.
      last_result: replay(2, "checks", true, "2026-12-03T12:16:00Z"),
      replays: [
        replay(2, "checks", true, "2026-12-03T12:16:00Z"),
        replay(1, "extract", false, "2026-12-03T11:00:00Z"),
      ],
    };
    mockApi({
      ...routes([heldoutBaseline]),
      "GET /api/regressions": [
        scenario,
        { ...scenario, id: 2, replays: [], last_result: undefined },
      ],
    });
    renderApp("/evaluate");
    const line = (await screen.findByText(/saved as a test/)).parentElement as HTMLElement;
    expect(line).toHaveTextContent("There is 1 mistake saved (2 cases).");
    expect(line).toHaveTextContent(
      "Running today's checks again on the stored wrong value (free): 0 of 1 failed the last time.",
    );
    expect(line).toHaveTextContent(
      "Reading the document again with the model (paid): 1 of 1 failed the last time.",
    );
  });

  it("labels a checks-only old run honestly and never claims an old agent run", async () => {
    const checksOnly = {
      ...confirmRun(
        35,
        "baselines-confirm3-earlier-code-same-extraction",
        "confirm3",
        "2026-12-04T08:55:00Z",
      ),
      commit: "776ec0e-dirty",
      summary: { natural: heldoutBaseline.summary.natural, system: "old" },
    };
    const agentRun = {
      ...confirmRun(36, "investigations-confirm3-combined", "confirm3", "2026-12-04T09:10:00Z"),
      kind: "investigation" as const,
      summary: {
        model: "claude-opus-5-5",
        extraction_model: "claude-haiku-5-5",
        unit: "one investigation case",
        cases: 24,
        verdict_correct: 13,
        value_correct: 10,
        wrong_fixes: 3,
        wrong_fixes_passing_checks: 1,
        abstain_expected: 6,
        abstain_correct: 6,
        abstained_wrongly: 6,
        stopped_or_failed: 0,
        mean_tool_calls: 3.5,
        cost_usd: 1.79,
        median_ms: 10049,
        premise_corrected_right: 16,
      },
    };
    mockApi(
      routes([
        confirmRun(51, "baselines-confirm3", "confirm3", "2026-12-04T09:00:00Z"),
        checksOnly,
        agentRun,
      ]),
    );
    renderApp("/evaluate");
    const final = await screen.findByRole("region", { name: "Final confirmation" });
    const lede = within(final).getByText(/^Results for the code frozen before this test/);
    expect(lede).toHaveTextContent(
      "It is compared with the earlier checks, run again on the same values the model read. The old agent was not run.",
    );
    expect(within(final).getByText(/Old code: 776ec0e-dirty\./)).toBeInTheDocument();
    expect(lede).not.toHaveTextContent("run once by each version of the code");
    expect(within(final).getAllByText("The old agent was not run, to save budget.")).toHaveLength(
      2,
    );
    expect(within(final).getAllByText("Earlier code").length).toBeGreaterThan(0);
    expect(
      within(final).getByText(
        /^The official score: the agent gave the right answer in 13 of 24 cases, and the right answer with the right value in 10 of 24/,
      ),
    ).toBeVisible();
    // The post-run figure was later withdrawn in a note, so it is never shown as a number of its own.
    expect(within(final).queryByText(/16 of 24/)).toBeNull();
  });
});

describe("Simple rules compared tab", () => {
  it("shows a checks-only run as rates, with the unclear-version set and no raw record", async () => {
    const natural = heldoutBaseline.summary.natural;
    const checksOnly = {
      ...heldoutBaseline,
      id: 35,
      name: "baselines-confirm3-earlier-code-same-extraction",
      data_split: "confirm3" as EvalRun["data_split"],
      summary: { natural, ambiguous: natural, reader: { model: "x" }, system: "old" },
    };
    mockApi(routes([checksOnly]));
    renderApp("/evaluate?tab=baselines");
    expect(await screen.findAllByText("Documents whose version is unclear")).not.toHaveLength(0);
    expect(screen.getByText(/The checks ran again on values extracted earlier/)).toBeVisible();
    expect(screen.queryByText(/Older result format/)).toBeNull();
    expect(screen.queryByText(/"claims"/)).toBeNull();
  });
});
