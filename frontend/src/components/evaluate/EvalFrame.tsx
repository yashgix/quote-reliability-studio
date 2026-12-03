import type { ReactNode } from "react";
import type { EvalRun } from "../../api";
import { formatDateTime, shortCommit } from "../../lib/format";
import { runSplitLabel } from "../../lib/labels";
import { Tag } from "../Tag";
import { Annotations } from "./Annotations";
import styles from "./Evaluate.module.css";

interface Props {
  run: EvalRun;
  /** Method text that is not already in the notes, such as the selection rule. */
  method?: string;
  others: EvalRun[];
  othersLabel: string;
  onPick: (run: EvalRun) => void;
  children: ReactNode;
}

/** Every stored eval: where it came from, its content, then method and notes once, then other runs. */
export function EvalFrame({ run, method, others, othersLabel, onPick, children }: Props) {
  const notes = run.notes ?? "";
  const extraMethod = method && !notes.includes(method) ? method : undefined;
  return (
    <article className={styles.card}>
      <div className={styles.cardMeta}>
        <Tag tone={run.data_split === "heldout" ? "accent" : "neutral"}>{runSplitLabel(run)}</Tag>
        <span>{formatDateTime(run.created_at)}</span>
      </div>
      <Annotations annotations={run.annotations} />
      {children}
      <details className={`disclosure ${styles.method}`}>
        <summary>Method and technical details</summary>
        <p>
          Run name <code>{run.name}</code>, code version <code>{shortCommit(run.commit)}</code>.
        </p>
        {extraMethod && <p>{extraMethod}</p>}
        {notes && <p>{notes}</p>}
      </details>
      {others.length > 0 && (
        <div className={styles.earlier}>
          <span className="meta">{othersLabel}</span>
          <ul>
            {others.map((item) => (
              <li key={item.id}>
                <button type="button" className={styles.linkButton} onClick={() => onPick(item)}>
                  {formatDateTime(item.created_at)}, commit {shortCommit(item.commit)}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </article>
  );
}
