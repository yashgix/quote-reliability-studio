import { lineNumber, readableDetail } from "../../lib/format";
import { CircleX, TriangleAlert } from "lucide-react";
import type { Document, Evidence } from "../../api";
import type { AttentionItem } from "../../lib/attention";
import type { LineRef } from "../../lib/issues";
import { useLines } from "../../lib/queries";
import styles from "./EvidencePanel.module.css";

/** Evidence shown in the panel in place of the cited value, with a heading that says what it is. */
export interface ShownEvidence {
  evidence: Evidence;
  title: string;
}

interface Props {
  items: AttentionItem[];
  document: Document;
  shown?: ShownEvidence;
  onShow: (shown: ShownEvidence) => void;
}

/** Leads the panel for any value that is not verified: the failing checks, each with what decides it. */
export function AttentionBlock({ items, document, shown, onShow }: Props) {
  return (
    <section className={styles.attention} aria-label="Why this needs attention">
      <h3>Why this needs attention</h3>
      <ul className={styles.attentionList}>
        {items.map((item) => (
          <li key={item.check} className={styles.attentionItem}>
            {item.tone === "bad" ? (
              <CircleX size={15} className={styles.bad} aria-label="Failed" />
            ) : (
              <TriangleAlert size={15} className={styles.warn} aria-label="Needs review" />
            )}
            <div className={styles.attentionBody}>
              <p className={item.detail ? styles.attentionLead : undefined}>
                {readableDetail(item.text)}
              </p>
              {item.alternative && (
                <button
                  type="button"
                  className={styles.linkButton}
                  onClick={() =>
                    item.alternative &&
                    onShow({ evidence: item.alternative.evidence, title: "Current version" })
                  }
                >
                  {item.alternative.label}
                </button>
              )}
              {item.detail && (
                <details className={`disclosure ${styles.attentionDetail}`}>
                  <summary>Details</summary>
                  <p>{readableDetail(item.detail)}</p>
                </details>
              )}
              {item.lines.length > 0 && (
                <ul className={styles.refs}>
                  {item.lines.map((line) => (
                    <RefButton
                      key={line.lineId}
                      line={line}
                      document={document}
                      active={shown?.evidence.line_id === line.lineId}
                      onShow={onShow}
                    />
                  ))}
                </ul>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

interface RefProps {
  line: LineRef;
  document: Document;
  active: boolean;
  onShow: (shown: ShownEvidence) => void;
}

function RefButton({ line, document, active, onShow }: RefProps) {
  const lines = useLines(document.id, line.page, true);
  const text = lines.data?.find((candidate) => candidate.id === line.lineId)?.text ?? "";
  const evidence = { document_id: document.id, page: line.page, line_id: line.lineId, quote: text };
  return (
    <li>
      <button
        type="button"
        className={`${styles.ref} ${active ? styles.refActive : ""}`}
        aria-pressed={active}
        onClick={() =>
          onShow({ evidence, title: `Page ${line.page}, line ${lineNumber(line.lineId)}` })
        }
      >
        <span className={styles.refWhere}>
          Page {line.page}, line {lineNumber(line.lineId)}
        </span>
        {line.amount && <span className={styles.refAmount}>{line.amount}</span>}
      </button>
    </li>
  );
}
