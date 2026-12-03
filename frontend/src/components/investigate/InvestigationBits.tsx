import type { Binding, Investigation, Verdict } from "../../api";
import { REVIEW_LABELS, RUN_STATUS_LABELS, verdictLabel } from "../../lib/labels";
import { Tag, type Tone } from "../Tag";

const VERDICT_TONES: Record<Verdict, Tone> = {
  confirmed_error: "bad",
  no_error: "ok",
  insufficient_evidence: "neutral",
};

/** A finding that may not answer the complaint says so wherever its verdict is shown. */
const SHIFTED: Partial<Record<Binding, string>> = {
  restated: ", on a different value",
  mismatched: ", the complaint may mean another value",
};

/** Only a reviewer's approval gives a finding its verdict colour; before that it is the agent's claim. */
export function StateChip({ investigation }: { investigation: Investigation }) {
  const { status, verdict, review } = investigation;
  if (status === "done" && verdict) {
    const tone =
      review === "approved" ? VERDICT_TONES[verdict] : review === "pending" ? "agent" : "neutral";
    const shifted = investigation.binding ? (SHIFTED[investigation.binding] ?? "") : "";
    return <Tag tone={tone}>{`${verdictLabel(verdict, review)}${shifted}`}</Tag>;
  }
  const tone: Tone = status === "running" ? "accent" : status === "failed" ? "bad" : "warn";
  return <Tag tone={tone}>{RUN_STATUS_LABELS[status]}</Tag>;
}

export function ReviewState({ investigation }: { investigation: Investigation }) {
  if (investigation.status !== "done") return <span className="muted">{"—"}</span>;
  if (investigation.review === "pending") {
    return <span className="muted">{REVIEW_LABELS.pending}</span>;
  }
  return <span>{REVIEW_LABELS[investigation.review]}</span>;
}
