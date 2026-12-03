import { describe, expect, it } from "vitest";
import type { Account, EvalRun, TraceStep } from "../src/api";
import { accountDescription, accountKey, accountMatches, accountTitle } from "../src/lib/accounts";
import { accountStage, byUrgency } from "../src/lib/extraction";
import {
  approveLabel,
  investigationTitle,
  openWarnings,
  proposalState,
  question,
  questionedByAgent,
} from "../src/lib/investigationText";
import {
  countByStatus,
  isRecheck,
  runSplitLabel,
  splitLabel,
  unresolvedByVersion,
} from "../src/lib/labels";
import { readerModel, readerResult, splitChecks } from "../src/lib/reader";
import { caseOutcome, outcomeCounts } from "../src/lib/outcomes";
import { resultSplits } from "../src/lib/overview";
import { wilson } from "../src/lib/stats";
import { modelAction, timeline, toolAction, toolResult, turns } from "../src/lib/trace";
import { account, investigation, values } from "./fixtures";

const [document] = account.documents;
if (!document) throw new Error("fixture missing");

const seeded = (overrides: Partial<Account> = {}): Account => ({
  ...account,
  name: "Synthetic sample dev-03",
  documents: [
    { ...document, id: 4, carrier: "Westbrook Specialty", quote_number: "Q-30962" },
    { ...document, id: 5, carrier: "Westbrook Specialty", quote_number: "Q-30962" },
  ],
  ...overrides,
});

describe("account names", () => {
  it("names a seeded account by its carriers and keeps its id apart", () => {
    const named = seeded();
    expect(accountTitle(named)).toBe("Westbrook Specialty");
    expect(accountKey(named)).toBe("dev-03");
    expect(accountDescription(named)).toBe("Quote Q-30962, 2 versions");
  });

  it("prefers the API's display name and description", () => {
    const named = seeded({ display_name: "Bakery renewal", description: "Two versions" });
    expect(accountTitle(named)).toBe("Bakery renewal");
    expect(accountDescription(named)).toBe("Two versions");
  });

  it("keeps a typed name and falls back to file names when no carrier was read", () => {
    expect(accountTitle(account)).toBe("Harbor Bakery");
    expect(accountKey(account)).toBeUndefined();
    const unread = seeded({
      name: "Synthetic sample renewal-sample",
      documents: [{ ...document, carrier: undefined, filename: "renewal-sample.pdf" }],
    });
    expect(accountTitle(unread)).toBe("renewal-sample");
    expect(accountDescription(unread)).toBe("Quote Q-100, 2 pages");
  });

  it("finds an account by its id or its carrier", () => {
    expect(accountMatches(seeded(), "dev-03")).toBe(true);
    expect(accountMatches(seeded(), "westbrook")).toBe(true);
    expect(accountMatches(seeded(), "lloyds")).toBe(false);
  });
});

describe("review queue", () => {
  it("places accounts by what they need next, the most flagged first", () => {
    const run = account.latest_run;
    if (!run) throw new Error("fixture missing");
    const clear = { ...account, id: 2, open_flags: 0 };
    const busy = { ...account, id: 3, open_flags: 7 };
    const fresh = { ...account, id: 4, latest_run: undefined };
    const failed = { ...account, id: 5, latest_run: { ...run, status: "failed" as const } };
    expect(accountStage(clear, 2)).toBe("clear");
    expect(accountStage(clear, 0)).toBe("incomplete");
    expect(accountStage(fresh)).toBe("not_extracted");
    const rows = [clear, fresh, account, failed, busy].map((item) => ({
      account: item,
      stage: accountStage(item, 2),
    }));
    expect(rows.toSorted(byUrgency).map((row) => row.account.id)).toEqual([3, 1, 5, 4, 2]);
  });

  it("counts values by displayed status", () => {
    expect(countByStatus(values)).toEqual({
      verified: 1,
      discrepancy: 1,
      needs_review: 0,
      missing: 0,
      approved: 0,
    });
  });
});

