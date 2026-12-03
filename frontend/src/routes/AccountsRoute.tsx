import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Plus, Search } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { api, type Account, type Value } from "../api";
import { EmptyState, ErrorNotice, SkeletonRows } from "../components/Feedback";
import { PageHeader } from "../components/PageHeader";
import { StatusBar } from "../components/StatusBar";
import { QueueChart } from "../components/review/QueueChart";
import { StatusMark } from "../components/StatusMark";
import { OriginTag, Tag } from "../components/Tag";
import { accountMatches, accountTitle, documentSummary } from "../lib/accounts";
import { accountStage, byUrgency, type Stage } from "../lib/extraction";
import { moveTab } from "../lib/focus";
import { formatDateTime } from "../lib/format";
import { countByStatus, standingValues, unresolvedByVersion } from "../lib/labels";
import { keys, useAccounts, useValuesOf } from "../lib/queries";
import styles from "./AccountsRoute.module.css";

type Filter = "all" | "attention" | "waiting" | "clear";

const FILTERS: { id: Filter; label: string; stages?: Stage[] }[] = [
  { id: "all", label: "All" },
  { id: "attention", label: "Needs attention", stages: ["attention", "failed", "incomplete"] },
  { id: "waiting", label: "Not extracted", stages: ["not_extracted", "running"] },
  { id: "clear", label: "All clear", stages: ["clear"] },
];

interface Row {
  account: Account;
  stage: Stage;
  values?: Value[];
}

export function AccountsRoute() {
  const accounts = useAccounts();
  const [creating, setCreating] = useState(false);
  return (
    <>
      <PageHeader
        title="Review"
        meta="Each account holds one client's quote PDFs. The model reads every number from them, and code checks each one against the line it came from. You decide what the checks could not."
        actions={
          <button type="button" className="btn primary large" onClick={() => setCreating(true)}>
            <Plus size={16} aria-hidden />
            New account
          </button>
        }
      />
      {creating && <CreateAccountForm onCancel={() => setCreating(false)} />}
      {accounts.isPending && <SkeletonRows rows={6} />}
      {accounts.isError && <ErrorNotice error={accounts.error} />}
      {accounts.data?.length === 0 && (
        <EmptyState>
          No accounts yet. Create one with New account, then add the client&apos;s quote PDFs to it.
        </EmptyState>
      )}
      {!!accounts.data?.length && <AccountQueue accounts={accounts.data} />}
    </>
  );
}

