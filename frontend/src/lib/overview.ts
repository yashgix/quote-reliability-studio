import type {
  BaselineRates,
  BaselineSummary,
  EvalRun,
  InvestigationEvalSummary,
  Ratio,
} from "../api";
import { runContext } from "./evalMetrics";
import { formatMs, formatUsd } from "./format";
import { isBaseline, isChecksOnly, isInvestigationEval } from "./evalShapes";
import { isRecheck, splitLabel } from "./labels";
import { percent } from "./metrics";

export interface SplitRuns {
  baseline?: EvalRun;
  investigation?: EvalRun;
}

/** The newest readable baseline and investigation runs of one split; the API lists runs newest first. */
export function newestRuns(runs: EvalRun[], split: EvalRun["data_split"]): SplitRuns {
  const newest = (kind: EvalRun["kind"], readable: (summary: EvalRun["summary"]) => boolean) =>
    runs.find(
      (run) =>
        run.kind === kind && run.data_split === split && !isRecheck(run) && readable(run.summary),
    );
  return {
    baseline: newest("baseline", (summary) => isBaseline(summary) || isChecksOnly(summary)),
    investigation: newest("investigation", isInvestigationEval),
  };
}

export const baselineOf = (run?: EvalRun) => run?.summary as unknown as BaselineSummary | undefined;

export const investigationOf = (run?: EvalRun) =>
  run?.summary as unknown as InvestigationEvalSummary | undefined;

const plain = ({ count, of }: Ratio) => `${count} of ${of}`;

export function packetCount(runs: SplitRuns): number | undefined {
  const rows = runs.baseline?.rows ?? runs.investigation?.rows ?? [];
  return new Set(rows.map((row) => row.packet).filter(Boolean)).size || undefined;
}

/** Why the numbers look as they do, only when a "cause" annotation was added to the run afterwards. */
function cause(runs: SplitRuns): string | undefined {
  for (const run of [runs.baseline, runs.investigation]) {
    const text = run?.annotations?.findLast((annotation) => annotation.kind === "cause")?.text;
    if (text?.trim()) return text.trim();
  }
  return undefined;
}

function checksSentences({ natural, challenge }: BaselineSummary): string[] {
  const naturalPct = natural && percent(natural.B2.right_rejected);
  return [
    natural &&
      `Of the wrong values the model read from the documents, the checks let ${plain(natural.B2.wrong_accepted)} through.`,
    challenge &&
      `Of the tricky test values written separately from the checks, they let ${plain(challenge.B2.wrong_accepted)} wrong ones through.`,
    natural &&
      `They sent ${plain(natural.B2.right_rejected)} right values to a person for review${naturalPct ? ` (${naturalPct})` : ""}.`,
    challenge &&
      `They sent ${plain(challenge.B2.right_rejected)} right tricky test values to review.`,
  ].filter((line): line is string => !!line);
}

function agentSentence(summary: InvestigationEvalSummary): string {
  const wrong = summary.cases - summary.value_correct;
  return (
    `The investigation agent got ${summary.value_correct} of ${summary.cases} cases right and ` +
    `${wrong} wrong. ${summary.wrong_fixes_passing_checks} of its wrong fixes passed every check.`
  );
}

/** One plain paragraph built only from the stored runs, the unflattering numbers included. */
export function overviewParagraph(runs: SplitRuns, setName: string): string | undefined {
  const baseline = baselineOf(runs.baseline);
  const investigation = investigationOf(runs.investigation);
  if (!baseline && !investigation) return undefined;
  const packets = packetCount(runs);
  const scope = `This is the ${setName}${packets ? `, with ${packets} sets of quotes written separately from the code` : ""}.`;
  return [
    scope,
    ...(baseline ? checksSentences(baseline) : []),
    investigation && agentSentence(investigation),
    cause(runs),
  ]
    .filter(Boolean)
    .join(" ");
}

/** Where a headline number comes from: run label, split, date, commit and the packet set's hash. */
export function provenance(run: EvalRun, label: string): string {
  const packets = (run.summary.inputs as { packets?: string } | undefined)?.packets;
  return [label, runContext(run), packets && `quote set ${packets.slice(0, 8)}`]
    .filter(Boolean)
    .join(" · ");
}

const HEADLINE_SPLITS = ["heldout", "fresh"];

/** One result column: a set, or one system's runs on a set that old and new code both ran. */
export interface ResultColumn {
  key: string;
  split: EvalRun["data_split"];
  label: string;
  /** A short name for tight rows, when the label is long. */
  short?: string;
  runs: SplitRuns;
}