describe("agent trace", () => {
  const steps: TraceStep[] = [
    { n: 1, kind: "model", ms: 900, cost_usd: 0.01, model: "sonnet", text: "" },
    { n: 2, kind: "tool", ms: 0, tool: "list_documents", input: {}, output_summary: "2 items" },
    {
      n: 3,
      kind: "tool",
      ms: 100,
      tool: "get_extraction",
      input: { document_id: 10, option_name: "Quote" },
      output_summary: "1 item",
    },
    { n: 4, kind: "model", ms: 1000, cost_usd: 0.02, model: "sonnet", text: "Checking.\nMore." },
    {
      n: 5,
      kind: "tool",
      ms: 0,
      tool: "check_value",
      input: {
        document_id: 10,
        option_name: "Quote",
        field: "total",
        value_text: "$17,820.00",
        line_id: "p1L18",
      },
      output_summary: "status verified",
    },
  ];

  it("groups tool calls under the model turn that asked for them", () => {
    const grouped = turns(steps);
    expect(grouped.map((turn) => turn.tools.map((step) => step.n))).toEqual([[2, 3], [5]]);
    expect(modelAction(grouped[0] ?? { tools: [] })).toBe(
      "Asked for 2 tool calls: list documents, get extraction",
    );
    expect(modelAction(grouped[1] ?? { tools: [] })).toBe("Checking.");
  });

  it("puts each step on one time axis with the spend so far", () => {
    const placed = timeline(steps);
    expect(placed[3]?.start).toBe(0.5);
    expect(placed[3]?.width).toBe(0.5);
    expect(placed[4]?.cost).toBeCloseTo(0.03);
  });

  it("says what each tool did in plain words, with its result", () => {
    const [, list, extraction, , check] = steps;
    if (!list || !extraction || !check) throw new Error("steps missing");
    expect(toolAction(extraction, account.documents)).toBe(
      "Looked up the values the model read in northwind-quote.pdf, option Quote",
    );
    expect(toolAction(check, account.documents)).toBe(
      "Ran every check on $17,820.00 as the total of Quote, line 18",
    );
    expect(toolResult(list)).toBe("2 documents");
    expect(toolResult(extraction)).toBe("1 value");
    expect(toolResult(check)).toBe("Checks passed");
  });
});

describe("investigation outcomes", () => {
  it("keeps the kinds of wrong answer apart", () => {
    const rows = [
      { status: "done", value_correct: true },
      { status: "done", value_correct: false, wrong_fix: true, wrong_fix_verified: true },
      { status: "done", value_correct: false, wrong_fix: true },
      {
        status: "done",
        value_correct: false,
        expected_verdict: "confirmed_error",
        verdict: "no_error",
      },
      { status: "done", value_correct: false, expected_verdict: "no_error", verdict: "no_error" },
      {
        status: "done",
        value_correct: false,
        expected_verdict: "confirmed_error",
        verdict: "insufficient_evidence",
      },
      { status: "stopped", value_correct: false },
    ];
    expect(rows.map(caseOutcome)).toEqual([
      "right",
      "wrong_fix_checked",
      "wrong_fix",
      "wrong_no_error",
      "other_wrong",
      "wrongly_abstained",
      "stopped",
    ]);
    expect(outcomeCounts(rows).right).toBe(1);
  });

  it("gives a Wilson interval that stays inside 0 and 1", () => {
    const [low, high] = wilson({ count: 86, of: 169 });
    expect(low).toBeCloseTo(0.434, 2);
    expect(high).toBeCloseTo(0.584, 2);
    expect(wilson({ count: 0, of: 32 })[0]).toBe(0);
    expect(wilson({ count: 6, of: 6 })[1]).toBe(1);
  });
});

describe("result sets", () => {
  const run = (id: number, data_split: string, created_at: string): EvalRun => ({
    id,
    kind: "baseline",
    name: `baselines-${data_split}`,
    data_split: data_split as EvalRun["data_split"],
    commit: "abc1234",
    created_at,
    summary: {},
    rows: [],
    notes: "",
  });

  it("orders held-out, then fresh, then later confirmation sets, and skips development", () => {
    const runs = [
      run(1, "confirm", "2026-12-04T01:00:00Z"),
      run(2, "dev", "2026-12-03T01:00:00Z"),
      run(3, "fresh", "2026-12-03T03:00:00Z"),
      run(4, "heldout", "2026-12-03T02:00:00Z"),
    ];
    expect(resultSplits(runs)).toEqual(["heldout", "fresh", "confirm"]);
    expect(splitLabel("confirm")).toBe("Independent confirmation");
    expect(splitLabel("later")).toBe("Later");
    expect(splitLabel("fresh")).toBe("Fresh confirmation");
  });
});

