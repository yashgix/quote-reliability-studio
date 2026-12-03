import styles from "./Pin.module.css";

/** A numbered marker tying a step, a warning and a page line together; outlined for the questioned value's line. */
export function Pin({ n, questioned = false }: { n: number; questioned?: boolean }) {
  return (
    <span
      className={`num ${styles.pin} ${questioned ? styles.questioned : ""}`}
      aria-label={`evidence ${n}`}
    >
      {n}
    </span>
  );
}
