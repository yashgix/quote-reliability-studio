import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router";
import { api, type Investigation, type Value } from "../api";
import { ErrorNotice, Notice, ProgressLine, SkeletonRows } from "../components/Feedback";
import { EvidenceSheets } from "../components/investigate/EvidenceSheets";
import { Finding } from "../components/investigate/Finding";
import styles from "../components/investigate/Investigation.module.css";
import { StateChip } from "../components/investigate/InvestigationBits";
import { Problem } from "../components/investigate/Problem";
import { ReviewBar } from "../components/investigate/ReviewBar";
import { Trace } from "../components/investigate/Trace";
import { pinEvidence, type Pinned } from "../lib/evidencePins";
import { formatDateTime, formatUsd, secondsSince } from "../lib/format";
import { headline, type InvestigationContext } from "../lib/investigationText";
import { isActive } from "../lib/labels";
import {
  keys,
  modelLabel,
  useAccount,
  useHealth,
  useInvestigation,
  useValues,
} from "../lib/queries";
import { useNow } from "../lib/useNow";
import { finishedLabel, useSeenRunning } from "../lib/useSeenRunning";

export function InvestigationRoute() {
  const investigation = useInvestigation(Number(useParams().investigationId));
  if (investigation.isPending) return <SkeletonRows rows={6} />;
  if (investigation.isError) {
    return (
      <div className={styles.missing}>
        <ErrorNotice error={investigation.error} title="Investigation not loaded" />
        <Link to="/investigate">Back to Investigate</Link>
      </div>
    );
  }
  return <InvestigationView key={investigation.data.id} investigation={investigation.data} />;
}

function correctionHref(investigation: Investigation, values: Value[] | undefined): string {
  const target =
    investigation.value_id ??
    values?.find(
      (value) =>
        value.field === investigation.proposed_field &&
        value.option_name === investigation.proposed_option &&
        value.document_id === investigation.evidence[0]?.document_id,
    )?.id;
  const base = `/review/${investigation.account_id}`;
  return target == null ? base : `${base}?value=${target}&mode=correct`;
}

/**
 * Reading order: the question, the answer with its amounts, the page lines it rests on, then the decision with
 * everything still uncertain beside it, and last the agent's path. Wide screens put the decision in a sticky column.
 */
function InvestigationView({ investigation }: { investigation: Investigation }) {
  const account = useAccount(investigation.account_id);
  const values = useValues(investigation.account_id);
  const documents = account.data?.documents ?? [];
  const active = isActive(investigation.status);
  const context: InvestigationContext = {
    investigation,
    value:
      investigation.subject ?? values.data?.find((value) => value.id === investigation.value_id),
    documents,
  };
  const pinned = pinEvidence(investigation.evidence, context.value?.evidence);
  const done = investigation.status === "done";

  return (
    <div className={styles.page}>
      <Problem
        context={context}
        account={account.data}
        crumbs={
          <nav className={styles.crumbs} aria-label="Breadcrumb">
            <Link to="/investigate">Investigate</Link>
            <span aria-hidden>/</span>
            <span>#{investigation.id}</span>
          </nav>
        }
        status={<RunStatus investigation={investigation} />}
      />
      <div className={styles.layout}>
        <div className={styles.answer}>
          {done ? <Finding context={context} pinned={pinned} /> : <Unfinished context={context} />}
        </div>
        <div className={styles.evidenceArea}>
          <EvidenceSheets pinned={pinned} documents={documents} />
        </div>
        {!active && (
          <aside className={styles.decisionColumn}>
            <ReviewBar
              context={context}
              account={account.data}
              pinned={pinned}
              correctionHref={correctionHref(investigation, values.data)}
            />
          </aside>
        )}
        <section id="agent-run" className={styles.run} aria-label="Agent run">
          <AgentPath investigation={investigation} documents={documents} pinned={pinned} />
        </section>
      </div>
    </div>
  );
}

