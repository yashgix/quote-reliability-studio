import { Bot } from "lucide-react";
import { useId, useState } from "react";
import { ApiError, type BindingCandidate } from "../../api";
import { formatAmount } from "../../lib/format";
import { FIELD_LABELS } from "../../lib/labels";
import { Tag } from "../Tag";
import styles from "./BindingPicker.module.css";

/** The candidates of a 409 "choose the value" answer, or undefined for any other error. */
export function bindingCandidates(error: unknown): BindingCandidate[] | undefined {
  if (!(error instanceof ApiError) || error.status !== 409) return undefined;
  const candidates = (error.body as { candidates?: unknown } | null)?.candidates;
  return Array.isArray(candidates) && candidates.length > 0
    ? (candidates as BindingCandidate[])
    : undefined;
}

interface Props {
  complaint: string;
  candidates: BindingCandidate[];
  busy: boolean;
  onChoose: (valueId: number) => void;
  onCancel: () => void;
}

export function BindingPicker({ complaint, candidates, busy, onChoose, onCancel }: Props) {
  const name = useId();
  const [chosen, setChosen] = useState<number>();
  return (
    <fieldset className={styles.picker}>
      <legend className={styles.legend}>Which value is the complaint about?</legend>
      <p className="meta">
        The complaint &ldquo;{complaint}&rdquo; could be about several values the model read. Choose
        the one it is about, and the agent will look only at that value.
      </p>
      <ul className={styles.list}>
        {candidates.map((item) => {
          const amount = formatAmount(item.value_cents, item.value_text ?? undefined) ?? "Empty";
          const label = `${FIELD_LABELS[item.field]}, ${item.option_name}, ${amount}, ${item.filename}${item.page != null ? `, page ${item.page}` : ""}${item.superseded ? ", superseded version" : ""}`;
          return (
            <li key={item.value_id}>
              <label className={styles.candidate}>
                <input
                  type="radio"
                  name={name}
                  aria-label={label}
                  checked={chosen === item.value_id}
                  onChange={() => setChosen(item.value_id)}
                />
                <span className={styles.text}>
                  <span className={styles.name}>
                    {FIELD_LABELS[item.field]} · {item.option_name}
                  </span>
                  <span className="meta">
                    {item.filename}
                    {item.page != null && <span className="num">, page {item.page}</span>}
                  </span>
                </span>
                <span className={`num ${styles.amount}`}>{amount}</span>
                {item.superseded && <Tag tone="warn">Superseded version</Tag>}
              </label>
            </li>
          );
        })}
      </ul>
      <div className={styles.actions}>
        <button
          type="button"
          className="btn agent"
          disabled={chosen === undefined || busy}
          onClick={() => chosen !== undefined && onChoose(chosen)}
        >
          <Bot size={16} aria-hidden />
          {busy ? "Starting…" : "Investigate this value"}
        </button>
        <button type="button" className="btn" disabled={busy} onClick={onCancel}>
          Back to the complaint
        </button>
      </div>
    </fieldset>
  );
}
