import { useSearchParams } from "react-router";
import type { EvalRun } from "../api";
import { Overview } from "../components/evaluate/Overview";
import { RegressionSection } from "../components/evaluate/RegressionSection";
import { EvalGroup, groupByName } from "../components/evaluate/EvalGroup";
import styles from "../components/evaluate/Evaluate.module.css";
import { EmptyState, ErrorNotice, SkeletonRows } from "../components/Feedback";
import { PageHeader } from "../components/PageHeader";
import { moveTab } from "../lib/focus";
import { isRecheck } from "../lib/labels";
import { useEvals } from "../lib/queries";

interface Tab {
  id: string;
  label: string;
  kind: EvalRun["kind"];
  empty: string;
}

const OVERVIEW = { id: "overview", label: "Overview" };

const TABS: Tab[] = [
  {
    id: "models",
    label: "Model comparison",
    kind: "model_comparison",
    empty:
      "Model comparison results will appear here. They show how accurate each model is, whether it cites its evidence, and its cost and speed on the development quotes. Run `make eval-models` to produce them with your own API key.",
  },
  {
    id: "baselines",
    label: "Simple rules compared",
    kind: "baseline",
    empty:
      "Baseline results will appear here. They show how many wrong values three versions of the checks let through, from the simplest (B0) to the full set (B2), on mistakes the model made and on test mistakes we planted. Run `make eval-dev` to produce them with your own API key.",
  },
  {
    id: "investigations",
    label: "Investigation reliability",
    kind: "investigation",
    empty:
      "Investigation results will appear here: correct verdicts, correct fixes, wrong fixes and abstentions. Run `make eval-dev` to produce them with your own API key.",
  },
  {
    id: "regressions",
    label: "Regression cases",
    kind: "replay",
    empty:
      "Regression cases appear here after an amount is corrected within its own document. Each one is a saved test of a past mistake, and you can run it again from this tab.",
  },
];

const ALL_TABS = [OVERVIEW, ...TABS];

export function EvaluateRoute() {
  const [params, setParams] = useSearchParams();
  const active = TABS.find((tab) => tab.id === params.get("tab"));
  const open = (id: string) => setParams({ tab: id });
  return (
    <>
      <PageHeader
        title="Evaluate"
        meta="Every number here comes from a stored test run. Each run shows which quotes it used, which version of the code it tested, and any notes added later. Bad results are shown first."
      />
      <div
        className={styles.tabs}
        role="tablist"
        aria-label="Results"
        onKeyDown={(event) => moveTab(event, (index) => open(ALL_TABS[index]?.id ?? OVERVIEW.id))}
      >
        {ALL_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            tabIndex={tab.id === (active?.id ?? OVERVIEW.id) ? 0 : -1}
            aria-selected={tab.id === (active?.id ?? OVERVIEW.id)}
            className={styles.tab}
            onClick={() => open(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" className={styles.tabPanel}>
        {active ? (
          <>
            {active.id === "regressions" && <RegressionSection />}
            <EvalList tab={active} />
          </>
        ) : (
          <Overview developmentTabs={TABS} onOpen={open} />
        )}
      </div>
    </>
  );
}

const RECHECK_NOTE =
  "Chosen cases from sets already seen, run again after code changes. They are development numbers: not comparable with the frozen held-out and fresh results, and not a confirmation.";

function EvalList({ tab }: { tab: Tab }) {
  const evals = useEvals();
  if (evals.isPending) return <SkeletonRows />;
  if (evals.isError) return <ErrorNotice error={evals.error} title="Results not loaded" />;
  const runs = evals.data.filter((run) => run.kind === tab.kind);
  if (runs.length === 0) {
    return tab.id === "regressions" ? null : <EmptyState>{withCode(tab.empty)}</EmptyState>;
  }
  const groups = groupByName(runs);
  const rechecks = groups.filter((group) => group[0] && isRecheck(group[0]));
  return (
    <div className={styles.runs}>
      {groups
        .filter((group) => !rechecks.includes(group))
        .map((group) => (
          <EvalGroup key={group[0]?.name} runs={group} />
        ))}
      {rechecks.length > 0 && (
        <section className={styles.rechecks} aria-label="Development rechecks">
          <h2>Development rechecks</h2>
          <p className="meta">{RECHECK_NOTE}</p>
          {rechecks.map((group) => (
            <EvalGroup key={group[0]?.name} runs={group} />
          ))}
        </section>
      )}
    </div>
  );
}

/** Renders `backticked` command names as code. */
function withCode(text: string) {
  return text.split("`").map((part, index) => (index % 2 ? <code key={index}>{part}</code> : part));
}