/** Where the finding stands for the reviewer, then the run's model and time. A stored run never reads as live. */
function RunStatus({ investigation }: { investigation: Investigation }) {
  const health = useHealth();
  const active = isActive(investigation.status);
  const awaiting = investigation.status === "done" && investigation.review === "pending";
  const seenRunning = useSeenRunning(active);
  return (
    <>
      <StateChip investigation={investigation} />
      <span className={styles.stage}>
        {active
          ? "Live run"
          : awaiting
            ? "Agent finding, awaiting your decision"
            : investigation.review === "approved"
              ? "Approved by a reviewer"
              : investigation.review === "rejected"
                ? "Rejected by a reviewer"
                : "Ended without a finding"}
      </span>
      <span className="meta">
        {active ? "Started" : `${finishedLabel(seenRunning)}, started`}{" "}
        {formatDateTime(investigation.created_at)}. Run by{" "}
        {modelLabel(health.data?.models, investigation.model)}.
      </span>
      {active && <CancelRun investigation={investigation} />}
    </>
  );
}

/** A finding is not there yet, or will never come: say which and why. */
function Unfinished({ context }: { context: InvestigationContext }) {
  const { investigation } = context;
  return (
    <section className={styles.finding} aria-label="Finding">
      <h2 className={styles.headline}>{headline(context)}</h2>
      {isActive(investigation.status) && (
        <ProgressLine
          label={
            investigation.status === "cancelling"
              ? "Cancelling: the run stops before its next model call."
              : `Investigating, ${investigation.trace.length} steps so far`
          }
        />
      )}
      {investigation.status === "stopped" && (
        <Notice tone="warn">
          Stopped: {(investigation.stop_reason ?? "a limit was reached").replace(/\.$/, "")}. No
          finding was recorded.
        </Notice>
      )}
      {investigation.status === "failed" && (
        <Notice tone="bad">
          Failed: {investigation.error ?? "no reason was given"}. Start a new investigation to try
          again.
        </Notice>
      )}
    </section>
  );
}

function CancelRun({ investigation }: { investigation: Investigation }) {
  const queryClient = useQueryClient();
  const cancel = useMutation({
    mutationFn: () => api.cancel(investigation.id),
    onSuccess: (updated) => queryClient.setQueryData(keys.investigation(updated.id), updated),
  });
  const cancelling = investigation.status === "cancelling" || cancel.isPending;
  return (
    <>
      <button type="button" className="btn" disabled={cancelling} onClick={() => cancel.mutate()}>
        {cancelling ? "Cancelling" : "Cancel"}
      </button>
      {cancel.isError && <ErrorNotice error={cancel.error} title="Cancel did not go through" />}
    </>
  );
}

function useSeconds(investigation: Investigation): number {
  const now = useNow(isActive(investigation.status));
  return investigation.latency_ms != null
    ? Math.round(investigation.latency_ms / 100) / 10
    : secondsSince(investigation.created_at, now);
}

interface PathProps {
  investigation: Investigation;
  documents: InvestigationContext["documents"];
  pinned: Pinned[];
}

/** The run's numbers, the path step by step, and how much of the run's time the steps account for. */
function AgentPath({ investigation, documents, pinned }: PathProps) {
  const seconds = useSeconds(investigation);
  const active = isActive(investigation.status);
  const tools = investigation.trace.flatMap((step) => (step.tool ? [step.tool] : []));
  // The stored count leaves out submit_finding, as the agent's limit does.
  const submitted = tools.includes("submit_finding") ? "+ finding" : undefined;
  const stats: [string, string, string?][] = [
    ["Model turns", String(investigation.turns)],
    ["Tool calls", String(investigation.tool_calls), submitted],
    ["Time", `${seconds} s`],
    ["Cost", formatUsd(investigation.cost_usd)],
  ];
  const stepSeconds = investigation.trace.reduce((sum, step) => sum + step.ms, 0) / 1000;
  const unattributed = seconds - stepSeconds;
  return (
    <>
      <h2 className={styles.runTitle}>How the agent got there</h2>
      <dl className={styles.stats}>
        {stats.map(([label, value, note]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd className="num">
              {value}
              {note && <span className={styles.statNote}> {note}</span>}
            </dd>
          </div>
        ))}
      </dl>
      <Trace
        steps={investigation.trace}
        documents={documents}
        pinned={pinned}
        live={active}
        elapsed={Math.round(seconds)}
      />
      {!active && investigation.trace.length > 0 && unattributed > 0.5 && (
        <p className={styles.timing}>
          The steps account for {stepSeconds.toFixed(1)} s of the run&apos;s {seconds} s. The other{" "}
          {unattributed.toFixed(1)} s is not attributed to any step.
        </p>
      )}
    </>
  );
}
