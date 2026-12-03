import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Bot } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import {
  api,
  type BindingCandidate,
  type Document,
  type InvestigationRequest,
  type ModelInfo,
  type Value,
} from "../api";
import { ErrorNotice } from "../components/Feedback";
import { BindingPicker, bindingCandidates } from "../components/investigate/BindingPicker";
import { AgentPromises } from "../components/investigate/AgentPromises";
import { ComplaintChoices } from "../components/investigate/ComplaintChoices";
import { PageHeader } from "../components/PageHeader";
import { StatusMark } from "../components/StatusMark";
import { accountKey, accountTitle } from "../lib/accounts";
import { buildColumns, readingOrder } from "../lib/comparison";
import { formatAmount } from "../lib/format";
import { displayStatus, FIELD_LABELS, isFlagged } from "../lib/labels";
import { defaultModel, keys, useAccount, useAccounts, useHealth, useValues } from "../lib/queries";
import { useRunCost } from "../lib/runCost";
import { useSelectedAccount } from "../lib/selectedAccount";
import styles from "./NewInvestigationRoute.module.css";

type Source = "value" | "complaint";
type Start = Omit<InvestigationRequest, "account_id" | "model">;

interface Binding {
  request: InvestigationRequest;
  candidates: BindingCandidate[];
}

function startBlocked(accountId: number | undefined, source: Source, ready: boolean) {
  if (accountId === undefined) return "Choose an account first.";
  if (ready) return undefined;
  return source === "value"
    ? "Choose a flagged value to investigate."
    : "Choose a complaint above, or type one.";
}

const perMillion = (model: ModelInfo) =>
  `$${model.input_usd_per_mtok} in / $${model.output_usd_per_mtok} out per million tokens`;

export function NewInvestigationRoute() {
  const [params] = useSearchParams();
  const remembered = useSelectedAccount();
  const [accountId, setAccountId] = useState(Number(params.get("account")) || remembered);
  const [source, setSource] = useState<Source>("value");
  const [valueId, setValueId] = useState(Number(params.get("value")) || undefined);
  const [complaint, setComplaint] = useState("");
  const [chosenModel, setChosenModel] = useState<string>();

  const accounts = useAccounts();
  const account = useAccount(accountId);
  const values = useValues(accountId);
  const health = useHealth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const models = health.data?.models;
  const model = chosenModel ?? defaultModel(models, "investigation");
  const modelInfo = models?.find((item) => item.id === model);
  const cost = useRunCost(model);
  const flagged = readingOrder(
    buildColumns(account.data?.documents ?? [], values.data ?? []),
  ).filter(isFlagged);

  // A 409 picker belongs to the exact request that got it, so a retry can never pick up a later account or model.
  const [binding, setBinding] = useState<Binding>();
  const start = useMutation({
    mutationFn: (body: InvestigationRequest) => api.investigate(body),
    onError: (error, request) => {
      const candidates = bindingCandidates(error);
      setBinding(candidates ? { request, candidates } : undefined);
    },
    onSuccess: (investigation) => {
      void queryClient.invalidateQueries({ queryKey: keys.investigations });
      navigate(`/investigate/${investigation.id}`);
    },
  });
  const begin = (request: Start) => {
    if (accountId !== undefined) start.mutate({ account_id: accountId, model, ...request });
  };
  const clearBinding = () => {
    setBinding(undefined);
    start.reset();
  };

  const ready = source === "value" ? valueId !== undefined : !!complaint.trim();
  const why = startBlocked(accountId, source, ready);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!ready || binding) return;
    begin(
      source === "value"
        ? { value_id: valueId }
        : { complaint: complaint.trim(), simulated: false },
    );
  };

  return (
    <>
      <PageHeader
        crumbs={[{ label: "Investigate", to: "/investigate" }]}
        title="New investigation"
        meta="Pick the account and what looks wrong. The agent reads the documents and comes back with a finding for you to decide on."
      />
      <div className={styles.layout}>
        <form className={styles.form} onSubmit={submit}>
          <Step n={1} title="Account">
            <select
              className="input"
              aria-label="Account"
              value={accountId ?? ""}
              disabled={start.isPending}
              onChange={(event) => {
                setAccountId(Number(event.target.value));
                setValueId(undefined);
                clearBinding();
              }}
            >
              <option value="" disabled>
                Choose an account
              </option>
              {accounts.data?.map((item) => (
                <option key={item.id} value={item.id}>
                  {accountTitle(item)}
                  {accountKey(item) ? ` (${accountKey(item)})` : ""}
                </option>
              ))}
            </select>
          </Step>

          <Step n={2} title="What looks wrong">
            <fieldset
              className={styles.sources}
              disabled={accountId === undefined || start.isPending}
            >
              <legend className="sr-only">Start from</legend>
              {(["value", "complaint"] as const).map((item) => (
                <label key={item} className={styles.source}>
                  <input
                    type="radio"
                    name="source"
                    value={item}
                    checked={source === item}
                    onChange={() => {
                      setSource(item);
                      clearBinding();
                    }}
                  />
                  {item === "value" ? "A flagged value" : "A complaint"}
                </label>
              ))}
            </fieldset>

            {source === "value" && (
              <FlaggedValues
                values={flagged}
                documents={account.data?.documents ?? []}
                chosen={valueId}
                empty={!!accountId && values.isSuccess && !flagged.length}
                onChoose={setValueId}
              />
            )}

            {source === "complaint" && accountId !== undefined && (
              <>
                <ComplaintChoices
                  accountId={accountId}
                  disabled={start.isPending}
                  onChoose={(text) => begin({ complaint: text, simulated: true })}
                />
                <label className={styles.field}>
                  <span className="label">Or type a complaint</span>
                  <textarea
                    className="input"
                    rows={3}
                    placeholder="e.g. The total on the Option B quote looks low. I think the fees are missing."
                    value={complaint}
                    onChange={(event) => {
                      setComplaint(event.target.value);
                      if (binding) clearBinding();
                    }}
                  />
                </label>
              </>
            )}
          </Step>

          <Step n={3} title="Start">
            {binding?.request.complaint && (
              <BindingPicker
                complaint={binding.request.complaint}
                candidates={binding.candidates}
                busy={start.isPending}
                onChoose={(chosen) => start.mutate({ ...binding.request, value_id: chosen })}
                onCancel={clearBinding}
              />
            )}
            {start.isError && !bindingCandidates(start.error) && (
              <ErrorNotice error={start.error} title="Investigation did not start" />
            )}
            {!binding && (
              <div className={styles.startRow}>
                <button
                  type="submit"
                  className="btn agent large"
                  disabled={!!why || start.isPending}
                >
                  <Bot size={16} aria-hidden />
                  {start.isPending ? "Starting…" : "Start investigation"}
                </button>
                <span className="why">
                  {why ??
                    `A new agent run is paid from the API budget: ${cost ?? "the cost is unknown"}.`}
                </span>
              </div>
            )}
            <details className={`disclosure ${styles.advanced}`}>
              <summary>Model</summary>
              <label className={styles.field}>
                <span className="label">Investigation model</span>
                <select
                  className="input"
                  value={model ?? ""}
                  disabled={!health.data}
                  onChange={(event) => setChosenModel(event.target.value)}
                >
                  {models?.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.label}
                      {option.selected_for.includes("investigation")
                        ? " (selected by the eval)"
                        : ""}
                    </option>
                  ))}
                </select>
                {modelInfo && <span className="meta">{perMillion(modelInfo)}</span>}
              </label>
            </details>
          </Step>
        </form>

        <AgentPromises limits={health.data?.agent} model={model} />
      </div>
    </>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <section className={styles.step}>
      <h2 className={styles.stepTitle}>
        <span className={styles.stepN}>{n}</span>
        {title}
      </h2>
      <div className={styles.stepBody}>{children}</div>
    </section>
  );
}

