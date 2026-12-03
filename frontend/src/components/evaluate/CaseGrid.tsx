import { caseOutcome, OUTCOME_LABELS } from "../../lib/outcomes";
import { words } from "../../lib/evalMetrics";
import styles from "./Evaluate.module.css";

/** One square per case, coloured by how it ended; hovering names the case and its verdicts. */
export function CaseGrid({ rows }: { rows: Record<string, unknown>[] }) {
  return (
    <ol className={styles.caseGrid}>
      {rows.map((row, index) => {
        const outcome = caseOutcome(row);
        const name = typeof row.case === "string" ? row.case : `Case ${index + 1}`;
        const detail = `${name}: ${OUTCOME_LABELS[outcome]}. Expected ${words(row.expected_verdict)}, got ${words(row.verdict)}.`;
        return (
          <li
            key={name}
            className={`${styles.caseSquare} ${styles[`case_${outcome}`]}`}
            title={detail}
          >
            <span className="sr-only">{detail}</span>
          </li>
        );
      })}
    </ol>
  );
}
