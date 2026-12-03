import { ArrowRight } from "lucide-react";
import type { Evidence, Investigation, Value } from "../../api";
import type { Pinned } from "../../lib/evidencePins";
import { proposalPin } from "../../lib/evidencePins";
import { formatAmount, lineNumber, parseCents } from "../../lib/format";
import {
  headline,
  openWarnings,
  proposalState,
  questionedByAgent,
  type InvestigationContext,
} from "../../lib/investigationText";
import { valueIssue } from "../../lib/issues";
import { displayStatus, FIELD_LABELS } from "../../lib/labels";
import { splitChecks } from "../../lib/reader";
import { Pin } from "../Pin";
import { StatusMark } from "../StatusMark";
import { Tag } from "../Tag";
import styles from "./Investigation.module.css";

interface Props {
  context: InvestigationContext;
  pinned: Pinned[];
}

/** The answer in large type: the extracted value, what the agent proposes, and where each was printed. */
export function Finding({ context, pinned }: Props) {
  const { investigation } = context;
  return (
    <section className={styles.finding} aria-label="Finding">
      <h2 className={styles.headline} aria-label={headline(context)}>
        <span className={styles.kind}>{kindLine(context)}</span>
      </h2>
      <Amounts context={context} pinned={pinned} />
      {investigation.explanation && (
        <details className={`disclosure ${styles.explanation}`}>
          <summary>The agent&apos;s explanation</summary>
          <p>{investigation.explanation}</p>
        </details>
      )}
    </section>
  );
}

/** The headline without its amounts, which the large figures below already show. */
function kindLine(context: InvestigationContext): string {
  return headline(context).split(":")[0] ?? "";
}

const where = (evidence?: Evidence) =>
  evidence ? `page ${evidence.page}, line ${lineNumber(evidence.line_id)}` : undefined;

function Amounts({ context, pinned }: Props) {
  const { investigation, value } = context;
  const after = proposedAmount(investigation);
  const questionedPin = pinned.find((item) => item.questioned);
  const afterPin = proposalPin(investigation.proposed_value_text, pinned);
  const afterLine = pinned.find((item) => item.pin === afterPin)?.evidence;
  const before = value ? formatAmount(value.value_cents, value.value_text) : undefined;
  const changes = !!after && before !== after;
  const target = [investigation.proposed_field, investigation.proposed_option]
    .filter(Boolean)
    .map((part) => FIELD_LABELS[part as keyof typeof FIELD_LABELS] ?? part);
  return (
    <div className={styles.amounts}>
      <div className={changes ? styles.was : styles.only}>
        <span className={styles.amountLabel}>{changes ? "Extracted" : "Value under question"}</span>
        {value ? (
          <QuestionedAmount value={value} struck={changes} />
        ) : (
          <span className={styles.bigAmount}>
            {questionedByAgent(investigation) ?? "Not recorded"}
          </span>
        )}
        <span className={styles.amountWhere}>
          {value ? (
            <>
              {FIELD_LABELS[value.field]} of {value.option_name}
              {value.evidence && <>, {where(value.evidence)}</>}
              {questionedPin && <Pin n={questionedPin.pin} questioned={!questionedPin.cited} />}
            </>
          ) : (
            "As the agent stated it. The original value was not stored."
          )}
        </span>
      </div>
      {!changes && value && <Competing value={value} />}
      {changes && (
        <>
          <ArrowRight size={22} className={styles.arrow} aria-label="the agent proposes" />
          <div className={styles.now}>
            <span className={styles.amountLabel}>Agent proposes</span>
            <span className={`num ${styles.bigAmount}`}>{after}</span>
            <span className={styles.amountWhere}>
              {target.join(" of ")}
              {afterLine && <>, {where(afterLine)}</>}
              {afterPin != null && <Pin n={afterPin} />}
              <ProposalTag investigation={investigation} />
            </span>
          </div>
        </>
      )}
    </div>
  );
}

/** When the checks found the document printing different amounts, those amounts are the point: side by side. */
function Competing({ value }: { value: Value }) {
  const lines = valueIssue(value)?.lines.filter((line) => line.amount) ?? [];
  if (new Set(lines.map((line) => line.amount)).size < 2) return null;
  return (
    <section className={styles.competing} aria-label="Amounts the document prints">
      <span className={styles.amountLabel}>The document prints different amounts</span>
      <ul>
        {lines.map((line) => (
          <li key={line.lineId}>
            <span className={`num ${styles.competingAmount}`}>{line.amount}</span>
            <span className={styles.amountWhere}>
              page {line.page}, line {lineNumber(line.lineId)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function QuestionedAmount({ value, struck }: { value: Value; struck: boolean }) {
  const amount = formatAmount(value.value_cents, value.value_text);
  // The figure shows the value as it was questioned, so a later correction must not read as approving that amount.
  const decision = value.decision;
  const corrected =
    decision?.action === "corrected"
      ? formatAmount(decision.value_cents, decision.value_text)
      : undefined;
  return (
    <span className={styles.amountRow}>
      <span className={`num ${struck ? styles.struck : styles.bigAmount}`}>
        {amount ?? "Left empty"}
      </span>
      {corrected ? (
        <Tag tone="neutral">Corrected to {corrected}</Tag>
      ) : (
        !struck && <StatusMark status={displayStatus(value)} showLabel pill />
      )}
    </span>
  );
}

function proposedAmount(investigation: Investigation): string | undefined {
  const { proposed_value_text, proposed_cents } = investigation;
  if (!proposed_value_text && proposed_cents == null) return undefined;
  return formatAmount(proposed_cents ?? parseCents(proposed_value_text), proposed_value_text);
}

function ProposalTag({ investigation }: { investigation: Investigation }) {
  const state = proposalState(investigation);
  if (state === "verified") return <StatusMark status="verified" showLabel pill />;
  if (state === "failed") return <Tag tone="bad">Fails a check on its evidence</Tag>;
  if (state === "none") return null;
  const count = splitChecks(openWarnings(investigation)).code.length;
  return <Tag tone="warn">{count === 1 ? "1 open warning" : `${count} open warnings`}</Tag>;
}
