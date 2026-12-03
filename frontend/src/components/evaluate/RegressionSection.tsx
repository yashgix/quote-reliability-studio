import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { ArrowRight } from "lucide-react";
import { Link, useLocation } from "react-router";
import {
  api,
  type Account,
  type RegressionCase,
  type ReplayMode,
  type ReplayResult,
} from "../../api";
import { accountTitle } from "../../lib/accounts";
import { formatAmount, formatDateTime, formatUsd, readableDetail } from "../../lib/format";
import { FIELD_LABELS } from "../../lib/labels";
import { groupScenarios, summarizeMode, type ScenarioGroup } from "../../lib/regressions";
import { keys, useAccounts, useRegressions } from "../../lib/queries";
import { EmptyState, ErrorNotice, ProgressLine, SkeletonRows } from "../Feedback";
import { StatusMark } from "../StatusMark";
import styles from "./RegressionSection.module.css";

export function RegressionSection() {
  const regressions = useRegressions();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const replay = useMutation({
    mutationFn: (mode: ReplayMode) => api.replay(mode),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.regressions }),
  });
  const cases = regressions.data ?? [];
  const scenarios = groupScenarios(cases).length;

  if (regressions.isPending) return <SkeletonRows />;
  if (regressions.isError) return <ErrorNotice error={regressions.error} />;
  if (cases.length === 0) {
    return (
      <EmptyState action={<Link to="/investigate">Go to Investigate</Link>}>
        No regression cases yet. Correcting an amount within its own document creates one.
      </EmptyState>
    );
  }

  const run = (mode: ReplayMode) => {
    setConfirming(false);
    replay.mutate(mode);
  };
  return (
    <section className={styles.section} aria-label="Regression cases">
      <div className={styles.toolbar}>
        <div className={styles.toolbarText}>
          <span className={styles.toolbarCount}>
            {scenarios} {scenarios === 1 ? "scenario" : "scenarios"}
            {scenarios !== cases.length && `, ${cases.length} cases`}
          </span>
          <span className="meta">
            An amount corrected within its own document is saved as a test case. &ldquo;Run the
            checks again&rdquo; runs today&apos;s checks on the original wrong value, which is free.
            &ldquo;Read again with the model&rdquo; reads the document again with today&apos;s model
            and instructions, which costs money.
          </span>
        </div>
        <button
          type="button"
          className="btn"
          disabled={replay.isPending}
          onClick={() => run("checks")}
        >
          Run the checks again
        </button>
        <button
          type="button"
          className="btn agent"
          disabled={replay.isPending}
          onClick={() => setConfirming(true)}
        >
          Read again with the model
        </button>
      </div>
      {confirming && (
        <ReExtractConfirm
          cases={cases}
          onRun={() => run("extract")}
          onCancel={() => setConfirming(false)}
        />
      )}
      {replay.isPending && (
        <ProgressLine
          label={
            replay.variables === "extract"
              ? "Reading the documents again with the model"
              : "Running the checks again"
          }
        />
      )}
      {replay.isError && <ErrorNotice error={replay.error} title="The test run did not finish" />}
      {replay.data && <ReplaySummary results={replay.data} />}
      <CaseTable cases={cases} />
    </section>
  );
}

function estimate(cases: RegressionCase[], accounts: Account[]) {
  const accountIds = [...new Set(cases.map((item) => item.account_id))];
  const costs = accountIds.map(
    (id) => accounts.find((account) => account.id === id)?.latest_run?.cost_usd,
  );
  const known = costs.filter((cost): cost is number => cost != null);
  return {
    accounts: accountIds.length,
    usd: known.reduce((sum, cost) => sum + cost, 0),
    unknown: costs.length - known.length,
  };
}

interface ConfirmProps {
  cases: RegressionCase[];
  onRun: () => void;
  onCancel: () => void;
}