/** The old system's runs on a later set, marked by the eval in the summary or the run name. */
const isOldCode = (run: EvalRun) =>
  run.summary.system === "old" || /(^|[-_ ])old([-_ ]|$)/i.test(run.name);

/** The old system's column; checks rerun on the new code's extraction say so, since no old extraction ran. */
function oldColumn(split: EvalRun["data_split"], runs: SplitRuns): ResultColumn {
  const checksOnly = !runs.investigation && !!runs.baseline && isChecksOnly(runs.baseline.summary);
  return checksOnly
    ? {
        key: `${split}-old`,
        split,
        label: "Earlier code on the same extraction (checks only)",
        short: "Earlier code",
        runs,
      }
    : { key: `${split}-old`, split, label: "Old code", runs };
}

/**
 * Held-out and fresh are earlier runs, one per set, on earlier code. A later set is run once by each system, so
 * its old-code and new-code results form their own comparison on identical packets.
 */
export function resultColumns(runs: EvalRun[]): { earlier: ResultColumn[]; later: ResultColumn[] } {
  const splits = resultSplits(runs);
  const earlier = splits
    .filter((split) => HEADLINE_SPLITS.includes(split))
    .map((split) => ({
      key: split,
      split,
      label: splitLabel(split),
      runs: newestRuns(runs, split),
    }));
  const later = splits
    .filter((split) => !HEADLINE_SPLITS.includes(split))
    .flatMap((split) => {
      const own = runs.filter((run) => run.data_split === split);
      const old = own.filter(isOldCode);
      const columns: ResultColumn[] = [
        {
          key: `${split}-new`,
          split,
          label: "New code",
          runs: newestRuns(
            own.filter((run) => !isOldCode(run)),
            split,
          ),
        },
      ];
      if (old.length > 0) columns.unshift(oldColumn(split, newestRuns(old, split)));
      return columns;
    });
  return { earlier, later };
}

/** Splits with a frozen or fresh result, held-out first, then fresh, then any later confirmation sets by date. */
export function resultSplits(runs: EvalRun[]): EvalRun["data_split"][] {
  const found = runs
    .filter((run) => run.data_split !== "dev" && run.data_split !== "regression")
    .filter((run) => !isRecheck(run))
    .filter((run) => run.kind === "baseline" || run.kind === "investigation")
    .toSorted((a, b) => a.created_at.localeCompare(b.created_at))
    .map((run) => run.data_split);
  const unique = [...new Set(found)];
  const rank = (split: string) => {
    const at = HEADLINE_SPLITS.indexOf(split);
    return at === -1 ? HEADLINE_SPLITS.length : at;
  };
  return unique.toSorted((a, b) => rank(a) - rank(b));
}

export type RowTone = "ok" | "warn" | "bad";

export type HeadlineGroup = "What the checks did" | "Investigation agent";

export interface HeadlineRow {
  group: HeadlineGroup;
  label: string;
  hint: string;
  ratio: (runs: SplitRuns) => Ratio | undefined;
  tone: (ratio: Ratio) => RowTone;
  better: "lower" | "higher";
  /** A second denominator worth seeing beside the rate. */
  detail?: (runs: SplitRuns) => string | undefined;
}

/** The run a headline group's numbers come from. */
export const groupRun = (group: HeadlineGroup, runs: SplitRuns) =>
  group === "Investigation agent" ? runs.investigation : runs.baseline;

/** Below this many cases a rate is weak evidence either way. */
export const FEW_CASES = 10;

type RateSet = "natural" | "injected" | "challenge";

// B2 is the full set of checks; B0 and B1 are simpler comparison systems kept in the Baselines tab.
const b2 = (set: RateSet, pick: (rates: BaselineRates["B2"]) => Ratio) => (runs: SplitRuns) => {
  const rates = baselineOf(runs.baseline)?.[set];
  return rates && pick(rates.B2);
};

const agent = (pick: (summary: InvestigationEvalSummary) => Ratio) => (runs: SplitRuns) => {
  const summary = investigationOf(runs.investigation);
  return summary && pick(summary);
};

const zeroIsGood = (ratio: Ratio): RowTone => (ratio.count > 0 ? "bad" : "ok");

