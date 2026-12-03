import type { Evidence } from "../api";

/** A line shown as evidence, numbered so the path, the warnings and the page crops can point at it. */
export interface Pinned {
  evidence: Evidence;
  pin: number;
  /** The agent cited this line. */
  cited: boolean;
  /** The line the questioned value was read from. */
  questioned: boolean;
}

const sameLine = (a: Evidence, b: Evidence) =>
  a.document_id === b.document_id && a.page === b.page && a.line_id === b.line_id;

/** Numbers the cited lines in the agent's order; the questioned value's line is marked, or added last if uncited. */
export function pinEvidence(cited: Evidence[], questioned?: Evidence): Pinned[] {
  const pinned: Pinned[] = [];
  for (const evidence of cited) {
    if (pinned.some((item) => sameLine(item.evidence, evidence))) continue;
    const isQuestioned = !!questioned && sameLine(evidence, questioned);
    pinned.push({ evidence, pin: pinned.length + 1, cited: true, questioned: isQuestioned });
  }
  if (questioned && !pinned.some((item) => item.questioned)) {
    pinned.push({ evidence: questioned, pin: pinned.length + 1, cited: false, questioned: true });
  }
  return pinned;
}

/** Pins of the lines a sentence names by id, such as "Line p3L5 may change this value". */
export function pinsIn(text: string, pinned: Pinned[]): number[] {
  return pinned
    .filter((item) => new RegExp(`\\b${item.evidence.line_id}\\b`).test(text))
    .map((item) => item.pin);
}

/** Pins of the lines on one page of one document, for a step that read that page. */
export function pinsOnPage(documentId: unknown, page: unknown, pinned: Pinned[]): number[] {
  return pinned
    .filter((item) => item.evidence.document_id === documentId && item.evidence.page === page)
    .map((item) => item.pin);
}

/** The pin of the line that prints the proposed amount, so the correction can point at its source. */
export function proposalPin(
  proposedText: string | undefined,
  pinned: Pinned[],
): number | undefined {
  if (!proposedText) return undefined;
  return pinned.find((item) => item.cited && item.evidence.quote.includes(proposedText))?.pin;
}
