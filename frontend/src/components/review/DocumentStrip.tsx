import { Archive, CheckCircle2, FileText, HelpCircle } from "lucide-react";
import { useState } from "react";
import { pageImageUrl, type Document, type Origin } from "../../api";
import { formatVersionDate } from "../../lib/format";
import {
  byVersion,
  relatedNames,
  versionState,
  type VersionKind,
} from "../../lib/documentIdentity";
import { DocumentDialog } from "../EvidenceView";
import { OriginTag } from "../Tag";
import { UploadTile, type Upload } from "./UploadDrop";
import styles from "./DocumentStrip.module.css";

interface Props {
  accountOrigin: Origin;
  documents: Document[];
  upload: Upload;
}

/** The account's PDFs as small pages; each opens in the page viewer. */
export function DocumentStrip({ accountOrigin, documents, upload }: Props) {
  const [opened, setOpened] = useState<Document>();
  return (
    <section className={styles.strip} aria-label="Documents">
      <ul className={styles.list}>
        {byVersion(documents).map((document) => (
          <DocumentItem
            key={document.id}
            document={document}
            documents={documents}
            showOrigin={document.origin !== accountOrigin}
            onOpen={() => setOpened(document)}
          />
        ))}
        <li>
          <UploadTile upload={upload} />
        </li>
      </ul>
      {opened && <DocumentDialog document={opened} page={1} onClose={() => setOpened(undefined)} />}
    </section>
  );
}

interface ItemProps {
  document: Document;
  documents: Document[];
  showOrigin: boolean;
  onOpen: () => void;
}

function DocumentItem({ document, documents, showOrigin, onOpen }: ItemProps) {
  const state = versionState(document, documents);
  const meta = [
    document.carrier,
    document.quote_number,
    document.version_date && formatVersionDate(document.version_date),
  ].filter(Boolean);
  const unreadable = !document.text_ok || !!document.problem;
  return (
    <li className={`${styles.item} ${styles[state.kind]}`}>
      <button
        type="button"
        className={styles.thumb}
        onClick={onOpen}
        aria-label={`Open ${document.filename}`}
      >
        <img src={pageImageUrl(document.id, 1)} alt="" loading="lazy" />
      </button>
      <div className={styles.text}>
        <div className={styles.filename} title={document.filename}>
          {document.filename}
        </div>
        <div className={styles.meta}>
          {meta.length ? meta.join(" · ") : "No carrier or quote number found"}
        </div>
        <div className={`${styles.state} ${styles[`${state.kind}State`]}`}>
          <StateIcon document={document} kind={state.kind} />
          {state.label}
        </div>
        {state.note && (
          <AmbiguityNote document={document} documents={documents} note={state.note} />
        )}
        <div className={styles.tags}>
          <span className="meta num">
            {document.page_count} {document.page_count === 1 ? "page" : "pages"}
          </span>
          {showOrigin && <OriginTag origin={document.origin} />}
        </div>
        {unreadable && (
          <p className={styles.problem}>
            {document.problem ?? "A page has no text layer, so it cannot be read."}
          </p>
        )}
      </div>
    </li>
  );
}

function StateIcon({ document, kind }: { document: Document; kind: VersionKind }) {
  const props = { size: 13, "aria-hidden": true } as const;
  if (kind === "superseded") return <Archive {...props} />;
  if (kind === "ambiguous") return <HelpCircle {...props} />;
  return document.identity?.kind === "separate" ? (
    <FileText {...props} />
  ) : (
    <CheckCircle2 {...props} />
  );
}

/** One line of the reason; the full note and the look-alike documents open on demand. */
function AmbiguityNote({
  document,
  documents,
  note,
}: {
  document: Document;
  documents: Document[];
  note: string;
}) {
  const names = relatedNames(document, documents);
  return (
    <details className={styles.note}>
      <summary title={note}>{note}</summary>
      <p>{note}</p>
      {names.length > 0 && <p>Compare with {names.join(" and ")}.</p>}
    </details>
  );
}
