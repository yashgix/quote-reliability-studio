import { ArrowLeft, X } from "lucide-react";
import type { ReactNode } from "react";
import { useRestoreFocus } from "../lib/focus";
import { useEscape } from "../lib/useEscape";
import styles from "./SidePanel.module.css";

interface Props {
  label: string;
  onClose: () => void;
  /** Pinned at the top while the body scrolls; defaults to the label. */
  header?: ReactNode;
  headerActions?: ReactNode;
  /**
   * Docked panels sit beside the content on wide screens; below 1360 px they become a full-height view with a
   * back control. Undocked panels always slide over the content.
   */
  docked?: boolean;
  backLabel?: string;
  /** Pinned at the bottom, for the panel's actions. */
  footer?: ReactNode;
  children: ReactNode;
}

export function SidePanel({
  label,
  onClose,
  header,
  headerActions,
  docked = false,
  backLabel = "Back",
  footer,
  children,
}: Props) {
  useEscape(onClose);
  useRestoreFocus();
  return (
    <>
      {!docked && <div className={styles.scrim} onClick={onClose} />}
      <aside
        className={`${styles.panel} ${docked ? styles.docked : styles.floating}`}
        aria-label={label}
      >
        {docked && (
          <button type="button" className={`btn quiet ${styles.back}`} onClick={onClose}>
            <ArrowLeft size={16} aria-hidden />
            {backLabel}
          </button>
        )}
        <header className={styles.header}>
          <div className={styles.headerMain}>{header ?? <h2>{label}</h2>}</div>
          <div className={styles.headerActions}>
            {headerActions}
            <button
              type="button"
              className={`btn quiet ${styles.close}`}
              onClick={onClose}
              aria-label="Close panel"
            >
              <X size={16} aria-hidden />
            </button>
          </div>
        </header>
        <div className={styles.body}>{children}</div>
        {footer && <footer className={styles.footer}>{footer}</footer>}
      </aside>
    </>
  );
}
