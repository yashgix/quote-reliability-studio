import { Bot, ChevronRight } from "lucide-react";
import { Link } from "react-router";
import { useState } from "react";
import type {
  Check,
  Decision,
  Document,
  Evidence,
  FeeLine,
  InvestigationRef,
  Value,
} from "../../api";
import { formatAmount, formatDateTime, readableDetail } from "../../lib/format";
import { attentionItems, needsAttention } from "../../lib/attention";
import { valueIssue } from "../../lib/issues";
import {
  displayStatus,
  FIELD_LABELS,
  RUN_STATUS_LABELS,
  shownAmount,
  verdictLabel,
} from "../../lib/labels";
import { readerResult, splitChecks } from "../../lib/reader";
import { ChecksList } from "../ChecksList";
import { EvidenceView } from "../EvidenceView";
import { SecondReader } from "../SecondReader";
import { SidePanel } from "../SidePanel";
import { StatusMark } from "../StatusMark";
import { CorrectionForm } from "./CorrectionForm";
import { AttentionBlock, type ShownEvidence } from "./AttentionBlock";
import { ValueActions } from "./ValueActions";
import styles from "./EvidencePanel.module.css";

interface Props {
  value: Value;
  /** Every value of the account, to find the current version of a superseded one. */
  values: Value[];
  documents: Document[];
  accountId: number;
  correcting: boolean;
  onCorrecting: (on: boolean) => void;
  onNextUnresolved?: () => void;
  onClose: () => void;
}

export function EvidencePanel({
  value,
  values,
  documents,
  accountId,
  correcting,
  onCorrecting,
  onNextUnresolved,
  onClose,
}: Props) {
  const document = documents.find((candidate) => candidate.id === value.document_id);
  const [shown, setShown] = useState<ShownEvidence>();
  const attention = attentionItems(value, documents, values);
  const editing = correcting && !!document;

  return (
    <SidePanel
      label="Evidence"
      docked
      backLabel="Back to comparison"
      onClose={onClose}
      header={<PanelHeader value={value} document={document} />}
      headerActions={
        onNextUnresolved && (
          <button
            type="button"
            className="btn quiet"
            onClick={onNextUnresolved}
            aria-keyshortcuts="n"
            title="Next unresolved value (N)"
          >
            Next unresolved
            <ChevronRight size={14} aria-hidden />
          </button>
        )
      }
      footer={
        !editing && (
          <ValueActions
            value={value}
            versionUnclear={document?.identity?.kind === "ambiguous"}
            accountId={accountId}
            onCorrect={() => onCorrecting(true)}
          />
        )
      }
    >
      {editing ? (
        <CorrectionForm
          value={value}
          document={document}
          accountId={accountId}
          onDone={() => onCorrecting(false)}
        />
      ) : (
        <>
          {value.investigation && <InvestigationNote item={value.investigation} />}
          {attention.length > 0 && document && (
            <AttentionBlock items={attention} document={document} shown={shown} onShow={setShown} />
          )}
          <EvidenceSection
            value={value}
            documents={documents}
            shown={shown}
            onReset={() => setShown(undefined)}
          />
          <ExtractionDetails
            value={value}
            hideNote={attention.some((item) => item.check === "left_empty")}
          />
          <CheckSummary checks={splitChecks(value.checks).code} />
          <ReaderSection value={value} />
          {value.decision && <DecisionNote decision={value.decision} />}
        </>
      )}
    </SidePanel>
  );
}

function PanelHeader({ value, document }: { value: Value; document?: Document }) {
  const { cents, text } = shownAmount(value);
  const issue = valueIssue(value);
  return (
    <div className={styles.head}>
      <span className={styles.headContext}>
        {document && <span className={styles.headFile}>{document.filename}</span>}
        <span>
          {FIELD_LABELS[value.field]} {"·"} {value.option_name}
        </span>
      </span>
      <span className={styles.headLine}>
        <span className={styles.headValue}>
          {formatAmount(cents, text) ?? issue?.cellLabel ?? "No value"}
        </span>
        <StatusMark status={displayStatus(value)} showLabel pill />
      </span>
    </div>
  );
}