function CreateAccountForm({ onCancel }: { onCancel: () => void }) {
  const [name, setName] = useState("");
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const create = useMutation({
    mutationFn: api.createAccount,
    onSuccess: (account) => {
      void queryClient.invalidateQueries({ queryKey: keys.accounts });
      navigate(`/review/${account.id}`);
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (name.trim()) create.mutate(name.trim());
  };

  return (
    <form className={`frame ${styles.create}`} onSubmit={submit}>
      <label className={styles.createField}>
        <span className="label">Client or account name</span>
        <input
          className="input"
          autoFocus
          placeholder="e.g. Harbor Bakery"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <div className={styles.createActions}>
        <button type="submit" className="btn primary" disabled={!name.trim() || create.isPending}>
          Create account
        </button>
        <button type="button" className="btn quiet" onClick={onCancel}>
          Cancel
        </button>
      </div>
      <p className="why">Next you add the quote PDFs and run extraction.</p>
      {create.isError && <ErrorNotice error={create.error} />}
    </form>
  );
}

function AccountQueue({ accounts }: { accounts: Account[] }) {
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const extracted = accounts
    .filter((account) => account.latest_run?.status === "done")
    .map((account) => account.id);
  const values = useValuesOf(extracted);
  const rows: Row[] = accounts
    .map((account) => {
      const accountValues = values.get(account.id);
      return {
        account,
        values: accountValues,
        stage: accountStage(account, accountValues?.length),
      };
    })
    .toSorted(byUrgency);
  const inFilter = (row: Row, id: Filter) =>
    FILTERS.find((item) => item.id === id)?.stages?.includes(row.stage) ?? true;
  const found = rows.filter((row) => accountMatches(row.account, query));
  const shown = found.filter((row) => inFilter(row, filter));

  return (
    <section className={styles.queue} aria-label="Accounts">
      <div className={styles.chart}>
        <QueueChart
          accounts={accounts}
          valuesOf={values}
          loading={values.size < extracted.length}
          onFilter={setFilter}
        />
      </div>
      <div className={styles.toolbar}>
        <div
          className={styles.filters}
          role="tablist"
          aria-label="Filter accounts"
          onKeyDown={(event) => moveTab(event, (index) => setFilter(FILTERS[index]?.id ?? "all"))}
        >
          {FILTERS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              tabIndex={filter === item.id ? 0 : -1}
              aria-selected={filter === item.id}
              className={styles.filter}
              onClick={() => setFilter(item.id)}
            >
              {item.label}
              <span className={styles.filterCount}>
                {found.filter((row) => inFilter(row, item.id)).length}
              </span>
            </button>
          ))}
        </div>
        <label className={styles.search}>
          <Search size={14} aria-hidden />
          <input
            placeholder="Search accounts"
            aria-label="Search accounts"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
      </div>
      {shown.length === 0 ? (
        <p className={styles.none}>
          No account matches this filter.{" "}
          <button
            type="button"
            className="btn quiet"
            onClick={() => {
              setQuery("");
              setFilter("all");
            }}
          >
            Show all accounts
          </button>
        </p>
      ) : (
        <div className={`frame ${styles.tableFrame}`}>
          <table className={`table ${styles.table}`}>
            <thead>
              <tr>
                <th>Account</th>
                <th className={styles.colDocs}>Documents</th>
                <th className={styles.colValues}>Values</th>
                <th>Next step</th>
                <th className={styles.colWhen}>Last extracted</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((row) => (
                <AccountRow key={row.account.id} row={row} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function AccountRow({ row }: { row: Row }) {
  const navigate = useNavigate();
  const { account, values } = row;
  const pages = account.documents.reduce((sum, document) => sum + document.page_count, 0);
  const href = `/review/${account.id}`;
  const standing = values && standingValues(values, account.documents);
  return (
    <tr className="link" onClick={() => navigate(href)}>
      <td>
        <div className={styles.name}>
          <Link to={href} className={styles.title} onClick={(event) => event.stopPropagation()}>
            {accountTitle(account)}
          </Link>
          <span className={styles.sub}>
            <span className={styles.description}>{documentSummary(account)}</span>
            <OriginTag origin={account.origin} />
          </span>
        </div>
      </td>
      <td className={`num ${styles.colDocs}`}>
        {account.documents.length} {account.documents.length === 1 ? "PDF" : "PDFs"}
        <span className="meta"> · {pages} pp</span>
      </td>
      <td className={styles.colValues}>
        {standing?.length ? <ValuesCell values={standing} /> : <span className="meta">{"—"}</span>}
      </td>
      <td className={styles.colNext}>
        <NextStep row={row} />
      </td>
      <td className={`meta ${styles.colWhen}`}>
        {account.latest_run?.finished_at ? formatDateTime(account.latest_run.finished_at) : "—"}
      </td>
    </tr>
  );
}

/** What the account needs next, from the queue stage; "Nothing unresolved" only for a complete run with values. */
function NextStep({ row }: { row: Row }) {
  const { account, stage, values } = row;
  switch (stage) {
    case "not_extracted":
      return <span className={styles.next}>Run extraction</span>;
    case "running":
      return <Tag tone="accent">Extracting</Tag>;
    case "failed":
      return <Tag tone="bad">Extraction failed</Tag>;
    case "incomplete":
      return <Tag tone="warn">Extraction incomplete</Tag>;
    case "attention": {
      const split = values && unresolvedByVersion(values, account.documents);
      const current = split ? split.current.length : account.open_flags;
      return (
        <span className={styles.nextStack}>
          <span className={`${styles.next} ${styles.nextReview}`}>
            <StatusMark status="needs_review" text={`${current} unresolved`} />
            <ArrowRight size={14} aria-hidden />
          </span>
          {!!split?.superseded.length && (
            <span className="meta">
              +{split.superseded.length} more on an older version of the quote
            </span>
          )}
        </span>
      );
    }
    case "clear":
      return values === undefined ? (
        <span className="muted">Extracted</span>
      ) : (
        <StatusMark status="verified" text="Nothing unresolved" />
      );
  }
}

function ValuesCell({ values }: { values: Value[] }) {
  const counts = countByStatus(values);
  const settled = counts.verified + counts.approved;
  return (
    <div className={styles.values}>
      <StatusBar counts={counts} />
      <span className="meta num">
        {settled} of {values.length} settled
      </span>
    </div>
  );
}
