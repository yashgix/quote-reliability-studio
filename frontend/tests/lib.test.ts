import { describe, expect, it } from "vitest";
import type { EvalRun } from "../src/api";
import { ApiError } from "../src/api";
import { buildColumns } from "../src/lib/comparison";
import { describeError } from "../src/lib/errors";
import { comparisonWarnings } from "../src/lib/overview";
import {
  formatCents,
  formatUsd,
  formatVersionDate,
  lastAmount,
  parseCents,
  shortCommit,
} from "../src/lib/format";
import { boxStyle, cropFrame } from "../src/lib/geometry";
import { revealColumn } from "../src/lib/useOverflow";
import {
  approvalEffect,
  findingAmounts,
  headline,
  investigationTitle,
  changedQuestion,
  question,
} from "../src/lib/investigationText";
import { lineRefs, valueIssue } from "../src/lib/issues";
import { displayStatus, shownAmount, standingValues } from "../src/lib/labels";
import { lineNumber, readableDetail } from "../src/lib/format";
import { formatMetric } from "../src/lib/metrics";
import { account, investigation, values } from "./fixtures";

describe("format", () => {
  it("drops zero cents and keeps real cents", () => {
    expect(formatCents(100_000_000)).toBe("$1,000,000");
    expect(formatCents(1_234_567)).toBe("$12,345.67");
  });

  it("shows small costs with four decimals", () => {
    expect(formatUsd(0.0031)).toBe("$0.0031");
    expect(formatUsd(1.2)).toBe("$1.20");
  });

  it("finds the last amount on a line", () => {
    expect(lastAmount("p2 L14: General Aggregate ........ $2,000,000")).toBe("$2,000,000");
    expect(lastAmount("Policy period")).toBeUndefined();
  });
});

describe("metrics", () => {
  it("always shows counts with their denominator", () => {
    expect(formatMetric({ count: 3, of: 4 })).toBe("3 of 4 (75%)");
    expect(formatMetric({ count: 1, of: 3 })).toBe("1 of 3 (33.3%)");
    expect(formatMetric(null)).toBe("—");
  });
});

describe("geometry", () => {
  it("scales a PDF-point box to percentages of the page", () => {
    expect(boxStyle([61.2, 79.2, 306, 158.4], { width: 612, height: 792 })).toEqual({
      left: "10%",
      top: "10%",
      width: "40%",
      height: "10%",
    });
  });
});

describe("evidence crop", () => {
  const page = { width: 612, height: 792 };

  it("runs from the line's label to just past the value, 40 pt above and below", () => {
    expect(cropFrame([40, 312, 545, 322], [505, 312, 545, 322], page)).toEqual({
      x: 32,
      y: 272,
      width: 537,
      height: 90,
    });
  });

  it("keeps a minimum width so a short line is not enlarged past the image", () => {
    expect(cropFrame([40, 10, 120, 20], [90, 10, 120, 20], page)).toEqual({
      x: 32,
      y: 0,
      width: 420,
      height: 60,
    });
  });

  it("places a box relative to the crop", () => {
    expect(boxStyle([82, 297, 132, 307], { x: 32, y: 272, width: 500, height: 100 })).toEqual({
      left: "10%",
      top: "25%",
      width: "10%",
      height: "10%",
    });
  });
});

describe("table scrolling", () => {
  const scroller = (scrollLeft: number) => ({ scrollLeft, clientWidth: 600 }) as HTMLElement;
  const cell = (offsetLeft: number) => ({ offsetLeft, offsetWidth: 180 }) as HTMLElement;

  it("scrolls a clipped column on the right fully into view, clear of the fade", () => {
    const element = scroller(0);
    revealColumn(element, cell(700), 170);
    expect(element.scrollLeft).toBe(328);
  });

  it("keeps a column on the left clear of the sticky field column", () => {
    const element = scroller(400);
    revealColumn(element, cell(350), 170);
    expect(element.scrollLeft).toBe(180);
  });
});

describe("unresolved values", () => {
  it("pairs each competing line with its amount", () => {
    expect(
      lineRefs(
        "Page 1 'Estimated Total' prints $5,612.25 (p1L14), while page 2 prints $5,662.25 (p2L9).",
      ),
    ).toEqual([
      { lineId: "p1L14", page: 1, amount: "$5,612.25" },
      { lineId: "p2L9", page: 2, amount: "$5,662.25" },
    ]);
  });

  it("calls an empty value with two different printed amounts a conflict", () => {
    const [, flagged] = values;
    if (!flagged) throw new Error("fixture missing");
    const issue = valueIssue({
      ...flagged,
      value_text: undefined,
      value_cents: undefined,
      note: "Page 1 prints $5,612.25 (p1L14), page 2 prints $5,662.25 (p2L9).",
      checks: [
        {
          name: "left_empty",
          passed: false,
          severity: "review",
          detail: "The extraction left this empty: x",
        },
      ],
    });
    expect(issue?.title).toBe("Conflicting amounts");
    expect(issue?.lines).toHaveLength(2);
  });
});

