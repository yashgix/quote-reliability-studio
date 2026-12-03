import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, ShieldCheck, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import {
  api,
  type Account,
  type ApprovalResult,
  type Check,
  type Decision,
  type RegressionCase,
} from "../../api";
import { needsAttention } from "../../lib/attention";
import { isStaleConflict, staleness } from "../../lib/extraction";
import { pinsIn, type Pinned } from "../../lib/evidencePins";
import { formatAmount, readableDetail } from "../../lib/format";
import {
  approvalEffect,
  approveLabel,
  changedQuestion,
  checkedPlace,
  proposalState,
  proposed,
  type InvestigationContext,
} from "../../lib/investigationText";
import { FIELD_LABELS } from "../../lib/labels";
import { keys, useRegressions, useValues } from "../../lib/queries";
import { splitChecks } from "../../lib/reader";
import { ChecksList } from "../ChecksList";
import { ErrorNotice } from "../Feedback";
import { Pin } from "../Pin";
import { SecondReader } from "../SecondReader";
import { StaleValue } from "../StaleValue";
import styles from "./Investigation.module.css";

interface Props {
  context: InvestigationContext;
  account: Account | undefined;
  correctionHref: string;
  pinned: Pinned[];
}

/** The reviewer's decision, following the server's rule for what an approval needs, with the doubts beside it. */
export function ReviewBar({ context, account, correctionHref, pinned }: Props) {
  const { investigation, value } = context;
  const queryClient = useQueryClient();
  const [note, setNote] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: keys.investigations });
    void queryClient.invalidateQueries({ queryKey: keys.regressions });
    void queryClient.invalidateQueries({ queryKey: keys.values(investigation.account_id) });
  };
  const refreshIfStale = (error: unknown) => {
    if (!isStaleConflict(error)) return;
    refresh();
    void queryClient.invalidateQueries({ queryKey: keys.account(investigation.account_id) });
  };
  const confirmable =
    investigation.binding === "restated" || investigation.binding === "mismatched";
  const approve = useMutation({
    mutationFn: () =>
      api.approve(
        investigation.id,
        note.trim() || undefined,
        confirmable && confirmed ? investigation.value_id : undefined,
      ),
    onSuccess: refresh,
    onError: (error) => {
      refresh(); // a refused approval may have stored a new binding that needs the confirmation
      refreshIfStale(error);
    },
  });
  const reject = useMutation({
    mutationFn: () => api.reject(investigation.id, note.trim() || undefined),
    onSuccess: refresh,
    onError: refreshIfStale,
  });

  if (investigation.review !== "pending") {
    return <ReviewOutcome context={context} approval={approve.data} />;
  }

  const closed = value ? staleness(value, account) : undefined;
  const finished = investigation.status === "done" && !!investigation.verdict;
  const decidable = finished && !closed;
  const state = proposalState(investigation);
  const why = reasonRequired(context);
  const missing = (!!why && !note.trim()) || (confirmable && !confirmed);
  const busy = approve.isPending || reject.isPending;
  const effect = approvalEffect(context);
  return (
    <section className={styles.decision} aria-label="Your decision">
      <h2 className={styles.decisionTitle}>Your decision</h2>
      {effect && <p className={styles.effect}>{effect}</p>}
      {value && closed && (
        <StaleValue value={value} accountId={investigation.account_id} stale={closed} />
      )}
      {finished && <Doubts context={context} pinned={pinned} />}
      {decidable && confirmable && (
        <ConfirmQuestion context={context} confirmed={confirmed} onConfirm={setConfirmed} />
      )}
      {finished && state === "failed" && (
        <p className={styles.blocked}>
          The proposed value failed a check on its evidence, so it cannot be approved here. Review
          the value by hand and pick its line yourself.
        </p>
      )}
      <div className={styles.reasonLabel}>
        <label htmlFor={`note-${investigation.id}`}>
          {why ? "Reason for approving" : "Note for the record"}
        </label>
        <span id={`note-hint-${investigation.id}`} className={styles.reasonHint}>
          {why ? `Required: ${why}` : "Optional"}
        </span>
      </div>
      <textarea
        id={`note-${investigation.id}`}
        aria-describedby={`note-hint-${investigation.id}`}
        className="input"
        rows={3}
        aria-required={!!why}
        value={note}
        disabled={!decidable}
        onChange={(event) => setNote(event.target.value)}
      />
      <div className={styles.reviewActions}>
        {state === "failed" ? (
          <Link className="btn primary large" to={correctionHref}>
            Review by hand
          </Link>
        ) : (
          <button
            type="button"
            className="btn primary large"
            disabled={!decidable || missing || busy}
            onClick={() => approve.mutate()}
          >
            <ShieldCheck size={16} aria-hidden />
            {approveLabel(context)}
          </button>
        )}
        <button
          type="button"
          className="btn large"
          disabled={!decidable || busy}
          onClick={() => reject.mutate()}
        >
          Reject finding
        </button>
        {state !== "failed" && (
          <Link className="btn quiet large" to={correctionHref}>
            Correct manually
          </Link>
        )}
      </div>
      {approve.isError && <ErrorNotice error={approve.error} title="Approval not saved" />}
      {reject.isError && <ErrorNotice error={reject.error} title="Rejection not saved" />}
    </section>
  );
}

