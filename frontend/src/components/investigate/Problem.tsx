import { readableDetail } from "../../lib/format";
import type { ReactNode } from "react";
import { Link } from "react-router";
import type { Account } from "../../api";
import { accountTitle } from "../../lib/accounts";
import { needsAttention } from "../../lib/attention";
import { changedQuestion, question, type InvestigationContext } from "../../lib/investigationText";
import { Tag } from "../Tag";
import styles from "./Investigation.module.css";

interface Props {
  context: InvestigationContext;
  account?: Account;
  /** The run's state, model and time, and the cancel action while it runs. */
  status: ReactNode;
  crumbs: ReactNode;
}

/** What is being investigated: the question, where it comes from, and why it was raised. */
export function Problem({ context, account, status, crumbs }: Props) {
  const { investigation, value, documents } = context;
  const reasons =
    value?.checks.filter(needsAttention).map((check) => readableDetail(check.detail)) ?? [];
  const changed = changedQuestion(context);
  const document = documents.find((candidate) => candidate.id === value?.document_id);
  const replaced =
    value?.current === false ||
    (account?.latest_done_run != null &&
      value != null &&
      value.run_id !== account.latest_done_run.id);
  return (
    <section className={styles.problem} aria-label="The question">
      {crumbs}
      <h1 className={styles.question}>{question(context)}</h1>
      <p className={styles.origin}>
        {account && (
          <>
            <Link to={`/review/${account.id}${value ? `?value=${value.id}` : ""}`}>
              {accountTitle(account)}
            </Link>
          </>
        )}
        <span>
          {document && <>in {document.filename}. </>}
          {investigation.complaint
            ? investigation.simulated
              ? "Raised by a test complaint written as if from a broker."
              : "Raised by a broker complaint."
            : "Raised because the checks flagged it."}
        </span>
        {document?.superseded_by != null && <Tag tone="warn">Older version of the quote</Tag>}
        {replaced && <Tag tone="neutral">From an earlier extraction</Tag>}
      </p>
      {investigation.complaint && (
        <blockquote className={styles.complaint}>{investigation.complaint}</blockquote>
      )}
      {changed && <p className={styles.changed}>{changed}</p>}
      {reasons.length > 0 && (
        <div className={styles.flagged}>
          <span className={styles.flaggedLabel}>Why it was flagged</span>
          <ul>
            {reasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        </div>
      )}
      <div className={styles.statusLine}>{status}</div>
    </section>
  );
}