interface EvidenceProps {
  value: Value;
  documents: Document[];
  shown?: ShownEvidence;
  onReset: () => void;
}

interface Block {
  title: string;
  evidence: Evidence;
}

/**
 * Which evidence to show, in order. A reviewer's decision comes first with its own line, and the extraction's line
 * is labelled as the original, so a corrected amount is never shown beside the old line without saying so.
 */
function evidenceBlocks(value: Value, shown?: ShownEvidence): (Block | string)[] {
  if (shown) return [{ title: shown.title, evidence: shown.evidence }];
  const original = value.evidence && { title: "Original extraction", evidence: value.evidence };
  const decision = value.decision;
  if (decision?.action === "corrected") {
    const own = decision.evidence
      ? { title: "Approved correction", evidence: decision.evidence }
      : "The approved correction has no evidence line stored.";
    return [own, ...(original ? [original] : [])];
  }
  if (decision?.action === "approved") {
    if (decision.evidence) {
      return [
        { title: "Approved value", evidence: decision.evidence },
        ...(original ? [original] : []),
      ];
    }
    return value.evidence
      ? [{ title: "Approved value, as extracted", evidence: value.evidence }]
      : [];
  }
  return value.evidence ? [{ title: "Cited evidence", evidence: value.evidence }] : [];
}

function EvidenceSection({ value, documents, shown, onReset }: EvidenceProps) {
  const blocks = evidenceBlocks(value, shown);
  if (blocks.length === 0) {
    return value.note ? null : <p className="muted">The model cited no evidence for this field.</p>;
  }
  return (
    <>
      {blocks.map((block, index) =>
        typeof block === "string" ? (
          <p key={block} className="meta">
            {block}
          </p>
        ) : (
          <EvidenceBlock
            key={`${block.title}:${block.evidence.document_id}:${block.evidence.line_id}`}
            block={block}
            document={documents.find((d) => d.id === block.evidence.document_id)}
            otherDocument={block.evidence.document_id !== value.document_id}
            onReset={index === 0 && shown && value.evidence ? onReset : undefined}
          />
        ),
      )}
    </>
  );
}

interface BlockProps {
  block: Block;
  document?: Document;
  otherDocument: boolean;
  onReset?: () => void;
}

function EvidenceBlock({ block, document, otherDocument, onReset }: BlockProps) {
  const { evidence } = block;
  return (
    <section className={styles.section}>
      <div className={styles.sectionHead}>
        <h3>{block.title}</h3>
        {onReset && (
          <button type="button" className={styles.linkButton} onClick={onReset}>
            Show the cited value
          </button>
        )}
      </div>
      {otherDocument && document && <p className="meta">From {document.filename}</p>}
      {document ? (
        <EvidenceView
          key={`${evidence.document_id}:${evidence.page}:${evidence.line_id}`}
          evidence={evidence}
          document={document}
        />
      ) : (
        <p className="meta">The document for this evidence is not in the account.</p>
      )}
      {evidence.quote && (
        <blockquote className={styles.quote}>
          <span className={styles.quoteId}>{readableDetail(`Line ${evidence.line_id}`)}</span>
          {evidence.quote}
        </blockquote>
      )}
    </section>
  );
}

/** An investigation of this value exists: say where it stands and link to it, so nobody pays for a second one. */
function InvestigationNote({ item }: { item: InvestigationRef }) {
  const state =
    item.status !== "done"
      ? RUN_STATUS_LABELS[item.status]
      : [item.verdict && verdictLabel(item.verdict, item.review), REVIEW_STATES[item.review]]
          .filter(Boolean)
          .join(" · ");
  return (
    <section className={styles.investigation} aria-label="Investigation of this value">
      <Bot size={15} aria-hidden className={styles.agentIcon} />
      <span>
        <strong>Investigation #{item.id}</strong> · {state}
      </span>
      <Link to={`/investigate/${item.id}`}>Open</Link>
    </section>
  );
}

