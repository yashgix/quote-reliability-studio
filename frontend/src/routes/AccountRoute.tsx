import { useEffect, useRef } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { ApiError, type Account, type Value } from "../api";
import { EmptyState, ErrorNotice, Notice, SkeletonRows } from "../components/Feedback";
import { PageHeader } from "../components/PageHeader";
import { AccountSummary } from "../components/review/AccountSummary";
import { ComparisonTable } from "../components/review/ComparisonTable";
import { DocumentStrip } from "../components/review/DocumentStrip";
import { EvidencePanel } from "../components/review/EvidencePanel";
import { ExtractionBar } from "../components/review/ExtractionBar";
import {
  DropZone,
  UploadDrop,
  UploadStatus,
  useUpload,
  type Upload,
} from "../components/review/UploadDrop";
import { PageImage } from "../components/PageImage";
import { StatusBar } from "../components/StatusBar";
import { accountTitle } from "../lib/accounts";
import { buildColumns, readingOrder } from "../lib/comparison";
import { incompleteExtraction } from "../lib/extraction";
import { formatAmount, formatDateTime, lineNumber } from "../lib/format";
import { countByStatus, FIELD_LABELS, unresolvedByVersion } from "../lib/labels";
import { useAccount, useValues } from "../lib/queries";
import { useShortcut } from "../lib/useShortcut";
import styles from "./AccountRoute.module.css";

export function AccountRoute() {
  const accountId = Number(useParams().accountId);
  const account = useAccount(accountId);
  if (account.isPending) return <SkeletonRows rows={6} />;
  if (account.isError) {
    return (
      <div className={styles.missing}>
        <ErrorNotice error={account.error} title="Account not loaded" />
        <Link to="/review">Back to Review</Link>
      </div>
    );
  }
  return <AccountView key={account.data.id} account={account.data} />;
}

const isNotFound = (error: unknown) => error instanceof ApiError && error.status === 404;

/** The unresolved value after `current` in the queue, wrapping to the first. */
function nextInQueue(queue: Value[], current: number | undefined): Value | undefined {
  const at = queue.findIndex((value) => value.id === current);
  return queue[at + 1] ?? queue[0];
}

/** Values from an older run while a new extraction runs: they are about to be replaced. */
function previousRun(account: Account, values: Value[] | undefined): boolean {
  const run = account.latest_run;
  return run?.status === "running" && !!values?.some((value) => value.run_id !== run.id);
}

function AccountView({ account }: { account: Account }) {
  const values = useValues(account.id);
  const upload = useUpload(account.id);
  const [params, setParams] = useSearchParams();
  const selectedId = Number(params.get("value")) || undefined;
  const selected = values.data?.find((value) => value.id === selectedId);
  const ordered = readingOrder(buildColumns(account.documents, values.data ?? []));
  const { current, superseded } = unresolvedByVersion(ordered, account.documents);
  // The current quote's open values come first; a superseded version's follow as history.
  const queue = [...current, ...superseded];
  const stale = previousRun(account, values.data);
  const incomplete = incompleteExtraction(account, values.data?.length);
  const title = accountTitle(account);

  const select = (value: Value) => setParams({ value: String(value.id) });
  const close = () => setParams({});
  const setCorrecting = (on: boolean) =>
    setParams(on ? { value: String(selectedId), mode: "correct" } : { value: String(selectedId) });
  const reviewNext = () => {
    const next = nextInQueue(queue, selectedId);
    if (next) select(next);
  };
  useShortcut("n", queue.length > 0 ? reviewNext : undefined);

  return (
    <div
      className={`${styles.layout} ${selected || account.documents.length > 0 ? styles.withPanel : ""}`}
    >
      <DropZone upload={upload} label={`Drop PDFs to add them to ${title}`}>
        <div className={styles.content}>
          <PageHeader
            crumbs={[{ label: "Review", to: "/review" }]}
            title={title}
            meta={<AccountSummary account={account} values={values.data} compact={!!selected} />}
            actions={
              queue.length > 0 && (
                <button
                  type="button"
                  className="btn primary large"
                  onClick={reviewNext}
                  aria-keyshortcuts="n"
                >
                  {current.length > 0
                    ? `Review unresolved (${current.length})`
                    : `Review superseded (${superseded.length})`}
                  <kbd aria-hidden>N</kbd>
                </button>
              )
            }
          />
          {incomplete && <Notice tone="warn">{incomplete}</Notice>}
          {selected ? (
            <CompactSources account={account} />
          ) : (
            <Sources account={account} upload={upload} />
          )}
          <section className={styles.comparison} aria-label="Comparison">
            <div className={styles.comparisonHead}>
              <div className={styles.comparisonTitle}>
                <h2>{stale ? "Previous extraction" : "Quote comparison"}</h2>
                {!!values.data?.length && !selected && (
                  <p className="meta">Select any amount to see the line it was read from.</p>
                )}
              </div>
              {values.data && <VersionCounts values={values.data} documents={account.documents} />}
            </div>
            {stale && account.latest_run && (
              <Notice tone="warn">
                A new extraction started {formatDateTime(account.latest_run.started_at)}. These are
                the results of the previous run. The new run replaces them when it finishes, so wait
                for it before deciding.
              </Notice>
            )}
            {values.isPending && <SkeletonRows rows={6} />}
            {values.isError && !isNotFound(values.error) && (
              <ErrorNotice error={values.error} title="Values not loaded" />
            )}
            {(values.data?.length === 0 || isNotFound(values.error)) && (
              <EmptyState>
                The comparison appears here once extraction has read the numbers from these quotes.
              </EmptyState>
            )}
            {!!values.data?.length && (
              <ComparisonTable
                stale={stale}
                documents={account.documents}
                values={values.data}
                selectedId={selectedId}
                onSelect={select}
              />
            )}
          </section>
        </div>
      </DropZone>
      {!selected && account.documents.length > 0 && (
        <DocumentDesk account={account} next={queue[0]} onOpen={select} />
      )}
      {selected && (
        <EvidencePanel
          key={selected.id}
          value={selected}
          values={values.data ?? []}
          documents={account.documents}
          accountId={account.id}
          correcting={params.get("mode") === "correct"}
          onCorrecting={setCorrecting}
          onNextUnresolved={queue.length > 0 ? reviewNext : undefined}
          onClose={close}
        />
      )}
    </div>
  );
}

