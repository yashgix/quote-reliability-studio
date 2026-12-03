import { useId, type ReactNode } from "react";
import styles from "./Tooltip.module.css";

/** Shows `content` on hover or keyboard focus of the wrapped element; the text stays readable to screen readers. */
export function Tooltip({ content, children }: { content: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <span className={styles.wrap} aria-describedby={id}>
      {children}
      <span role="tooltip" id={id} className={styles.tip}>
        {content}
      </span>
    </span>
  );
}
