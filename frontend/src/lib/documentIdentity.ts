import type { Document } from "../api";

export type VersionKind = "current" | "ambiguous" | "superseded";

export interface VersionState {
  kind: VersionKind;
  /** The one-line state, shown with an icon. */
  label: string;
  /** Why, for ambiguous documents. */
  note?: string;
}

const filenameOf = (documents: Document[], id: number | undefined): string | undefined =>
  documents.find((document) => document.id === id)?.filename;

const joinNames = (names: string[]) => names.join(" and ");

/** The single version state of a document within its account. */
export function versionState(document: Document, documents: Document[]): VersionState {
  const related = relatedNames(document, documents);
  if (document.superseded_by != null) {
    const newer = filenameOf(documents, document.superseded_by);
    return {
      kind: "superseded",
      label: newer ? `Older version, replaced by ${newer}` : "Superseded",
    };
  }
  const identity = document.identity;
  if (identity?.kind === "ambiguous") {
    const label = "Which document is current is unclear";
    return { kind: "ambiguous", label, note: identity.note };
  }
  if (identity?.kind === "separate") return { kind: "current", label: "Separate quote" };
  if (identity?.kind === "revision" && related.length) {
    return { kind: "current", label: `Current revision of ${joinNames(related)}` };
  }
  return { kind: "current", label: "Current" };
}

/** Names of the documents an ambiguous document could be confused with. */
export function relatedNames(document: Document, documents: Document[]): string[] {
  return (document.identity?.related_document_ids ?? []).flatMap((id) => {
    const name = filenameOf(documents, id);
    return name ? [name] : [];
  });
}

const ORDER: Record<VersionKind, number> = { current: 0, ambiguous: 1, superseded: 2 };

/** Current documents first, then unclear ones, then superseded; upload order within each group. */
export function byVersion(documents: Document[]): Document[] {
  return documents
    .map((document, index) => ({
      document,
      index,
      rank: ORDER[versionState(document, documents).kind],
    }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.document);
}
