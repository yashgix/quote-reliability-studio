import type { ReactNode } from "react";
import { describeError } from "../lib/errors";
import styles from "./Feedback.module.css";

export function SkeletonRows({ rows = 4 }: { rows?: number }) {
  return (
    <div className={styles.skeleton} aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className={styles.skeletonRow} />
      ))}
    </div>
  );
}

export function ProgressLine({ label }: { label: string }) {
  return (
    <div className={styles.progress} role="status">
      <div className={styles.track}>
        <div className={styles.bar} />
      </div>
      <span className="muted">{label}</span>
    </div>
  );
}

export function EmptyState({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className={styles.empty}>
      <p>{children}</p>
      {action}
    </div>
  );
}

export function ErrorNotice({ error, title }: { error: unknown; title?: string }) {
  const problem = describeError(error);
  return (
    <div className={styles.error} role="alert">
      <strong>{title ?? problem.message}</strong>
      {title && <span>{problem.message}</span>}
      {problem.next && <span className="muted">{problem.next}</span>}
    </div>
  );
}

export function Notice({ tone, children }: { tone: "warn" | "bad"; children: ReactNode }) {
  return (
    <div className={`${styles.notice} ${styles[tone]}`}>
      <span>{children}</span>
    </div>
  );
}