interface FlaggedProps {
  values: Value[];
  documents: Document[];
  chosen?: number;
  empty: boolean;
  onChoose: (id: number) => void;
}

/** Each flagged value as a choice with its field, option, amount, status and document. */
function FlaggedValues({ values, documents, chosen, empty, onChoose }: FlaggedProps) {
  if (empty) return <p className="muted">No flagged values in this account.</p>;
  if (values.length === 0)
    return <p className="muted">Choose an account to see its flagged values.</p>;
  return (
    <ul className={styles.values} aria-label="Flagged values">
      {values.map((value) => {
        const document = documents.find((candidate) => candidate.id === value.document_id);
        const amount = formatAmount(value.value_cents, value.value_text);
        return (
          <li key={value.id}>
            <label className={styles.value}>
              <input
                type="radio"
                name="value"
                value={value.id}
                aria-label={`${FIELD_LABELS[value.field]}, ${value.option_name}, ${amount ?? "empty"}`}
                checked={chosen === value.id}
                onChange={() => onChoose(value.id)}
              />
              <span className={styles.valueText}>
                <span className={styles.valueName}>
                  {FIELD_LABELS[value.field]} · {value.option_name}
                </span>
                <span className={styles.valueFile}>{document?.filename}</span>
                {value.investigation && (
                  <span className={styles.existing}>
                    Already investigated:{" "}
                    <Link to={`/investigate/${value.investigation.id}`}>
                      #{value.investigation.id}
                    </Link>
                    {value.investigation.review === "pending" && ", waiting for your decision"}
                  </span>
                )}
              </span>
              <span className={`num ${styles.valueAmount}`}>{amount ?? "Empty"}</span>
              <StatusMark status={displayStatus(value)} />
            </label>
          </li>
        );
      })}
    </ul>
  );
}