describe("investigation wording for review", () => {
  const [, flagged] = values;

  it("asks the question in plain words and names the approval by its effect", () => {
    if (!flagged) throw new Error("fixture missing");
    const context = { investigation, value: flagged, documents: account.documents };
    expect(question(context)).toBe("Is $12,500 the right total for Option A?");
    expect(approveLabel(context)).toBe("Approve $13,100");
    expect(
      approveLabel({ ...context, investigation: { ...investigation, verdict: "no_error" } }),
    ).toBe("Confirm the value");
  });

  it("does not call a flagged value from an earlier run a complaint", () => {
    const context = { investigation, value: undefined, documents: account.documents };
    expect(investigationTitle(context)).toBe("Total · Option A · earlier extraction");
  });
});

describe("review rules", () => {
  const check = (
    name: string,
    passed: boolean | null,
    severity: "review" | "discrepancy",
    detail = "",
  ) => ({
    name,
    passed,
    severity,
    detail,
  });

  it("keeps the second reader apart from the code checks", () => {
    const checks = [
      check("on_page", true, "discrepancy"),
      check("option_matches", true, "review", "The second reader places the value under 'B'."),
      check(
        "second_reader",
        true,
        "review",
        "Second reader (Claude Sonnet 5.5) read label 'Total'.",
      ),
    ];
    const { code, reader } = splitChecks(checks);
    expect(code.map((item) => item.name)).toEqual(["on_page"]);
    expect(reader.map((item) => item.name)).toEqual(["option_matches"]);
    expect(readerResult(checks)?.result).toBe("agrees");
    expect(readerResult(checks, { method: "second_model_read", result: "unclear" })?.result).toBe(
      "unclear",
    );
    expect(readerModel(checks[2]?.detail ?? "")).toBe("Claude Sonnet 5.5");
    expect(readerResult([check("on_page", true, "discrepancy")])).toBeUndefined();
  });

  it("follows the server's approval rule for a finding's proposed value", () => {
    expect(proposalState(investigation)).toBe("verified");
    const warned = {
      ...investigation,
      proposal_verified: false,
      proposal_checks: [check("label_matches", false, "review")],
    };
    expect(proposalState(warned)).toBe("warnings");
    expect(openWarnings(warned)).toHaveLength(1);
    expect(
      proposalState({ ...warned, proposal_checks: [check("value_on_line", false, "discrepancy")] }),
    ).toBe("failed");
    expect(proposalState({ ...warned, proposal_checks: [] })).toBe("failed");
    expect(proposalState({ ...warned, verdict: "insufficient_evidence" })).toBe("none");
  });

  it("reads the questioned amount from the agent's submitted finding", () => {
    const submitted = {
      ...investigation,
      trace: [
        {
          n: 1,
          kind: "tool" as const,
          ms: 0,
          tool: "submit_finding",
          input: { questioned_value_text: "$2,000,000" },
        },
      ],
    };
    expect(questionedByAgent(submitted)).toBe("$2,000,000");
    expect(questionedByAgent(investigation)).toBeUndefined();
  });

  it("reads the questioned amount from the accepted finding, not a rejected one", () => {
    const step = (n: number, text: string, isError: boolean) => ({
      n,
      kind: "tool" as const,
      ms: 0,
      tool: "submit_finding",
      input: { questioned_value_text: text },
      is_error: isError,
    });
    const repaired = {
      ...investigation,
      trace: [step(1, "$12,000", true), step(2, "$10,000", false)],
    };
    expect(questionedByAgent(repaired)).toBe("$10,000");
  });

  it("counts a superseded version's open values apart from the current quote's", () => {
    const [first, second] = values;
    if (!first || !second) throw new Error("fixture missing");
    const documents = [
      { ...document, id: 1, superseded_by: 2 },
      { ...document, id: 2 },
    ];
    const split = unresolvedByVersion(
      [
        { ...first, document_id: 1, status: "needs_review" },
        { ...second, document_id: 2, status: "discrepancy" },
      ],
      documents,
    );
    expect(split.current).toHaveLength(1);
    expect(split.superseded).toHaveLength(1);
  });

  it("keeps development rechecks out of the result columns", () => {
    const recheck = {
      ...investigation,
      id: 9,
      kind: "investigation" as const,
      name: "investigations-heldout-recheck-claude-opus-5-5",
      data_split: "heldout (seen, recheck of chosen cases)" as EvalRun["data_split"],
      commit: "affa4f8",
      created_at: "2026-12-03T09:42:00Z",
      summary: {},
      rows: [],
      notes: "",
    };
    expect(isRecheck(recheck)).toBe(true);
    expect(runSplitLabel(recheck)).toBe("Run again (not a final result)");
    expect(resultSplits([recheck])).toEqual([]);
  });
});
