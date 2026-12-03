import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, CheckCircle2, Loader2, ScanLine } from "lucide-react";
import { useEffect, useState } from "react";
import { api, type Account, type ExtractionRun, type ModelInfo } from "../../api";
import {
  formatDateTime,
  formatMs,
  formatUsd,
  readableDetail,
  secondsSince,
} from "../../lib/format";
import { valuesRun } from "../../lib/extraction";
import {
  defaultModel,
  keys,
  modelLabel,
  useAccountRuns,
  useHealth,
  useRun,
} from "../../lib/queries";
import { useNow } from "../../lib/useNow";
import { finishedLabel, useSeenRunning } from "../../lib/useSeenRunning";
import { ErrorNotice, ProgressLine } from "../Feedback";
import { Tag } from "../Tag";
import styles from "./ExtractionBar.module.css";

/** Starts and tracks an extraction run; the account and its values refresh when it ends. */
function useExtraction(account: Account, model: string | undefined) {
  const queryClient = useQueryClient();
  const start = useMutation({ mutationFn: () => api.extract(account.id, model) });
  const latest = account.latest_run;
  const trackedId = start.data?.id ?? (latest?.status === "running" ? latest.id : undefined);
  const tracked = useRun(trackedId);
  const finishedStatus = tracked.data?.status === "running" ? undefined : tracked.data?.status;

  useEffect(() => {
    if (!finishedStatus) return;
    for (const queryKey of [
      keys.account(account.id),
      keys.values(account.id),
      keys.accountRuns(account.id),
      keys.accounts,
      keys.health,
    ]) {
      void queryClient.invalidateQueries({ queryKey });
    }
  }, [finishedStatus, account.id, queryClient]);

  return { start, run: tracked.data ?? start.data ?? latest };
}

function disabledReason(account: Account, running: boolean): string | undefined {
  if (running) return "An extraction is running. Run again when it has finished.";
  if (account.documents.length === 0) return "Add the client's quote PDFs first.";
  if (!account.documents.some((document) => document.text_ok)) {
    return "None of these PDFs has a text layer, so there is nothing to read.";
  }
  return undefined;
}

const STATES = {
  running: { word: "Running", Icon: Loader2, tone: "running" },
  failed: { word: "Failed", Icon: AlertCircle, tone: "failed" },
  done: { word: "Done", Icon: CheckCircle2, tone: "done" },
  none: { word: "Not extracted", Icon: ScanLine, tone: "none" },
} as const;

export function ExtractionBar({ account }: { account: Account }) {
  const health = useHealth();
  const [chosenModel, setChosenModel] = useState<string>();
  const models = health.data?.models;
  const model = chosenModel ?? defaultModel(models, "extraction");
  const { start, run } = useExtraction(account, model);
  const running = run?.status === "running";
  const why = disabledReason(account, running);
  const state = STATES[run?.status ?? "none"];
  const previous = valuesRun(account);
  const seenRunning = useSeenRunning(running);

  return (
    <section className={styles.bar} aria-label="Extraction">
      <div className={styles.line}>
        <span className={`${styles.state} ${styles[state.tone]}`}>
          <state.Icon size={14} aria-hidden className={running ? styles.spin : undefined} />
          {state.word}
        </span>
        <div className={styles.summary}>
          {run?.status === "done" && (
            <RunFacts run={run} label={modelLabel(models, run.model)} seenRunning={seenRunning} />
          )}
          {run?.status === "failed" && (
            <span className={styles.failed}>
              Last extraction failed: {run.error ?? "no reason was given"}
            </span>
          )}
          {!run && (
            <span className="meta">
              The model reads every option, field and cited line from the PDFs. The checks run right
              after.
            </span>
          )}
        </div>
        <Settings
          models={models}
          model={model}
          promptVersion={run?.prompt_version}
          onModel={setChosenModel}
        />
        <button
          type="button"
          className={`btn ${run ? "" : "primary"}`}
          disabled={running || start.isPending || !!why || !model}
          onClick={() => start.mutate()}
        >
          {run ? "Run extraction again" : "Run extraction"}
        </button>
      </div>
      {running && <Running run={run} label={modelLabel(models, run.model)} />}
      {run && run.status !== "done" && previous && (
        <p className={`meta ${styles.note}`}>
          Showing values from run <span className="num">{previous.id}</span> (
          {formatDateTime(previous.finished_at ?? previous.started_at)}),{" "}
          {running ? "until it finishes." : "the last one that finished."}
        </p>
      )}
      {why && <p className="why">{why}</p>}
      {start.isError && <ErrorNotice error={start.error} title="Extraction did not start" />}
      <RunHistory accountId={account.id} models={models} />
    </section>
  );
}

interface RunFactsProps {
  run: ExtractionRun;
  label: string;
  seenRunning: boolean;
}

function RunFacts({ run, label, seenRunning }: RunFactsProps) {
  const when = run.finished_at
    ? `${finishedLabel(seenRunning)}, finished ${formatDateTime(run.finished_at)}`
    : `${finishedLabel(seenRunning)}, started ${formatDateTime(run.started_at)}`;
  const took = run.latency_ms != null ? `took ${formatMs(run.latency_ms)} and ` : "";
  return (
    <span className={styles.facts}>
      <span className="num">
        {when}. Read by {label}. It {took}cost {formatUsd(run.cost_usd)}.
      </span>
      {run.recorded && <Tag>Loaded from a stored run</Tag>}
    </span>
  );
}

function Running({ run, label }: { run: ExtractionRun; label: string }) {
  const now = useNow(true);
  return (
    <ProgressLine
      label={`Extracting with ${label}, started ${formatDateTime(run.started_at)}, ${secondsSince(run.started_at, now)} s so far`}
    />
  );
}

const RUN_WORDS: Record<ExtractionRun["status"], string> = {
  done: "finished",
  failed: "failed",
  running: "is running",
};

/** Hidden when the API has no history endpoint or no run yet. */
function RunHistory({ accountId, models }: { accountId: number; models: ModelInfo[] | undefined }) {
  const runs = useAccountRuns(accountId);
  if (!runs.data?.length) return null;
  return (
    <details className={`disclosure ${styles.history}`}>
      <summary>Extraction history ({runs.data.length})</summary>
      <ul className={styles.runs}>
        {runs.data.map((run) => (
          <li key={run.id} className="num">
            Run {run.id} {RUN_WORDS[run.status]}. {modelLabel(models, run.model)}, started{" "}
            {formatDateTime(run.started_at)}.
            {run.latency_ms != null && ` It took ${formatMs(run.latency_ms)}.`} It cost{" "}
            {formatUsd(run.cost_usd)}.
            {run.error && <span className={styles.failed}> {readableDetail(run.error)}</span>}
          </li>
        ))}
      </ul>
    </details>
  );
}

interface SettingsProps {
  models: ModelInfo[] | undefined;
  model: string | undefined;
  promptVersion: string | undefined;
  onModel: (id: string) => void;
}

function Settings({ models, model, promptVersion, onModel }: SettingsProps) {
  return (
    <details className={`disclosure ${styles.settings}`}>
      <summary>Settings</summary>
      <div className={styles.settingsBody}>
        <label className={styles.field}>
          <span className="label">Model for the next run</span>
          <select
            className="input"
            value={model ?? ""}
            onChange={(event) => onModel(event.target.value)}
            disabled={!models}
          >
            {models?.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        {promptVersion && (
          <span className="meta">
            Prompt <code>{promptVersion}</code>
          </span>
        )}
      </div>
    </details>
  );
}
