import {
  CircleCheck,
  CircleX,
  Minus,
  ShieldCheck,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import { STATUS_LABELS, type DisplayStatus } from "../lib/labels";
import styles from "./StatusMark.module.css";

export const STATUS_ICONS: Record<DisplayStatus, LucideIcon> = {
  verified: CircleCheck,
  discrepancy: CircleX,
  needs_review: TriangleAlert,
  missing: Minus,
  approved: ShieldCheck,
};

interface Props {
  status: DisplayStatus;
  showLabel?: boolean;
  /** Visible text in place of the status name, e.g. a count. */
  text?: string;
  /** A tinted pill rather than a bare icon and word. */
  pill?: boolean;
}

export function StatusMark({ status, showLabel = false, text, pill = false }: Props) {
  const Icon = STATUS_ICONS[status];
  return (
    <span className={`${styles.mark} ${styles[status]} ${pill ? styles.pill : ""}`}>
      <Icon size={14} strokeWidth={2} aria-hidden />
      <span className={showLabel || text ? undefined : "sr-only"}>
        {text ?? STATUS_LABELS[status]}
      </span>
    </span>
  );
}