function ReExtractConfirm({ cases, onRun, onCancel }: ConfirmProps) {
  const accounts = useAccounts();
  const cost = estimate(cases, accounts.data ?? []);
  return (
    <div className={styles.confirm} role="dialog" aria-label="Confirm reading the documents again">
      <p>
        This runs the model again on the documents behind {cases.length}{" "}
        {cases.length === 1 ? "case" : "cases"} in {cost.accounts}{" "}
        {cost.accounts === 1 ? "account" : "accounts"}. Estimated cost about{" "}
        <strong className="num">{formatUsd(cost.usd)}</strong>, based on the last extraction of each
        account.
      </p>
      {cost.unknown > 0 && (
        <p className="muted">
          {cost.unknown} {cost.unknown === 1 ? "account has" : "accounts have"} no past cost, so the
          real cost may be higher.
        </p>
      )}
      <div className={styles.toolbar}>
        <button type="button" className="btn primary" onClick={onRun} disabled={accounts.isPending}>
          Read them again, about {formatUsd(cost.usd)}
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function ReplaySummary({ results }: { results: ReplayResult[] }) {
  const passed = results.filter((result) => result.passed).length;
  const cost = results.reduce((sum, result) => sum + result.cost_usd, 0);
  const mode =
    results[0]?.mode === "extract" ? "Reading again with the model" : "Running the checks again";
  return (
    <p className={styles.replaySummary}>
      {mode}:{" "}
      <span className="num">
        {passed} of {results.length}
      </span>{" "}
      passed. Cost <span className="num">{formatUsd(cost)}</span>.
    </p>
  );
}

const MODE_LABELS = {
  checks: "Running the checks again",
  extract: "Reading the document again",
} as const;
const MODE_NOUNS = { checks: "runs of the checks", extract: "new readings" } as const;

function Verdict({ passed }: { passed: boolean }) {
  return (
    <span className={`${styles.verdict} ${passed ? styles.passed : styles.failed}`}>
      <StatusMark
        status={passed ? "verified" : "discrepancy"}
        text={passed ? "Passed" : "Failed"}
      />
    </span>
  );
}

function ReplayMeta({ result }: { result: ReplayResult }) {
  return (
    <span className={styles.meta}>
      {formatDateTime(result.at)}
      {result.mode === "extract" && (
        <>
          , cost <span className="num">{formatUsd(result.cost_usd)}</span>
        </>
      )}
    </span>
  );
}

function ModeLine({ group, mode }: { group: ScenarioGroup; mode: ReplayMode }) {
  const { latest, earlier, earlierFailed } = summarizeMode(group.replays, mode);
  return (
    <div className={styles.replay}>
      <h4 className={styles.replayLabel}>{MODE_LABELS[mode]}</h4>
      {latest ? (
        <>
          <span>
            <Verdict passed={latest.passed} /> <ReplayMeta result={latest} />
          </span>
          <span className={styles.detail}>{readableDetail(latest.detail)}</span>
          {earlierFailed > 0 && (
            <span className={styles.earlierFailure}>
              Failed <span className="num">{earlierFailed}</span> of{" "}
              <span className="num">{earlier}</span> earlier {MODE_NOUNS[mode]}
            </span>
          )}
        </>
      ) : (
        <span className="muted">Not tested again yet</span>
      )}
    </div>
  );
}

function History({ group }: { group: ScenarioGroup }) {
  return (
    <details className={styles.history}>
      <summary>
        Every time it was tested again
        {group.historyComplete && (
          <>
            {" "}
            (<span className="num">{group.replays.length}</span>)
          </>
        )}
      </summary>
      {!group.historyComplete && (
        <p className={styles.meta}>
          Older test runs were not returned, so only the latest result is listed.
        </p>
      )}
      <ul className={styles.historyList}>
        {group.replays.map((result, index) => (
          <li key={result.id ?? index} className={styles.historyItem}>
            <span className={styles.historyHead}>
              <Verdict passed={result.passed} />
              <span>{MODE_LABELS[result.mode]}</span>
              <span className={styles.meta}>Case #{result.case_id}</span>
              <ReplayMeta result={result} />
            </span>
            <span className={styles.detail}>{readableDetail(result.detail)}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

function CaseRow({ item }: { item: RegressionCase }) {
  return (
    <li id={`case-${item.id}`} className={styles.caseRow}>
      <span className="num">
        Case #{item.id}, {formatDateTime(item.created_at)}
      </span>
      {item.investigation_id != null ? (
        <Link to={`/investigate/${item.investigation_id}`}>
          From investigation #{item.investigation_id}
        </Link>
      ) : (
        <span>From a manual correction</span>
      )}
    </li>
  );
}

function ScenarioItem({ group, hash }: { group: ScenarioGroup; hash: string }) {
  const accounts = useAccounts();
  const { first } = group;
  const account = accounts.data?.find((candidate) => candidate.id === first.account_id);
  const before =
    first.original && formatAmount(first.original.value_cents, first.original.value_text);
  const targeted = group.cases.some((item) => hash === `#case-${item.id}`);
  return (
    <li className={`${styles.group} ${targeted ? styles.targeted : ""}`}>
      <div className={styles.head}>
        <span className={styles.title}>{first.title}</span>
        <span className={styles.meta}>
          {account ? `${accountTitle(account)}, ` : ""}
          {FIELD_LABELS[first.field]}, {first.option_name}
          {group.cases.length > 1 && (
            <>
              {" · "}
              <strong className="num">{group.cases.length} cases</strong>
            </>
          )}
        </span>
        <div className={`${styles.change} num`}>
          {before && (
            <>
              <span className={styles.before}>{before}</span>
              <ArrowRight size={14} aria-hidden />
            </>
          )}
          <span className={styles.after}>
            {first.expected_cents === null ? "No value" : formatAmount(first.expected_cents)}
          </span>
          {first.expected_page != null && (
            <span className={styles.meta}>expected on page {first.expected_page}</span>
          )}
        </div>
      </div>
      <div className={styles.replays}>
        <ModeLine group={group} mode="checks" />
        <ModeLine group={group} mode="extract" />
      </div>
      <ul className={styles.caseList}>
        {group.cases.map((item) => (
          <CaseRow key={item.id} item={item} />
        ))}
      </ul>
      <span className={styles.links}>
        <Link to={`/review/${first.account_id}`}>
          Open {account ? accountTitle(account) : "the account"} in Review
        </Link>
      </span>
      {group.replays.length > 0 && <History group={group} />}
    </li>
  );
}

function CaseTable({ cases }: { cases: RegressionCase[] }) {
  const { hash } = useLocation();
  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView({ block: "center" });
  }, [hash]);
  return (
    <ul className={styles.groups}>
      {groupScenarios(cases).map((group) => (
        <ScenarioItem key={group.key} group={group} hash={hash} />
      ))}
    </ul>
  );
}
