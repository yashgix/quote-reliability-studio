import type { BindingCandidate, Check, Document, Investigation, Value } from "../api";
import { needsAttention } from "./attention";
import { formatAmount, parseCents } from "./format";
import { FIELD_LABELS } from "./labels";

export interface InvestigationContext {
  investigation: Investigation;
  /** The value that was questioned, when the investigation started from one. */
  value?: Value;
  documents: Document[];
}

const ARROW = "→";

const questioned = (value?: Value) =>
  value ? formatAmount(value.value_cents, value.value_text) : undefined;

export const proposed = (investigation: Investigation) =>
  formatAmount(
    investigation.proposed_cents ?? parseCents(investigation.proposed_value_text),
    investigation.proposed_value_text,
  );

const filename = (documents: Document[], id: number | undefined) =>
  documents.find((document) => document.id === id)?.filename;

/** Field, option, amount and document of the questioned value; a complaint when there is no value. */
export function investigationTitle({
  investigation,
  value,
  documents,
}: InvestigationContext): string {
  if (value) {
    return [
      FIELD_LABELS[value.field],
      value.option_name,
      questioned(value) ?? "left empty",
      filename(documents, value.document_id),
    ]
      .filter(Boolean)
      .join(" · ");
  }
  if (investigation.proposed_field) {
    const source = investigation.value_id != null ? "earlier extraction" : "complaint";
    return [FIELD_LABELS[investigation.proposed_field], investigation.proposed_option, source]
      .filter(Boolean)
      .join(" · ");
  }
  const text = investigation.complaint ?? "";
  return `Complaint: “${text.length > 80 ? `${text.slice(0, 77)}…` : text}”`;
}

/** The proposal points at another document than the questioned value, e.g. a newer version. */
function otherDocument({ investigation, value }: InvestigationContext): boolean {
  return (
    !!value &&
    investigation.proposed_document_id != null &&
    investigation.proposed_document_id !== value.document_id
  );
}

function errorKind(context: InvestigationContext): string {
  const agent = context.investigation.review !== "approved";
  if (!otherDocument(context)) return agent ? "Agent finds a wrong value" : "Wrong value extracted";
  const source = context.documents.find((document) => document.id === context.value?.document_id);
  if (source?.superseded_by != null) {
    return agent ? "Agent finds a superseded quote was used" : "Superseded quote used";
  }
  return agent
    ? "Agent finds the value came from the wrong document"
    : "Value read from the wrong document";
}

/** One line that says what the agent concluded, with the amounts when there are any. */
export function headline(context: InvestigationContext): string {
  const { investigation, value } = context;
  const before = questioned(value);
  const after = proposed(investigation);
  switch (investigation.status) {
    case "running":
      return "Investigating";
    case "cancelling":
      return "Cancelling";
    case "stopped":
      return "Stopped before reaching a finding";
    case "failed":
      return "The investigation failed";
  }
  if (investigation.verdict === "confirmed_error") {
    const kind = errorKind(context);
    if (before && after) return `${kind}: ${before} ${ARROW} ${after}`;
    return after ? `${kind}: should be ${after}` : kind;
  }
  const kind = investigation.review === "approved" ? "No error" : "Agent finds no error";
  if (investigation.verdict === "no_error") return before ? `${kind}: ${before} is right` : kind;
  return investigation.review === "approved"
    ? "Not enough evidence to decide"
    : "Agent finds not enough evidence to decide";
}

/** The headline after its kind, e.g. "$12,500 → $13,100", for places where a chip already names the kind. */
export const findingAmounts = (context: InvestigationContext): string =>
  headline(context).split(": ").slice(1).join(": ");

/**
 * How the server will treat an approval: one click when the proposal passed every check, a written reason when
 * only warnings are open, and no approval at all when a check found a discrepancy.
 */
export type ProposalState = "verified" | "warnings" | "failed" | "none";

export function proposalState(investigation: Investigation): ProposalState {
  if (investigation.verdict === "insufficient_evidence") return "none";
  if (investigation.proposal_verified) return "verified";
  const checks = investigation.proposal_checks;
  const failed = checks.some((check) => check.passed === false && check.severity === "discrepancy");
  return checks.length === 0 || failed ? "failed" : "warnings";
}

export const openWarnings = (investigation: Investigation): Check[] =>
  investigation.proposal_checks.filter(needsAttention);

/** The amount the agent itself says it was asked about, from its accepted finding (a rejected one may differ). */
export function questionedByAgent(investigation: Investigation): string | undefined {
  const input = investigation.trace.findLast(
    (step) => step.tool === "submit_finding" && !step.is_error,
  )?.input;
  const text =
    input && typeof input === "object" && "questioned_value_text" in input
      ? input.questioned_value_text
      : undefined;
  return typeof text === "string" ? text : undefined;
}

