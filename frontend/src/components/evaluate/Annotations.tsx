import type { Annotation } from "../../api";
import styles from "./Evaluate.module.css";

const LABELS: Record<Annotation["kind"], string> = {
  correction: "Correction",
  cause: "Cause",
  note: "Note",
};

/** Notes added after a run, each labelled; corrections stand out because they change how to read it. */
export function Annotations({ annotations }: { annotations?: Annotation[] }) {
  if (!annotations?.length) return null;
  return (
    <ul className={styles.annotations}>
      {annotations.map((annotation) => (
        <li
          key={`${annotation.kind}:${annotation.created_at}:${annotation.text}`}
          className={annotation.kind === "correction" ? styles.correction : undefined}
        >
          <span className={styles.annotationLabel}>{LABELS[annotation.kind]}</span>{" "}
          {annotation.text}
        </li>
      ))}
    </ul>
  );
}
