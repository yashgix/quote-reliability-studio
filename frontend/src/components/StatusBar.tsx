import { STATUS_LABELS, type DisplayStatus } from "../lib/labels";
import { StatusMark } from "./StatusMark";
import styles from "./StatusBar.module.css";

const ORDER: DisplayStatus[] = ["approved", "verified", "needs_review", "discrepancy", "missing"];

const WORDS: Record<DisplayStatus, [string, string]> = {
  verified: ["value passed all checks", "values passed all checks"],
  needs_review: ["needs review", "need review"],
  discrepancy: ["failed a check", "failed a check"],
  missing: ["not found", "not found"],
  approved: ["approved by reviewer", "approved by reviewer"],
};

interface Props {
  counts: Record<DisplayStatus, number>;
  /** Show each count in words under the bar. */
  legend?: boolean;
}

/** Values of a set by status: a stacked bar, then the counts in words. */
export function StatusBar({ counts, legend = false }: Props) {
  const total = ORDER.reduce((sum, status) => sum + counts[status], 0);
  if (total === 0) return null;
  const shown = ORDER.filter((status) => counts[status] > 0);
  const summary = shown.map((status) => `${counts[status]} ${STATUS_LABELS[status]}`).join(", ");
  return (
    <div className={styles.wrap}>
      <div className={styles.bar} role="img" aria-label={`${total} values: ${summary}`}>
        {shown.map((status) => (
          <span
            key={status}
            className={`${styles.segment} ${styles[status]}`}
            style={{ flexGrow: counts[status] }}
          />
        ))}
      </div>
      {legend && (
        <ul className={styles.legend}>
          {shown.map((status) => {
            const n = counts[status];
            return (
              <li key={status}>
                <StatusMark status={status} text={`${n} ${WORDS[status][n === 1 ? 0 : 1]}`} />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
