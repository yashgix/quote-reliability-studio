import { describe, expect, it } from "vitest";
import type { Annotation, EvalRun } from "../src/api";
import type { ResultColumn } from "../src/lib/overview";
import {
  agentAnswers,
  developmentAgentLine,
  otherWeakResults,
  targetRows,
} from "../src/lib/targets";

const checks = (accepted: number, sentToReview: number): EvalRun => ({
  id: 1,
  kind: "baseline",
  name: "baselines-confirm",
  data_split: "confirm",
  commit: "1c51242",
  created_at: "2026-12-03T15:07:30Z",
  rows: [],
  notes: "",
  summary: {
    natural: {
      B2: {
        wrong_accepted: { count: accepted, of: 14 },
        right_rejected: { count: sentToReview, of: 122 },
        wrong_among_accepted: { count: accepted, of: 100 },
      },
    },
  },
});

const agent = (wrongFixesPassing: number): EvalRun => ({
  ...checks(0, 0),
  kind: "investigation",
  summary: {
    cases: 20,
    value_correct: 20,
    wrong_fixes_passing_checks: wrongFixesPassing,
    wrong_confirmations_passing_checks: 0,
  },
  annotations: [{ kind: "note", text: "Four cases ran after a cap.", created_at: "2026-12-03" }],
});

const column = (label: string, baseline: EvalRun, investigation: EvalRun): ResultColumn => ({
  key: label,
  split: "confirm",
  label,
  runs: { baseline, investigation },
});

// Counts from the earlier confirmation set: old code 12 of 14 and 63 of 122, new code 13 of 14 and 31 of 122.
const earlierColumns = [
  column("Old code", checks(12, 63), agent(0)),
  column("New code", checks(13, 31), agent(0)),
];