/** What approving would change. A finding about another value than the complaint's never reads as settling it. */
export function approvalEffect(context: InvestigationContext): string | undefined {
  const { investigation } = context;
  if (investigation.status !== "done" || investigation.review !== "pending") return undefined;
  if (investigation.verdict === "insufficient_evidence") {
    return "Approving closes this investigation. The value stays in Needs review.";
  }
  if (proposalState(investigation) === "failed") return undefined;
  const effect = verdictEffect(context);
  const asked = investigation.binding_candidates?.[0];
  return investigation.binding === "restated" && asked
    ? `${effect} The complaint's ${candidatePlace(asked)} is not changed.`
    : effect;
}

function verdictEffect(context: InvestigationContext): string {
  const { investigation, value, documents } = context;
  if (investigation.verdict === "no_error") {
    const where = filename(documents, value?.document_id);
    return `Approving confirms ${questioned(value) ?? "the value"}${where ? ` in ${where}` : ""}.`;
  }
  if (otherDocument(context)) {
    const where = filename(documents, investigation.proposed_document_id) ?? "another document";
    return `Approving marks ${questioned(value) ?? "the value"} as coming from an older version of the quote. The right value is in ${where}, so no test case is saved.`;
  }
  const field = investigation.proposed_field ? FIELD_LABELS[investigation.proposed_field] : "value";
  const option = investigation.proposed_option ? ` for ${investigation.proposed_option}` : "";
  return `Approving saves ${proposed(investigation) ?? "the proposed value"} as the ${field}${option}, and saves the mistake as a test case for later.`;
}

/** The question the agent was given, as a reader would ask it. */
/** "Option A" reads as a name; a bare label such as "Quote" reads as "the Quote option". */
const optionPhrase = (name: string) => (/^option\b/i.test(name) ? name : `the ${name} option`);

export function question({ investigation, value }: InvestigationContext): string {
  if (value) {
    const amount = questioned(value);
    const field = FIELD_LABELS[value.field].toLowerCase();
    const option = optionPhrase(value.option_name);
    return amount
      ? `Is ${amount} the right ${field} for ${option}?`
      : `What is the ${field} for ${option}?`;
  }
  if (investigation.complaint) return `\u201c${investigation.complaint}\u201d`;
  return "Is the flagged value right?";
}

/** The approve button says what approving does for this verdict. */
export function approveLabel(context: InvestigationContext): string {
  const { verdict } = context.investigation;
  if (verdict === "insufficient_evidence") return "Close: not enough evidence";
  if (verdict === "no_error") return "Confirm the value";
  if (otherDocument(context)) return "Mark as an older version";
  const after = proposed(context.investigation);
  return after ? `Approve ${after}` : "Apply correction";
}

const candidatePlace = (candidate: BindingCandidate) =>
  `${formatAmount(candidate.value_cents ?? undefined, candidate.value_text ?? undefined) ?? "empty value"} in ${candidate.filename}`;

/** The checked value by amount and document, with field and option when they differ from the complaint's value. */
export function checkedPlace(
  { value, documents }: InvestigationContext,
  asked?: BindingCandidate,
): string {
  if (!value) return "another value";
  const where = filename(documents, value.document_id);
  const place = `${questioned(value) ?? "an empty value"}${where ? ` in ${where}` : ""}`;
  const differs = asked && (asked.field !== value.field || asked.option_name !== value.option_name);
  return differs ? `${place} (${FIELD_LABELS[value.field]}, ${value.option_name})` : place;
}

/** The server's mismatch note, with an option named the way the rest of the app names options. */
const readableNote = (note: string | null | undefined) =>
  (note?.trim() || "the complaint's own words point to another value").replace(
    /\bnames options? (.+?) next to the amount\b/,
    (_, names: string) =>
      `names ${names.split(", ").map(optionPhrase).join(" and ")} next to that amount`,
  );

/**
 * When the finding may not answer the complaint, one sentence naming both values: the agent checked another value
 * than the complaint's amount matched (`restated`), or the complaint's words name another option or document than
 * that value (`mismatched`).
 */
export function changedQuestion(context: InvestigationContext): string | undefined {
  const { investigation } = context;
  const asked = investigation.binding_candidates?.[0];
  if (investigation.binding === "restated") {
    const from = asked ? candidatePlace(asked) : "another value";
    return `The complaint's amount matched ${from}. The agent checked ${checkedPlace(context, asked)} instead.`;
  }
  if (investigation.binding === "mismatched") {
    return `The complaint's amount matched ${checkedPlace(context)}, but ${readableNote(investigation.binding_note)}.`;
  }
  return undefined;
}
