import { readableDetail } from "../lib/format";
import { Check as CheckIcon, Minus, TriangleAlert, X } from "lucide-react";
import type { Check } from "../api";
import styles from "./ChecksList.module.css";

function outcome(check: Check) {
  if (check.passed === null) return { Icon: Minus, label: "Not applicable", tone: styles.na };
  if (check.passed) return { Icon: CheckIcon, label: "Passed", tone: styles.pass };
  if (check.severity === "review")
    return { Icon: TriangleAlert, label: "Needs review", tone: styles.review };
  return { Icon: X, label: "Failed", tone: styles.fail };
}

interface Props {
  checks: Check[];
  /** Show each check's machine name under its sentence. */
  showNames?: boolean;
}

export function ChecksList({ checks, showNames = false }: Props) {
  if (checks.length === 0) return <p className="muted">No checks ran on this value.</p>;
  return (
    <ul className={styles.list}>
      {checks.map((check) => {
        const { Icon, label, tone } = outcome(check);
        return (
          <li key={check.name} className={styles.item}>
            <span className={`${styles.icon} ${tone}`}>
              <Icon size={14} strokeWidth={2.25} aria-hidden />
              <span className="sr-only">{label}</span>
            </span>
            <span className={styles.body}>
              <span>{readableDetail(check.detail)}</span>
              {showNames && <span className={styles.name}>{check.name}</span>}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