describe("targets", () => {
  it("calls the paired gate not met when more were accepted, apart from the zero aim", () => {
    const [gate, aim] = targetRows(earlierColumns);
    expect(gate?.verdict).toBe("not met");
    expect(gate?.reason).toBe(
      "The new code let 13 through. The old code let 12 through. So at least 1 wrong value that the old code caught now gets through.",
    );
    expect(aim?.target).toBe("The aim: no wrong value gets through at all");
    expect(aim?.verdict).toBe("not met");
    expect(aim?.reason).toBe("13 wrong values still got through.");
    expect(aim?.old).toBeUndefined();
  });

  it("never calls the gate met from counts alone, even when fewer were accepted", () => {
    const [gate] = targetRows([
      column("Old code", checks(12, 63), agent(0)),
      column("New code", checks(4, 31), agent(0)),
    ]);
    expect(gate?.verdict).toBe("not measured");
    expect(gate?.reason).toMatch(/needs a value-by-value comparison/);
  });

  it("keeps an improved review rate apart from the missed 15% target", () => {
    const [, , review] = targetRows(earlierColumns);
    expect(review?.verdict).toBe("not met");
    expect(review?.change).toBe("better");
    expect(review?.reason).toBe("25.4% of right values went to review. The target is at most 15%.");
    expect(review?.old).toEqual({ count: 63, of: 122 });
    expect(review?.now).toEqual({ count: 31, of: 122 });
  });

  it("puts the agent run notes beside the agent target and counts its answers", () => {
    const [, , , fixes] = targetRows(earlierColumns);
    expect(fixes?.verdict).toBe("met");
    expect(fixes?.annotations).toHaveLength(2);
    expect(agentAnswers(earlierColumns)).toMatchObject({
      old: { count: 20, of: 20 },
      now: { count: 20, of: 20 },
    });
  });

  it("says not measured when a count was not recorded", () => {
    const [, , , , confirmations] = targetRows([
      column("New code", checks(0, 0), { ...agent(0), summary: { cases: 20 } }),
    ]);
    expect(confirmations?.verdict).toBe("not measured");
  });

  it("lists the weak results outside the targets: injected errors, agent cost and time", () => {
    const injected = (count: number) => ({ wrong_accepted: { count, of: 188 } });
    const withInjected = (run: EvalRun, count: number): EvalRun => ({
      ...run,
      summary: {
        natural: (run.summary as { natural: unknown }).natural,
        injected: { B2: injected(count) },
      },
    });
    const spend = (cost: number, ms: number): EvalRun => ({
      ...agent(0),
      summary: { ...(agent(0).summary as object), cost_usd: cost, median_ms: ms },
    });
    const lines = otherWeakResults([
      column("Old code", withInjected(checks(12, 63), 14), spend(1.67, 9800)),
      column("New code", withInjected(checks(13, 31), 14), spend(1.9, 11300)),
    ]);
    expect(lines).toEqual([
      "Wrong values let through, planted test mistakes: 14 of 188 with the old code and 14 of 188 with the new code. This is not worse, but it is not zero.",
      "The agent cost more: $1.67 with the old code and $1.90 with the new code for the whole set.",
      "The agent got slower: a typical case took 9.8 s with the old code and 11.3 s with the new code.",
    ]);
  });

  it("states the agent's development result in one line", () => {
    const fresh: EvalRun = {
      ...agent(1),
      summary: { cases: 14, value_correct: 9, wrong_fixes_passing_checks: 1 },
    };
    expect(
      developmentAgentLine({
        key: "fresh",
        split: "fresh",
        label: "Fresh",
        runs: { investigation: fresh },
      }),
    ).toBe(
      "On the fresh set, which we saw while building, the agent got 9 of 14 values right, and 1 of 14 of its fixes were wrong but passed every check.",
    );
  });

  it("never reads a zero as met when most agent runs stopped, and never passes the gate without old code", () => {
    const stopped: EvalRun = {
      ...agent(0),
      summary: {
        cases: 24,
        value_correct: 1,
        wrong_fixes_passing_checks: 0,
        stopped_or_failed: 21,
      },
    };
    const only = [column("New code", checks(0, 36), stopped)];
    const [gate, aim, , fixes] = targetRows(only);
    expect(gate?.verdict).toBe("not measured");
    expect(aim?.verdict).toBe("met");
    expect(fixes?.verdict).toBe("not measured");
    expect(fixes?.reason).toBe(
      "It did not happen, but 21 of 24 runs stopped before giving an answer, so this says little.",
    );
    expect(otherWeakResults(only)).toContain(
      "21 of 24 agent runs stopped before giving an answer.",
    );
  });

  describe("earlier checks on the same extraction, no old agent", () => {
    const rates = (wrong: number, of: number) => ({
      B2: {
        wrong_accepted: { count: wrong, of },
        right_rejected: { count: 0, of: 0 },
        wrong_among_accepted: { count: wrong, of },
      },
    });
    const withAmbiguous = (run: EvalRun): EvalRun => ({
      ...run,
      summary: { ...run.summary, ambiguous: rates(32, 33) },
    });
    const pairing: Annotation = {
      kind: "note",
      text: "Paired: 12 wrong newly caught, 8 right newly sent to review, 0 wrong values newly accepted.",
      created_at: "2026-12-03",
    };
    const oldChecks: EvalRun = { ...withAmbiguous(checks(12, 28)), annotations: [pairing] };
    const combined: EvalRun = {
      ...agent(1),
      summary: {
        cases: 24,
        verdict_correct: 13,
        value_correct: 10,
        wrong_fixes_passing_checks: 1,
        wrong_confirmations_passing_checks: 3,
        stopped_or_failed: 0,
        abstained_wrongly: 6,
        bindings: { bound: 11, restated: 1, ambiguous: 7, none: 2 },
        premise_corrected_right: 16,
      },
    };
    const finalColumns: ResultColumn[] = [
      { key: "old", split: "confirm3", label: "Earlier code", runs: { baseline: oldChecks } },
      column("New code", withAmbiguous(checks(0, 36)), combined),
    ];

    it("passes the paired gate with the pairing note beside it, and fails the ambiguous target", () => {
      const [gate, , ambiguous] = targetRows(finalColumns);
      expect(gate?.verdict).toBe("met");
      expect(gate?.annotations).toEqual([pairing]);
      expect(ambiguous?.target).toBe(
        "No value is let through from a document when it is unclear which version is current",
      );
      expect(ambiguous?.verdict).toBe("not met");
      expect(ambiguous?.reason).toBe(
        "32 of 33 were let through. Each one should have gone to a person.",
      );
    });

    it("says the old agent was not run instead of implying one", () => {
      const rows = targetRows(finalColumns);
      const agentRows = rows.filter((row) => row.target.startsWith("The agent"));
      expect(agentRows).toHaveLength(2);
      for (const row of agentRows)
        expect(row.oldMissing).toBe("The old agent was not run, to save budget.");
      expect(rows[0]?.oldMissing).toBeUndefined();
    });

    it("shows only the labelled score, never a post-run number in its place", () => {
      expect(agentAnswers(finalColumns)).toEqual({
        verdicts: { count: 13, of: 24 },
        now: { count: 10, of: 24 },
        old: undefined,
      });
      expect(otherWeakResults(finalColumns)).toEqual(
        expect.arrayContaining([
          "In 6 of 24 cases the agent said there was not enough evidence, but an answer existed.",
          "In 7 of 24 cases the complaint could match several values, so the agent did not investigate it.",
        ]),
      );
    });
  });
});