/** Why the server will refuse an approval without a written reason, or undefined when a note is optional. */
function reasonRequired({
  investigation,
  value,
  documents,
}: InvestigationContext): string | undefined {
  if (investigation.verdict === "insufficient_evidence") return undefined;
  const unclear = [value?.document_id, investigation.proposed_document_id].some(
    (id) => documents.find((document) => document.id === id)?.identity?.kind === "ambiguous",
  );
  if (unclear) return "it is unclear whether the document is the current version of the quote";
  if (investigation.binding === "restated") {
    return "the agent judged a different value than the one the complaint asked about";
  }
  if (investigation.binding === "mismatched") {
    return "the complaint names a different option or document than the value its amount matched";
  }
  if (proposalState(investigation) === "warnings") return "some warnings are still open";
  if (investigation.binding === "none" && investigation.complaint) {
    return "the complaint did not match any value the model read";
  }
  return undefined;
}

/** A competing amount on the questioned value's own line is the value being replaced, which is expected. */
function explained(check: Check, questionedLine?: string): Check {
  if (check.name !== "competing_value" || !questionedLine) return check;
  if (!check.detail.includes(questionedLine)) return check;
  return { ...check, detail: `${check.detail} That line is the value under question.` };
}

/** Open warnings, the second reader and the checks summary: what is still uncertain, kept beside the approval. */
function Doubts({ context, pinned }: { context: InvestigationContext; pinned: Pinned[] }) {
  const { investigation, value } = context;
  const checks = investigation.proposal_checks;
  const { code } = splitChecks(checks);
  const warnings = code
    .filter(needsAttention)
    .map((check) => explained(check, value?.evidence?.line_id));
  const passed = code.filter((check) => check.passed === true).length;
  const na = code.filter((check) => check.passed === null).length;
  if (checks.length === 0) return null;
  return (
    <div className={styles.doubts}>
      {warnings.length > 0 && (
        <div className={styles.warnings}>
          <h3 className={styles.warnTitle}>
            <TriangleAlert size={14} aria-hidden />
            Still uncertain: {warnings.length} open {warnings.length === 1 ? "warning" : "warnings"}
          </h3>
          <ul className={styles.warnList}>
            {warnings.map((check) => (
              <li key={check.name}>
                <span>{readableDetail(check.detail)}</span>
                {pinsIn(check.detail, pinned).map((n) => (
                  <Pin key={n} n={n} />
                ))}
              </li>
            ))}
          </ul>
        </div>
      )}
      <SecondReader checks={checks} compact />
      <details className={`disclosure ${styles.allChecks}`}>
        <summary>
          {warnings.length > 0 ? "Other code checks" : "Code checks"}: {passed} passed
          {na > 0 && `, ${na} not applicable`}
        </summary>
        <ChecksList checks={code.filter((check) => !needsAttention(check))} />
      </details>
    </div>
  );
}

