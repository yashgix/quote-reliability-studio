import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent, type ReactNode } from "react";
import { Bot } from "lucide-react";
import { Link, useNavigate } from "react-router";
import { api, type Value } from "../../api";
import { displayStatus } from "../../lib/labels";
import { isStaleConflict, staleness } from "../../lib/extraction";
import { defaultModel, keys, useAccount, useHealth } from "../../lib/queries";
import { useRunCost } from "../../lib/runCost";
import { ErrorNotice } from "../Feedback";
import { StaleValue } from "../StaleValue";
import styles from "./EvidencePanel.module.css";

/** Which decision the panel leads with, from what the checks said about the value. */
type Stance = "approve" | "correct" | "empty" | "decided";

function stance(value: Value): Stance {
  if (displayStatus(value) === "approved") return "decided";
  if (value.value_text == null && value.value_cents == null) return "empty";
  return value.status === "verified" ? "approve" : "correct";
}

const NOTES: Partial<Record<Stance, string>> = {
  empty: "There is no value to accept. Correct it from the page, or investigate.",
  decided: "A reviewer already decided this value. You can still correct it.",
};

interface Props {
  value: Value;
  accountId: number;
  /** Today's rules cannot tell whether the value's document is the current version: approval needs a reason. */
  versionUnclear?: boolean;
  onCorrect: () => void;
}

const UNCLEAR =
  "It is unclear whether this document is the current version of the quote, so approving needs a reason.";

export function ValueActions({ value, accountId, versionUnclear = false, onCorrect }: Props) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const health = useHealth();
  const [overriding, setOverriding] = useState(false);
  const account = useAccount(accountId);
  const closed = staleness(value, account.data);
  const stale = !!closed;
  const lead = stance(value);
  const model = defaultModel(health.data?.models, "investigation");
  const cost = useRunCost(model);

  const approve = useMutation({
    mutationFn: (note?: string) => api.decide(value.id, { action: "approved", note }),
    onSettled: (_data, error) => {
      if (!error) setOverriding(false);
      if (error && !isStaleConflict(error)) return;
      void queryClient.invalidateQueries({ queryKey: keys.values(accountId) });
      void queryClient.invalidateQueries({ queryKey: keys.account(accountId) });
    },
  });
  const investigate = useMutation({
    mutationFn: () =>
      api.investigate({
        account_id: accountId,
        value_id: value.id,
        model,
      }),
    onSuccess: (investigation) => {
      void queryClient.invalidateQueries({ queryKey: keys.investigations });
      navigate(`/investigate/${investigation.id}`);
    },
    onError: (error) => {
      if (!isStaleConflict(error)) return;
      void queryClient.invalidateQueries({ queryKey: keys.values(accountId) });
      void queryClient.invalidateQueries({ queryKey: keys.account(accountId) });
    },
  });

  if (overriding) {
    return (
      <AcceptAnyway
        question={
          lead === "approve"
            ? "Why approve this value although it is unclear which document is current?"
            : "Why accept this value although a check flagged it?"
        }
        pending={approve.isPending}
        error={approve.error}
        stale={closed && <StaleValue value={value} accountId={accountId} stale={closed} />}
        onAccept={(reason) => approve.mutate(reason)}
        onCancel={() => {
          approve.reset();
          setOverriding(false);
        }}
      />
    );
  }

  return (
    <div className={styles.actionsBlock}>
      {versionUnclear && lead !== "decided" && <p className={styles.versionWarning}>{UNCLEAR}</p>}
      <div className={styles.actions}>
        {lead === "approve" && (
          <button
            type="button"
            className="btn primary"
            disabled={approve.isPending || stale}
            onClick={() => (versionUnclear ? setOverriding(true) : approve.mutate(undefined))}
          >
            Approve value{versionUnclear && "…"}
          </button>
        )}
        <button
          type="button"
          className={`btn ${lead === "approve" ? "" : "primary"}`}
          disabled={stale}
          onClick={onCorrect}
        >
          Correct value
        </button>
        {lead === "correct" && (
          <button
            type="button"
            className="btn quiet"
            disabled={stale}
            onClick={() => setOverriding(true)}
          >
            Accept anyway{"…"}
          </button>
        )}
        <span className={styles.spacer} />
        {value.investigation ? (
          <Link className="btn agent" to={`/investigate/${value.investigation.id}`}>
            <Bot size={15} aria-hidden />
            Open investigation #{value.investigation.id}
          </Link>
        ) : (
          <button
            type="button"
            className="btn agent"
            disabled={investigate.isPending || stale}
            onClick={() => investigate.mutate()}
          >
            <Bot size={15} aria-hidden />
            {investigate.isPending ? "Starting…" : "Investigate this value"}
          </button>
        )}
      </div>
      {closed ? (
        <StaleValue value={value} accountId={accountId} stale={closed} />
      ) : (
        NOTES[lead] && <p className="why">{NOTES[lead]}</p>
      )}
      <p className={styles.costLine}>
        {value.investigation && (
          <button
            type="button"
            className={styles.linkButton}
            disabled={investigate.isPending || stale}
            onClick={() => investigate.mutate()}
          >
            Investigate again
          </button>
        )}
        {cost && <span>A new agent run costs money: {cost}.</span>}
      </p>
      {approve.isError && <ErrorNotice error={approve.error} title="Approval not saved" />}
      {investigate.isError && (
        <ErrorNotice error={investigate.error} title="Investigation did not start" />
      )}
    </div>
  );
}

interface OverrideProps {
  question: string;
  pending: boolean;
  error: Error | null;
  /** Why the value can no longer be decided, with the way to the current one. */
  stale?: ReactNode;
  onAccept: (reason: string) => void;
  onCancel: () => void;
}

/** Accepting a value its checks flagged is an override, so it needs a reason that is stored with the decision. */
function AcceptAnyway({ question, pending, error, stale, onAccept, onCancel }: OverrideProps) {
  const [reason, setReason] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (reason.trim() && !stale) onAccept(reason.trim());
  };
  return (
    <form className={styles.actionsBlock} onSubmit={submit}>
      <label className={styles.field}>
        <span className="label">{question}</span>
        <textarea
          className="input"
          rows={2}
          required
          autoFocus
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
      </label>
      {error && <ErrorNotice error={error} title="Not accepted" />}
      <div className={styles.actions}>
        <button
          type="submit"
          className="btn primary"
          disabled={!reason.trim() || !!stale || pending}
        >
          Accept with this reason
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
      </div>
      {stale ||
        (!reason.trim() && (
          <p className="why">A reason is required. It is saved with the decision.</p>
        ))}
    </form>
  );
}