describe("investigation wording", () => {
  const [, flagged] = values;
  const [current] = account.documents;
  if (!current) throw new Error("fixture missing");
  const superseded = { ...current, id: 11, superseded_by: 10 };

  it("names a superseded quote with both amounts", () => {
    if (!flagged) throw new Error("fixture missing");
    const context = {
      investigation: { ...investigation, proposed_document_id: 10 },
      value: { ...flagged, document_id: 11 },
      documents: [...account.documents, superseded],
    };
    expect(headline(context)).toBe(
      "Agent finds a superseded quote was used: $12,500 \u2192 $13,100",
    );
    const approved = { ...context.investigation, review: "approved" as const };
    expect(headline({ ...context, investigation: approved })).toBe(
      "Superseded quote used: $12,500 \u2192 $13,100",
    );
    expect(approvalEffect(context)).toMatch(
      /marks \$12,500 as coming from an older version of the quote/,
    );
  });

  it("titles by field, option, amount and document", () => {
    expect(
      investigationTitle({ investigation, value: flagged, documents: account.documents }),
    ).toBe("Total \u00b7 Option A \u00b7 $12,500 \u00b7 northwind-quote.pdf");
  });
});

describe("labels", () => {
  it("formats ISO version dates and keeps others as printed", () => {
    expect(formatVersionDate("2026-11-12")).toBe("12 Nov 2026");
    expect(formatVersionDate("September 20, 2024")).toBe("September 20, 2024");
  });

  it("reads printed amounts as cents", () => {
    expect(parseCents("$17,820.00")).toBe(1_782_000);
    expect(parseCents("$5,612.5")).toBe(561_250);
    expect(parseCents("see page 2")).toBeUndefined();
  });
});

describe("commit", () => {
  it("shortens the hash but keeps a dirty marker", () => {
    expect(shortCommit("95b3a32-dirty")).toBe("95b3a32-dirty");
    expect(shortCommit("abc1234def5678")).toBe("abc1234");
  });
});

describe("comparison columns", () => {
  it("makes one column per document option with values by field", () => {
    const columns = buildColumns(account.documents, values);
    expect(columns).toHaveLength(1);
    expect(columns[0]?.optionName).toBe("Option A");
    expect(columns[0]?.values.total?.id).toBe(101);
  });
});

describe("display status", () => {
  it("shows a corrected value as approved by reviewer with the corrected amount", () => {
    const [, flagged] = values;
    if (!flagged) throw new Error("fixture missing");
    const corrected = {
      ...flagged,
      decision: {
        id: 1,
        value_id: 101,
        action: "corrected" as const,
        value_text: "$13,100.00",
        value_cents: 1_310_000,
        created_at: "2026-12-03T10:00:00Z",
      },
    };
    expect(displayStatus(corrected)).toBe("approved");
    expect(shownAmount(corrected).cents).toBe(1_310_000);
  });
});

describe("describeError", () => {
  it("adds no generic hint to a 409, whose message already says what to do", () => {
    const problem = describeError(
      new ApiError(409, "The finding's value has no checked evidence line."),
    );
    expect(problem).toEqual({
      message: "The finding's value has no checked evidence line.",
      next: undefined,
    });
  });
});

describe("comparisonWarnings", () => {
  const column = (label: string, wrong: number, right: number) => ({
    key: label,
    split: "confirm" as EvalRun["data_split"],
    label,
    runs: {
      baseline: {
        summary: {
          natural: {
            B2: {
              wrong_accepted: { count: wrong, of: 14 },
              right_rejected: { count: right, of: 122 },
            },
          },
        },
      } as unknown as EvalRun,
    },
  });

  it("lists what got worse first, then wrong values still accepted, and not what improved", () => {
    expect(comparisonWarnings([column("Old code", 12, 63), column("New code", 13, 31)])).toEqual([
      "Wrong values let through, read by the model: 12 of 14 with the old code and 13 of 14 with the new code. This got worse.",
    ]);
    expect(comparisonWarnings([column("Old code", 2, 63), column("New code", 1, 70)])).toEqual([
      "Right values sent to review: 63 of 122 with the old code and 70 of 122 with the new code. This got worse.",
      "Wrong values let through, read by the model: 2 of 14 with the old code and 1 of 14 with the new code. This is not worse, but it is not zero.",
    ]);
  });
});

describe("plain wording", () => {
  it("reads line ids as line numbers on a page", () => {
    expect(lineNumber("p3L6")).toBe("6");
    expect(lineNumber("odd-id")).toBe("odd-id");
  });
});