/** The numbers that decide whether the system is safe and useful: wrong values accepted first, then review load. */
export const HEADLINE_ROWS: HeadlineRow[] = [
  {
    group: "What the checks did",
    label: "Wrong values let through, read by the model",
    hint: "Mistakes the model made when reading the documents. Lower is better, because each one could reach the client.",
    ratio: b2("natural", (rates) => rates.wrong_accepted),
    tone: zeroIsGood,
    better: "lower",
  },
  {
    group: "What the checks did",
    label: "Wrong values let through, planted test mistakes",
    hint: "Mistakes our test script planted on purpose. They share the script's assumptions.",
    ratio: b2("injected", (rates) => rates.wrong_accepted),
    tone: zeroIsGood,
    better: "lower",
  },
  {
    group: "What the checks did",
    label: "Wrong values let through, tricky test values",
    hint: "Test mistakes written separately from the checks.",
    ratio: b2("challenge", (rates) => rates.wrong_accepted),
    tone: zeroIsGood,
    better: "lower",
  },
  {
    group: "What the checks did",
    label: "Right values sent to review",
    hint: "Right values the model read that still went to a person. Lower is better, because each one costs a reviewer's time.",
    ratio: b2("natural", (rates) => rates.right_rejected),
    tone: () => "warn",
    better: "lower",
  },
  {
    group: "What the checks did",
    label: "Right tricky test values sent to review",
    hint: "Tricky test values written separately from the checks.",
    ratio: b2("challenge", (rates) => rates.right_rejected),
    tone: () => "warn",
    better: "lower",
  },
  {
    group: "Investigation agent",
    label: "Right answers",
    hint: "The agent's answer and the corrected value were both right. Higher is better.",
    ratio: agent((summary) => ({ count: summary.value_correct, of: summary.cases })),
    tone: () => "ok",
    better: "higher",
  },
  {
    group: "Investigation agent",
    label: "Wrong fixes that passed every check",
    hint: "Out of all investigations. A reviewer could approve each of these in one click. Lower is better.",
    ratio: agent((summary) => ({ count: summary.wrong_fixes_passing_checks, of: summary.cases })),
    tone: zeroIsGood,
    better: "lower",
    detail: (runs) => {
      const summary = investigationOf(runs.investigation);
      if (!summary) return undefined;
      const fixes = summary.wrong_fixes === 1 ? "wrong fix" : "wrong fixes";
      return `${summary.wrong_fixes} ${fixes} in all, and ${summary.wrong_fixes_passing_checks} of them passed every check`;
    },
  },
  {
    group: "Investigation agent",
    label: "Wrong “no error” answers that passed every check",
    hint: "Out of all investigations. Earlier results did not count it. Lower is better.",
    ratio: (runs) => {
      const summary = investigationOf(runs.investigation);
      const count = summary?.wrong_confirmations_passing_checks;
      return summary && count != null ? { count, of: summary.cases } : undefined;
    },
    tone: zeroIsGood,
    better: "lower",
  },
  {
    group: "Investigation agent",
    label: "Rightly said there is not enough evidence",
    hint: "Cases where the documents do not settle the question.",
    ratio: agent((summary) => ({ count: summary.abstain_correct, of: summary.abstain_expected })),
    tone: () => "ok",
    better: "higher",
  },
];

const rate = (ratio: Ratio) => ratio.count / ratio.of;

/**
 * For an old-versus-new comparison (two columns, old first): every rate that got worse, then every wrong-value rate
 * still above zero, so the summary above the table leads with what did not improve.
 */
export function comparisonWarnings([before, after]: ResultColumn[]): string[] {
  if (!before || !after) return [];
  const worse: string[] = [];
  const still: string[] = [];
  for (const row of HEADLINE_ROWS) {
    const old = row.ratio(before.runs);
    const now = row.ratio(after.runs);
    if (!old?.of || !now?.of) continue;
    const change = rate(now) - rate(old);
    if (row.better === "lower" ? change > 0 : change < 0) {
      worse.push(
        `${row.label}: ${old.count} of ${old.of} with the old code and ${now.count} of ${now.of} with the new code. This got worse.`,
      );
    } else if (row.tone(now) === "bad") {
      still.push(
        `${row.label}: ${old.count} of ${old.of} with the old code and ${now.count} of ${now.of} with the new code. This is not worse, but it is not zero.`,
      );
    }
  }
  return [...worse, ...still];
}

/** Plain facts beside the rates: what an investigation run cost and how long a case took. */
export const COST_FACTS: { label: string; value: (runs: SplitRuns) => string | undefined }[] = [
  {
    label: "Investigation cost",
    value: (runs) => {
      const summary = investigationOf(runs.investigation);
      if (!summary?.cases) return undefined;
      return `${formatUsd(summary.cost_usd)} for ${summary.cases} cases, ${formatUsd(summary.cost_usd / summary.cases)} each`;
    },
  },
  {
    label: "Median time per case",
    value: (runs) => {
      const ms = investigationOf(runs.investigation)?.median_ms;
      return ms == null ? undefined : formatMs(ms);
    },
  },
];