/**
 * With no value open, the page beside the comparison shows the next value to review on its page, so the document
 * stays the centre of the screen; with nothing to review it shows the current quote's first page.
 */
function DocumentDesk({
  account,
  next,
  onOpen,
}: {
  account: Account;
  next?: Value;
  onOpen: (value: Value) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const evidence = next?.evidence;
  const document =
    account.documents.find((d) => d.id === evidence?.document_id) ??
    account.documents.find((d) => d.superseded_by == null) ??
    account.documents[0];
  const page = evidence?.page ?? 1;
  useEffect(() => {
    const target = scroller.current?.querySelector<HTMLElement>("[data-evidence-box]");
    const area = scroller.current;
    if (target && area) area.scrollTop = target.offsetTop - area.clientHeight / 3;
  }, [next?.id]);
  if (!document) return null;
  const amount = next && formatAmount(next.value_cents, next.value_text);
  return (
    <aside className={styles.desk} aria-label="Document">
      <div className={styles.deskHead}>
        {next ? (
          <>
            <span className={styles.deskLabel}>Next to review</span>
            <span className={styles.deskValue}>
              {FIELD_LABELS[next.field]} · {next.option_name}
              <strong className="num"> {amount ?? "left empty"}</strong>
            </span>
            <button type="button" className="btn" onClick={() => onOpen(next)}>
              Open its evidence
            </button>
          </>
        ) : (
          <span className={styles.deskValue}>Nothing unresolved on the current quote.</span>
        )}
      </div>
      <div ref={scroller} className={styles.deskPaper}>
        <PageImage
          document={document}
          page={page}
          box={evidence?.bbox ?? evidence?.line_bbox}
          band={evidence?.line_bbox}
        />
      </div>
      <p className="meta num">
        {document.filename}, page {page} of {document.page_count}
        {evidence && `, line ${lineNumber(evidence.line_id)}`}
      </p>
    </aside>
  );
}

/** Documents, then the run that read them: the inputs above the results. */
function Sources({ account, upload }: { account: Account; upload: Upload }) {
  return (
    <section className={styles.sources} aria-label="Sources">
      <h2 className="sr-only">Documents</h2>
      {account.documents.length === 0 ? (
        <UploadDrop upload={upload} />
      ) : (
        <DocumentStrip
          accountOrigin={account.origin}
          documents={account.documents}
          upload={upload}
        />
      )}
      <UploadStatus upload={upload} />
      {account.documents.length > 0 && <ExtractionBar key={account.id} account={account} />}
    </section>
  );
}

/** While the evidence panel is open, the sources shrink to one line so the table stays in view. */
function CompactSources({ account }: { account: Account }) {
  const run = account.latest_run;
  const count = account.documents.length;
  return (
    <p className={styles.compactSources}>
      {count} {count === 1 ? "document" : "documents"}
      {run?.finished_at && ` · extracted ${formatDateTime(run.finished_at)}`}
    </p>
  );
}

/** Status of the current quote's values; a superseded version's open values are counted apart, as history. */
function VersionCounts({
  values,
  documents,
}: {
  values: Value[];
  documents: Account["documents"];
}) {
  const old = new Set(documents.filter((d) => d.superseded_by != null).map((d) => d.id));
  const { superseded } = unresolvedByVersion(values, documents);
  const current = values.filter((value) => !old.has(value.document_id));
  return (
    <div className={styles.counts}>
      <StatusBar counts={countByStatus(current)} legend />
      {old.size > 0 && (
        <p className="meta">
          {superseded.length > 0
            ? `Superseded version: ${superseded.length} more unresolved, kept for history and queued after the current quote.`
            : "Superseded version: nothing unresolved."}
        </p>
      )}
    </div>
  );
}