describe("server detail texts on screen", () => {
  it("reads line ids as a page and a line", () => {
    expect(readableDetail('Line p3L5 may change this value: "Endorsement 2".')).toBe(
      'Page 3, line 5 may change this value: "Endorsement 2".',
    );
    expect(readableDetail("The amount is on line p1L10, see p2-L4.")).toBe(
      "The amount is on page 1, line 10, see page 2, line 4.",
    );
  });

  it("writes status words, failed checks and field names as words", () => {
    expect(
      readableDetail("Today's checks flag it (needs_review): Line p3L5 may change this value"),
    ).toBe("Today's checks flag it (needs review): Page 3, line 5 may change this value");
    expect(readableDetail("Replay found a discrepancy (discrepancy).")).toBe(
      "Replay found a failed check (a check failed).",
    );
    expect(readableDetail("Two discrepancies in taxes_fees and each_occurrence.")).toBe(
      "Two failed checks in taxes and fees and each occurrence.",
    );
  });

  it("drops the raw Conflict prefix", () => {
    expect(
      readableDetail(
        "The extraction left this empty: Conflict: page 1 Estimated Total is $5,612.25 (p1L14: 'x').",
      ),
    ).toBe(
      "The extraction left this empty: page 1 Estimated Total is $5,612.25 (page 1, line 14: 'x').",
    );
    expect(readableDetail("Conflict: two totals.")).toBe("Two totals.");
  });

  it("keeps the unclear version message whole", () => {
    const stored =
      "This document and another may be versions of one quote, and which is current is unclear: Q-30962 dated 2026-11-01 (westbrook_Q-30962.pdf) and Q-30962-R2 dated 2026-11-01 (westbrook_q_30962_r2.pdf) carry the same date. Values of both documents need review.";
    expect(readableDetail(stored)).toBe(stored);
  });

  it("leaves file names as written", () => {
    const stored = "Read from acme_quote_r2.pdf and old_quote.pdf, field general_aggregate.";
    expect(readableDetail(stored)).toBe(
      "Read from acme_quote_r2.pdf and old_quote.pdf, field general aggregate.",
    );
  });
});

describe("a finding that may not answer the complaint", () => {
  const document = account.documents[0];
  if (!document) throw new Error("fixture missing");
  const value = { ...(values[0] as (typeof values)[number]), field: "total" as const };
  const asked = {
    value_id: 99,
    document_id: 11,
    filename: "GL-24018-R2-reissue.pdf",
    option_name: value.option_name,
    field: "total" as const,
    value_text: "$10,758.40",
    value_cents: 1_075_840,
    page: 1,
    superseded: false,
  };
  const context = (binding: "restated" | "mismatched", note?: string) => ({
    investigation: {
      ...investigation,
      verdict: "no_error" as const,
      binding,
      binding_note: note,
      binding_candidates: [asked],
    },
    value,
    documents: [document],
  });

  it("names both amounts and documents when the agent checked another value", () => {
    expect(changedQuestion(context("restated"))).toBe(
      "The complaint's amount matched $10,758.40 in GL-24018-R2-reissue.pdf. The agent checked $12,500 in northwind-quote.pdf instead.",
    );
    expect(approvalEffect(context("restated"))).toBe(
      "Approving confirms $12,500 in northwind-quote.pdf. The complaint's $10,758.40 in GL-24018-R2-reissue.pdf is not changed.",
    );
  });

  it("says which option the complaint names next to the matched amount", () => {
    expect(
      changedQuestion(context("mismatched", "the complaint names option Base next to the amount")),
    ).toBe(
      "The complaint's amount matched $12,500 in northwind-quote.pdf, but the complaint names the Base option next to that amount.",
    );
    expect(changedQuestion(context("mismatched", "the complaint names westbrook-r2.pdf"))).toBe(
      "The complaint's amount matched $12,500 in northwind-quote.pdf, but the complaint names westbrook-r2.pdf.",
    );
  });
});

describe("wording for options", () => {
  it("names a bare option label as an option", () => {
    const value = values[0];
    if (!value) throw new Error("fixture missing");
    const context = { investigation, value: { ...value, option_name: "Quote" }, documents: [] };
    expect(question(context)).toMatch(/for the Quote option\?$/);
  });

  it("keeps the amounts of a finding apart from its kind", () => {
    const flagged = values.find((value) => value.id === investigation.value_id);
    const context = { investigation, value: flagged, documents: account.documents };
    expect(findingAmounts(context)).toBe("$12,500 → $13,100");
  });

  it("counts only values that stand now", () => {
    const [first, second] = values;
    if (!first || !second) throw new Error("fixture missing");
    const old = { ...second, current: false };
    expect(standingValues([first, old], account.documents)).toEqual([first]);
  });
});
