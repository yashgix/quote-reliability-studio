import { Link } from "react-router";
import type { EvalRun } from "../../api";
import { formatDateTime, shortCommit } from "../../lib/format";
import { answersHeadline } from "../../lib/evalMetrics";
import { isRecheck, splitLabel } from "../../lib/labels";
import {
  baselineOf,
  COST_FACTS,
  FEW_CASES,
  groupRun,
  HEADLINE_ROWS,
  investigationOf,
  overviewParagraph,
  packetCount,
  provenance,
  resultColumns,
  type HeadlineGroup,
  type ResultColumn,
} from "../../lib/overview";
import { useEvals, useRegressions } from "../../lib/queries";
import { groupScenarios, scenarioTally, type ModeTally } from "../../lib/regressions";
import { EmptyState, ErrorNotice, SkeletonRows } from "../Feedback";
import { Annotations } from "./Annotations";
import { OutcomeMatrix, RateBar } from "./Charts";
import { InvestigationOutcomes } from "./Outcomes";
import { developmentAgentLine, otherWeakResults } from "../../lib/targets";
import { Targets } from "./Targets";
import styles from "./Evaluate.module.css";

export interface DevelopmentTab {
  id: string;
  label: string;
}

interface Props {
  developmentTabs: DevelopmentTab[];
  onOpen: (tabId: string) => void;
}

const SCOPE =
  "These results come from made-up sample PDFs with a text layer. They show what happened on these runs. They are not guarantees.";

const SET_NAMES: Partial<Record<EvalRun["data_split"], string>> = {
  heldout: "frozen held-out set",
  fresh: "fresh confirmation set",
  confirm: "independent confirmation set",
  confirm3: "final confirmation set",
};

const setName = (column: ResultColumn) => {
  const set = SET_NAMES[column.split] ?? `${splitLabel(column.split).toLowerCase()} set`;
  return column.key === column.split ? set : `${set}, ${column.label.toLowerCase()}`;
};

const EARLIER_CAPTION =
  "Two earlier runs, each on its own set of quotes and on the code of its day. A difference between them is not the effect of one change, because more than one thing changed.";

const LATER_CAPTION =
  "The same quotes, run once by each version of the code. With one run each, these numbers show what happened, not a reliable rate. The notes say which agent cases were run again after a spending limit.";

/** The earlier confirmation set; any later confirmation set leads the page. */
const EARLIER_SPLIT = "confirm";

/** Later sets grouped by split, newest first: the newest confirmation leads, older ones stay below as history. */
function confirmationSets(later: ResultColumn[]): ResultColumn[][] {
  const bySplit = new Map<string, ResultColumn[]>();
  for (const column of later)
    bySplit.set(column.split, [...(bySplit.get(column.split) ?? []), column]);
  const newest = (columns: ResultColumn[]) =>
    columns
      .map((c) => c.runs.baseline?.created_at ?? "")
      .sort()
      .at(-1) ?? "";
  return [...bySplit.values()].toSorted((a, b) => newest(b).localeCompare(newest(a)));
}

const frozenCommit = (columns: ResultColumn[]) => {
  const run = columns.at(-1)?.runs.baseline ?? columns.at(-1)?.runs.investigation;
  return run ? shortCommit(run.commit) : undefined;
};

/**
 * The newest independent confirmation leads with the targets; its full tables open on demand. Development
 * results (sets seen while building) follow, labelled as such, then regression cases and the drill-down tabs.
 */
