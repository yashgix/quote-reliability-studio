import type { ReactNode } from "react";
import { ORIGIN_LABELS } from "../lib/accounts";
import type { Origin } from "../api";
import styles from "./Tag.module.css";

export type Tone = "neutral" | "ok" | "bad" | "warn" | "accent" | "agent";

export function Tag({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`${styles.tag} ${styles[tone]}`}>{children}</span>;
}

/** Labels where an account or document came from; uploads are the normal case and need no tag. */
export function OriginTag({ origin }: { origin: Origin }) {
  return origin === "upload" ? null : <Tag>{ORIGIN_LABELS[origin]}</Tag>;
}