const REVIEW_STATES: Record<InvestigationRef["review"], string> = {
  pending: "waiting for your decision",
  approved: "approved",
  rejected: "rejected",
};

/** The blind second read, when it ran, apart from the code checks. */
function ReaderSection({ value }: { value: Value }) {
  if (!readerResult(value.checks, value.verification)) return null;
  return (
    <section className={styles.section}>
      <h3>Independent read</h3>
      <SecondReader checks={value.checks} verification={value.verification} />
    </section>
  );
}

/** Passing checks matter less than failing ones: one line that expands to every check and its machine name. */
function CheckSummary({ checks }: { checks: Check[] }) {
  if (checks.length === 0) return null;
  const failed = checks.filter(
    (check) => check.passed === false && check.severity === "discrepancy",
  ).length;
  const review = checks.filter(needsAttention).length - failed;
  const passed = checks.filter((check) => check.passed === true).length;
  const skipped = checks.filter((check) => check.passed === null && !needsAttention(check)).length;
  // The problems lead, so a collapsed summary never hides a failing check.
  const parts = [
    failed && `${failed} failed`,
    review && `${review} ${review === 1 ? "needs" : "need"} review`,
    passed && `${passed} passed`,
    skipped && `${skipped} not applicable`,
  ].filter(Boolean);
  const ordered = checks.toSorted((a, b) => Number(needsAttention(b)) - Number(needsAttention(a)));
  return (
    <section className={styles.section}>
      <h3>Code checks</h3>
      <details className={`disclosure ${styles.checks}`}>
        <summary>
          <span className={styles.pips} aria-hidden>
            {ordered.map((check) => (
              <span key={check.name} className={`${styles.pip} ${pipClass(check)}`} />
            ))}
          </span>
          {parts.join(", ")}
        </summary>
        <ChecksList checks={ordered} showNames />
      </details>
    </section>
  );
}

function pipClass(check: Check): string | undefined {
  if (check.passed === true) return styles.pipPass;
  if (!needsAttention(check)) return undefined;
  return check.severity === "discrepancy" && check.passed === false
    ? styles.pipFail
    : styles.pipWarn;
}

function ExtractionDetails({ value, hideNote }: { value: Value; hideNote: boolean }) {
  const empty = value.value_text == null && value.value_cents == null;
  const { label, parts } = value;
  const note = hideNote ? undefined : value.note;
  if (!label && !note && !parts?.length) return null;
  return (
    <section className={styles.section}>
      <h3>What the extraction read</h3>
      {label && (
        <p>
          <span className="muted">{empty ? "Looked for a line labelled " : "Printed as "}</span>
          {label}
        </p>
      )}
      {note && (
        <p className={empty ? undefined : "muted"}>
          {readableDetail(
            empty ? `The extraction left this empty: ${note}` : `Extraction note: ${note}`,
          )}
        </p>
      )}
      {!!parts?.length && <FeeLines parts={parts} />}
    </section>
  );
}

function FeeLines({ parts }: { parts: FeeLine[] }) {
  return (
    <div className={styles.feeLines}>
      <h4>Summed from these lines</h4>
      <ul className={styles.parts}>
        {parts.map((part, index) => (
          <li key={part.line_id ?? index}>
            <span>
              {part.label ?? part.quote ?? "Fee line"}
              {part.line_id && (
                <span className="meta">, {readableDetail(`line ${part.line_id}`)}</span>
              )}
            </span>
            <span className="num">{part.value_text ?? "—"}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function DecisionNote({ decision }: { decision: Decision }) {
  const when = formatDateTime(decision.created_at);
  const amount = formatAmount(decision.value_cents, decision.value_text) ?? "a new value";
  const lines: Record<Decision["action"], string> = {
    approved: `Approved by reviewer, ${when}.`,
    corrected: `Corrected by reviewer to ${amount}, ${when}.`,
    rejected: `Rejected by reviewer, ${when}.`,
  };
  return (
    <section className={styles.section}>
      <h3>Decision</h3>
      <p>{lines[decision.action]}</p>
      {decision.note && <p className="muted">Note: {decision.note}</p>}
    </section>
  );
}