export function Overview({ developmentTabs, onOpen }: Props) {
  const evals = useEvals();
  if (evals.isPending) return <SkeletonRows />;
  if (evals.isError) return <ErrorNotice error={evals.error} title="Results not loaded" />;
  const { earlier, later } = resultColumns(evals.data);
  if (earlier.length + later.length === 0) {
    return (
      <EmptyState>
        Results on unseen sets appear here when they are stored. Load the stored results with{" "}
        <code>make demo</code>.
      </EmptyState>
    );
  }
  const sets = confirmationSets(later);
  const development = developmentAgentLine(earlier.find((column) => column.split === "fresh"));
  return (
    <div className={styles.overview}>
      {sets.map((columns) => (
        <Confirmation key={columns[0]?.split} columns={columns} development={development} />
      ))}
      <section className={styles.development} aria-label="Development results">
        <h2 className={styles.sectionTitle}>Development results</h2>
        <p className={styles.sectionLede}>
          We saw these sets of quotes while building, so the results on them look better than they
          would on quotes we had never seen. This now includes the earlier confirmation set.
        </p>
        {earlier.length > 0 && (
          <details className={`disclosure ${styles.devDetails}`}>
            <summary>The first stored run on the held-out and fresh sets</summary>
            <p className="meta">
              Each set was run on the code of its day. Later re-scorings of these sets are
              development numbers and are not shown here.
            </p>
            <ResultSection caption={EARLIER_CAPTION} columns={earlier} />
          </details>
        )}
        <Rechecks runs={evals.data} />
      </section>
      <RegressionLine />
      <ScopeKey />
      <nav className={styles.devLinks} aria-label="All results">
        <span className="meta">See every run of each kind:</span>
        {developmentTabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            className={styles.linkButton}
            onClick={() => onOpen(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </nav>
    </div>
  );
}

/** The frozen version of a set whose stored records carry a later, documentation-only version. */
const FROZEN_VERSIONS: Record<string, string> = { confirm3: "ca18c54" };

/** What the set's evidence is for, and what it is compared with, without claiming runs that did not happen. */
function confirmationLede(columns: ResultColumn[], isEarlier: boolean): string {
  const old = columns.length > 1 ? columns[0] : undefined;
  const checksOnly = !!old && !old.runs.investigation;
  const packets = packetCount(columns.at(-1)?.runs ?? {});
  const sentences = [
    `${isEarlier ? "Earlier results" : "Results"} for the code frozen before this test` +
      (old?.runs.baseline && !checksOnly ? ", compared with the old code on the same values" : ""),
    old?.runs.baseline &&
      checksOnly &&
      "It is compared with the earlier checks, run again on the same values the model read. The old agent was not run",
    (packets
      ? `It uses ${packets} sets of quotes written separately from the code`
      : "The number of quote sets was not stored") +
      (checksOnly ? "" : ", run once by each version of the code"),
  ];
  return sentences.filter(Boolean).join(". ") + ".";
}

/** The code versions behind a set, for the technical details. */
function confirmationCode(columns: ResultColumn[]): string {
  const commit = frozenCommit(columns) ?? "unknown";
  const frozen = FROZEN_VERSIONS[columns[0]?.split ?? ""];
  const old = columns.length > 1 ? columns[0]?.runs.baseline : undefined;
  return [
    `Frozen code: ${frozen ?? commit}.`,
    frozen && `The stored code version ${commit} only adds documentation to it.`,
    old && `Old code: ${shortCommit(old.commit)}.`,
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * One confirmation set: what it is, the targets, every other weak result in plain view (with the agent's
 * development result beside its zero targets), and the full tables behind a disclosure.
 */
function Confirmation({ columns, development }: { columns: ResultColumn[]; development?: string }) {
  const split = columns[0]?.split ?? "";
  const isEarlier = split === EARLIER_SPLIT;
  const title = isEarlier ? "Earlier confirmation" : splitLabel(split);
  return (
    <section className={styles.confirmation} aria-label={title}>
      <h2 className={styles.sectionTitle}>{title}</h2>
      <p className={styles.sectionLede}>{confirmationLede(columns, isEarlier)}</p>
      <details className={`disclosure ${styles.devDetails}`}>
        <summary>Technical details</summary>
        <p className="meta">{confirmationCode(columns)}</p>
      </details>
      <Targets columns={columns} />
      <Worse lines={[...otherWeakResults(columns), ...(development ? [development] : [])]} />
      <details className={`disclosure ${styles.devDetails}`}>
        <summary>Every number on this set, with charts, sources and notes</summary>
        <ResultSection caption={LATER_CAPTION} columns={columns} />
      </details>
    </section>
  );
}

function ScopeKey() {
  return (
    <div className={styles.scope}>
      <span>{SCOPE}</span>
      <span className={styles.scopeKey}>
        <span className={styles.whisker} aria-hidden />
        <span>
          The thin line on a bar shows the likely range of the true rate. It treats values as
          independent, but many come from the same set of quotes and the same layout.{" "}
          <span className={styles.few}>†</span> Fewer than {FEW_CASES} cases: weak evidence either
          way, so 0 of 5 does not show a rate of zero.
        </span>
      </span>
    </div>
  );
}

interface SectionProps {
  title?: string;
  caption: string;
  columns: ResultColumn[];
}

function Worse({ lines }: { lines: string[] }) {
  if (lines.length === 0) return null;
  return (
    <div className={styles.worse} role="note">
      <h3 className="eyebrow">Other weak results, worst first</h3>
      <ul>
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  );
}

function ResultSection({ title, caption, columns }: SectionProps) {
  return (
    <section className={styles.resultSection} aria-label={title ?? "Results"}>
      {title && <h2 className={styles.sectionTitle}>{title}</h2>}
      <Headline columns={columns} caption={caption} />
      <div className={styles.twoUp}>
        <CheckMatrices columns={columns} />
        <AgentOutcomes columns={columns} />
      </div>
      <Findings columns={columns} />
      <div className={styles.inWords}>
        <h3 className="eyebrow">In plain words</h3>
        {columns.map((column) => (
          <p key={column.key} className={styles.overviewParagraph}>
            {overviewParagraph(column.runs, setName(column))}
          </p>
        ))}
      </div>
      <Provenance columns={columns} />
    </section>
  );
}

function PanelHead({ title, text }: { title: string; text: string }) {
  return (
    <div className={styles.panelHead}>
      <h2>{title}</h2>
      <p className="meta">{text}</p>
    </div>
  );
}

function CheckMatrices({ columns }: { columns: ResultColumn[] }) {
  return (
    <section className={styles.panel} aria-label="What the checks did">
      <PanelHead
        title="What the checks did with the values the model read"
        text="Every value the model read from the documents, right or wrong, and what the checks did with it."
      />
      <div className={styles.splitGrid}>
        {columns.map(({ key, label, runs }) => {
          const natural = baselineOf(runs.baseline)?.natural;
          return (
            <figure key={key} className={styles.splitFigure}>
              <figcaption>{label}</figcaption>
              {natural ? (
                <OutcomeMatrix
                  right={natural.right}
                  wrong={natural.wrong}
                  rightSentToReview={natural.B2.right_rejected.count}
                  wrongAccepted={natural.B2.wrong_accepted.count}
                />
              ) : (
                <p className="meta">Not measured on this set.</p>
              )}
            </figure>
          );
        })}
      </div>
    </section>
  );
}

function AgentOutcomes({ columns }: { columns: ResultColumn[] }) {
  return (
    <section className={styles.panel} aria-label="How investigations ended">
      <PanelHead
        title="How investigations ended"
        text="Each case had a known answer. Wrong answers are grouped by kind. A wrong fix that passed every check is the most dangerous, because a reviewer could approve it in one click."
      />
      <div className={styles.splitStack}>
        {columns.map(({ key, label, runs }) =>
          runs.investigation ? (
            <figure key={key} className={styles.splitFigure}>
              <figcaption>{label}</figcaption>
              <InvestigationOutcomes run={runs.investigation} />
            </figure>
          ) : null,
        )}
      </div>
    </section>
  );
}

/** One row per headline metric, one column per result; each group names the run it came from. */
function Headline({ columns, caption }: { columns: ResultColumn[]; caption: string }) {
  const groups = [...new Set(HEADLINE_ROWS.map((row) => row.group))];
  return (
    <section className={`frame ${styles.headline}`} aria-label="Headline results">
      <p className={styles.headlineCaption}>{caption}</p>
      <table className={styles.headlineTable}>
        <thead>
          <tr>
            <th scope="col" className={styles.metricHead}>
              <span className="sr-only">Metric</span>
            </th>
            {columns.map(({ key, label, runs }) => (
              <th key={key} scope="col">
                <span className={styles.splitName}>{label}</span>
                <span className={styles.splitMeta}>
                  {packetCount(runs) ? `${packetCount(runs)} quote sets` : "Quote sets not stored"}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        {groups.map((group) => (
          <tbody key={group}>
            <tr className={styles.groupRow}>
              <th scope="rowgroup" className="eyebrow">
                {group}
              </th>
              {columns.map(({ key, runs }) => (
                <td key={key}>
                  <RunLabel group={group} run={groupRun(group, runs)} />
                </td>
              ))}
            </tr>
            {HEADLINE_ROWS.filter(
              (row) => row.group === group && columns.some(({ runs }) => row.ratio(runs)),
            ).map((row) => (
              <tr key={row.label}>
                <th scope="row" className={styles.metricCell}>
                  <span className={styles.metricLabel}>{row.label}</span>
                  <span className={styles.metricHint}>{row.hint}</span>
                </th>
                {columns.map(({ key, runs }) => {
                  const ratio = row.ratio(runs);
                  const detail = ratio && row.detail?.(runs);
                  return (
                    <td key={key} className={styles.rateCell}>
                      {ratio ? (
                        <span className={styles.rateLine}>
                          <RateBar ratio={ratio} tone={row.tone(ratio)} />
                          {ratio.of < FEW_CASES && (
                            <span className={styles.few} title={`Fewer than ${FEW_CASES} cases`}>
                              †
                            </span>
                          )}
                        </span>
                      ) : (
                        <span className="meta">Not measured</span>
                      )}
                      {detail && <span className={styles.rateDetail}>{detail}</span>}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        ))}
        <tbody>
          <tr className={styles.groupRow}>
            <th scope="rowgroup" colSpan={columns.length + 1} className="eyebrow">
              Cost and time
            </th>
          </tr>
          {COST_FACTS.map((fact) => (
            <tr key={fact.label}>
              <th scope="row" className={styles.metricCell}>
                <span className={styles.metricLabel}>{fact.label}</span>
              </th>
              {columns.map(({ key, runs }) => (
                <td key={key} className="num">
                  {fact.value(runs) ?? <span className="meta">Not measured</span>}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** Date and commit of the run behind a group, with a marker that links to its corrections and notes. */
function RunLabel({ group, run }: { group: HeadlineGroup; run?: EvalRun }) {
  if (!run) return <span className="meta">No run</span>;
  const notes = run.annotations?.filter((note) => note.kind !== "cause").length ?? 0;
  return (
    <span className={styles.runLabel}>
      <span className="meta">
        {formatDateTime(run.created_at)} · commit {shortCommit(run.commit)}
      </span>
      {notes > 0 && (
        <a
          className={styles.caveat}
          href={`#run-${run.id}`}
          aria-label={`${notes} ${notes === 1 ? "note" : "notes"} on the ${group} run`}
        >
          {notes} {notes === 1 ? "note" : "notes"}
        </a>
      )}
    </span>
  );
}

/** What was learned after each run, kept beside the numbers it explains. */
function Findings({ columns }: { columns: ResultColumn[] }) {
  const causes = columns.flatMap(({ key, label, runs }) =>
    [runs.baseline, runs.investigation].flatMap(
      (run) =>
        run?.annotations
          ?.filter((annotation) => annotation.kind === "cause")
          .map((annotation) => ({ key, label, run, annotation })) ?? [],
    ),
  );
  if (causes.length === 0) return null;
  return (
    <section className={styles.findings} aria-label="Found after the runs">
      <h2>Notes added after the runs</h2>
      <ul>
        {causes.map(({ key, label, run, annotation }) => (
          <li key={`${key}:${run.id}:${annotation.created_at}`}>
            <span className={styles.findingSplit}>{label}</span>
            <p>{annotation.text}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Every run behind the numbers above, with corrections and notes added later. */
function Provenance({ columns }: { columns: ResultColumn[] }) {
  return (
    <section className={styles.provenance} aria-label="Where these numbers come from">
      <h3 className="eyebrow">Where these numbers come from</h3>
      <div className={styles.provenanceGrid}>
        {columns.map(({ key, label, runs }) => (
          <ul key={key}>
            {(
              [
                ["The checks", runs.baseline],
                ["Investigation agent", runs.investigation],
              ] as const
            ).map(([what, run]) =>
              run ? (
                <li key={run.id} id={`run-${run.id}`}>
                  <section className={styles.provenanceItem} aria-label={what}>
                    <span className={styles.provenanceWhat}>
                      {what}, {label}
                    </span>
                    <span className="meta">
                      {provenance(run, key === run.data_split ? "" : `${label} run`)}
                    </span>
                    <Annotations
                      annotations={run.annotations?.filter((note) => note.kind !== "cause")}
                    />
                  </section>
                </li>
              ) : null,
            )}
          </ul>
        ))}
      </div>
    </section>
  );
}

/** Rechecks exist and say so here, with their numbers, but stay apart from the frozen results. */
function Rechecks({ runs }: { runs: EvalRun[] }) {
  const rechecks = runs.filter((run) => isRecheck(run) && run.kind === "investigation");
  if (rechecks.length === 0) return null;
  return (
    <section className={styles.recheckNote} aria-label="Development rechecks">
      <h3 className="eyebrow">Cases run again during development</h3>
      <p className="meta">
        Some cases from sets we had already seen were run again after code changes. They cannot
        confirm anything, so they are kept out of the results above.
      </p>
      <ul>
        {rechecks.map((run) => {
          const summary = investigationOf(run);
          return (
            <li key={run.id}>
              <span>{splitLabel(run.data_split)}</span>
              {summary && <span className="num">{answersHeadline(summary)}</span>}
              <span className="meta">Run on {formatDateTime(run.created_at)}.</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const MODE_WORDS = {
  checks: "Running today's checks again on the stored wrong value (free)",
  extract: "Reading the document again with the model (paid)",
} as const;

function tallyText({ replayed, failed }: ModeTally, scenarios: number): string {
  if (replayed === 0) return "not tried yet.";
  const unrun = scenarios - replayed;
  return `${failed} of ${replayed} failed the last time${unrun > 0 ? `, and ${unrun} not tried yet` : ""}.`;
}

/** The regression scenarios in one line, each replay mode on its own, linked to their tab. */
function RegressionLine() {
  const regressions = useRegressions();
  const groups = groupScenarios(regressions.data ?? []);
  if (groups.length === 0) return null;
  const cases = groups.reduce((sum, group) => sum + group.cases.length, 0);
  const tally = scenarioTally(groups);
  return (
    <div className={styles.regressionLine}>
      <span className={styles.metricLabel}>Regression cases</span>
      <span>
        An amount corrected within its own document is saved as a test, so the same mistake can be
        checked again later. There {groups.length === 1 ? "is" : "are"} {groups.length}{" "}
        {groups.length === 1 ? "mistake" : "different mistakes"} saved ({cases}{" "}
        {cases === 1 ? "case" : "cases"}).
      </span>
      <ul className={styles.modeTally}>
        {(["checks", "extract"] as const).map((mode) => (
          <li key={mode}>
            {MODE_WORDS[mode]}: {tallyText(tally[mode], groups.length)}
          </li>
        ))}
      </ul>
      <Link to="/evaluate?tab=regressions">Open the cases</Link>
    </div>
  );
}