/** The value under review may not be the one the complaint means, so the reviewer must confirm it. */
function ConfirmQuestion({
  context,
  confirmed,
  onConfirm,
}: {
  context: InvestigationContext;
  confirmed: boolean;
  onConfirm: (value: boolean) => void;
}) {
  return (
    <div className={styles.restated}>
      <p>{changedQuestion(context)} Confirm which value the complaint is about.</p>
      <label className={styles.confirm}>
        <input
          type="checkbox"
          checked={confirmed}
          onChange={(event) => onConfirm(event.target.checked)}
        />
        The complaint is about {checkedPlace(context)}
      </label>
    </div>
  );
}

interface OutcomeProps {
  context: InvestigationContext;
  approval?: ApprovalResult;
}

function ReviewOutcome({ context, approval }: OutcomeProps) {
  const { investigation, value } = context;
  const rejected = investigation.review === "rejected";
  const valueHref = `/review/${investigation.account_id}${value ? `?value=${value.id}` : ""}`;
  return (
    <section
      className={`${styles.decision} ${rejected ? styles.rejected : styles.approved}`}
      aria-label="Your decision"
    >
      <span className="eyebrow">{rejected ? "Finding rejected" : "Finding approved"}</span>
      {rejected ? (
        <p className={styles.effect}>No value was changed and no test case was saved.</p>
      ) : (
        <ApprovedOutcome context={context} approval={approval} />
      )}
      {investigation.review_note && (
        <p className="muted">Reviewer&apos;s note: {investigation.review_note}</p>
      )}
      <Link className={styles.next} to={valueHref}>
        {value ? "Open the value in Review" : "Back to the account"}
        <ArrowRight size={14} aria-hidden />
      </Link>
    </section>
  );
}

/** Says what the approval did, from the approval reply or, after a reload, from the stored decision and cases. */
function ApprovedOutcome({ context, approval }: OutcomeProps) {
  const { investigation } = context;
  const values = useValues(investigation.account_id);
  const regressions = useRegressions();
  const decision =
    approval?.decision ??
    values.data?.find((value) => value.decision?.investigation_id === investigation.id)?.decision ??
    context.value?.decision ??
    undefined;
  const created =
    approval?.regression_case ??
    regressions.data?.find((item) => item.investigation_id === investigation.id);
  const { done, noCase } = outcomeWords(context, decision);
  return (
    <>
      <p className={styles.effect}>{done}</p>
      {created ? (
        <CaseLink item={created} />
      ) : (
        <p className="muted">No test case was saved, because {noCase}</p>
      )}
    </>
  );
}

function CaseLink({ item }: { item: RegressionCase }) {
  return (
    <p className={styles.caseLink}>
      Regression case created:{" "}
      <Link to={`/evaluate?tab=regressions#case-${item.id}`}>
        #{item.id} {item.title}
      </Link>
    </p>
  );
}

function outcomeWords(
  { investigation, value, documents }: InvestigationContext,
  decision: Decision | null | undefined,
): { done: string; noCase: string } {
  const before = value && formatAmount(value.value_cents, value.value_text);
  const field = investigation.proposed_field ?? value?.field;
  const target = [field && FIELD_LABELS[field], investigation.proposed_option ?? value?.option_name]
    .filter(Boolean)
    .join(" for ");
  if (investigation.verdict === "insufficient_evidence" || !decision) {
    return {
      done: "Closed as not enough evidence. The value stays in Needs review for a person to settle.",
      noCase: "no value was decided.",
    };
  }
  if (decision.action === "corrected") {
    const after = formatAmount(decision.value_cents, decision.value_text);
    return {
      done: `${target || "Value"} corrected${before ? ` from ${before}` : ""} to ${after ?? "the proposed value"}.`,
      noCase: "the approved amount equals the extracted one.",
    };
  }
  if (decision.action === "approved") {
    return {
      done: `${before ?? "The value"} confirmed as right.`,
      noCase: "the model read the value right, so there is no mistake to test again.",
    };
  }
  const where = documents.find((d) => d.id === investigation.proposed_document_id)?.filename;
  const right = proposed(investigation);
  return {
    done: `${before ?? "The value"} marked as coming from an older version of the quote. The right value${right ? `, ${right},` : ""} is in ${where ?? "another document"}.`,
    noCase:
      "the model read its own document correctly. That document was an older version of the quote.",
  };
}
