import { lineNumber } from "../../lib/format";
import { Maximize2 } from "lucide-react";
import { useState } from "react";
import type { Document } from "../../api";
import type { Pinned } from "../../lib/evidencePins";
import { DocumentDialog, EvidenceSnippet } from "../EvidenceView";
import { Pin } from "../Pin";
import styles from "./EvidenceSheets.module.css";

interface Props {
  pinned: Pinned[];
  documents: Document[];
}

/** The cited lines as crops of the real pages, each with its words as text and a way into the full page. */
export function EvidenceSheets({ pinned, documents }: Props) {
  const [opened, setOpened] = useState<Pinned>();
  const openedDocument = documents.find((d) => d.id === opened?.evidence.document_id);
  if (pinned.length === 0) return null;
  return (
    <section className={styles.sheets} aria-label="Evidence">
      {pinned.map((item) => (
        <Sheet
          key={item.pin}
          item={item}
          document={documents.find((d) => d.id === item.evidence.document_id)}
          onOpen={() => setOpened(item)}
        />
      ))}
      {opened && openedDocument && (
        <DocumentDialog
          document={openedDocument}
          page={opened.evidence.page}
          box={opened.evidence.bbox ?? opened.evidence.line_bbox}
          band={opened.evidence.line_bbox}
          lineId={opened.evidence.line_id}
          onClose={() => setOpened(undefined)}
        />
      )}
    </section>
  );
}

interface SheetProps {
  item: Pinned;
  document?: Document;
  onOpen: () => void;
}

function role({ cited, questioned }: Pinned): string {
  if (cited && questioned)
    return "Cited by the agent. This is the line the model read the value from.";
  if (questioned) return "The line the model read the value from";
  return "Cited by the agent";
}

function Sheet({ item, document, onOpen }: SheetProps) {
  const { evidence } = item;
  return (
    <figure className={`${styles.sheet} ${item.questioned && !item.cited ? styles.quiet : ""}`}>
      <figcaption className={styles.caption}>
        <Pin n={item.pin} questioned={item.questioned && !item.cited} />
        <span className={styles.where}>
          <span className={styles.file}>
            {document?.filename ?? `Document #${evidence.document_id}`}
          </span>
          <span className="meta num">
            page {evidence.page}
            {document && ` of ${document.page_count}`}, line {lineNumber(evidence.line_id)}
          </span>
        </span>
        <span className={`meta ${styles.role}`}>{role(item)}</span>
        {document && (
          <button type="button" className={`btn quiet ${styles.open}`} onClick={onOpen}>
            <Maximize2 size={13} aria-hidden />
            Open page {evidence.page}
          </button>
        )}
      </figcaption>
      {document && (
        <div className={styles.crop}>
          <EvidenceSnippet evidence={evidence} document={document} />
        </div>
      )}
      <blockquote className={styles.quote}>{evidence.quote}</blockquote>
    </figure>
  );
}
