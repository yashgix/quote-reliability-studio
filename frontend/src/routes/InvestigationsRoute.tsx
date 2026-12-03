import { Bot, FileSearch, ShieldCheck, Sparkles, type LucideIcon } from "lucide-react";
import { Link, useNavigate } from "react-router";
import type { Account, Investigation } from "../api";
import { EmptyState, ErrorNotice, SkeletonRows } from "../components/Feedback";
import { ReviewState, StateChip } from "../components/investigate/InvestigationBits";
import { PageHeader } from "../components/PageHeader";
import { Tag } from "../components/Tag";
import { accountTitle } from "../lib/accounts";
import { formatDateTime, formatMs, formatUsd } from "../lib/format";
import {
  findingAmounts,
  investigationTitle,
  type InvestigationContext,
} from "../lib/investigationText";
import { isActive } from "../lib/labels";
import { modelLabel, useAccounts, useHealth, useInvestigations, useValuesOf } from "../lib/queries";
import { useSelectedAccount } from "../lib/selectedAccount";
import styles from "./InvestigationsRoute.module.css";

const FLOW: { Icon: LucideIcon; title: string; text: string }[] = [
  {
    Icon: FileSearch,
    title: "A question",
    text: "It starts from a value the checks flagged in Review, or from a broker's complaint.",
  },
  {
    Icon: Sparkles,
    title: "The agent reads",
    text: "It searches and reads the documents, and tests possible values with the same checks.",
  },
  {
    Icon: Bot,
    title: "It proposes an answer",
    text: "Any value it proposes goes through the same checks as the values the model read.",
  },
  {
    Icon: ShieldCheck,
    title: "You decide",
    text: "Nothing changes until you approve. An amount corrected within its own document is saved as a test.",
  },
];

const SECTIONS: { title: string; test: (item: Investigation) => boolean }[] = [
  {
    title: "Awaiting your decision",
    test: (item) => item.status === "done" && item.review === "pending",
  },
  { title: "Running", test: (item) => isActive(item.status) },
  {
    title: "Decided or ended",
    test: (item) =>
      !isActive(item.status) && !(item.status === "done" && item.review === "pending"),
  },
];

export function InvestigationsRoute() {
  const investigations = useInvestigations();
  const accounts = useAccounts();
  const selected = useSelectedAccount();
  const newHref = selected ? `/investigate/new?account=${selected}` : "/investigate/new";
  return (
    <>
      <PageHeader
        title="Investigate"
        meta="An AI agent with strict limits checks one value or complaint against the documents. It proposes an answer with evidence, and you decide."
        actions={
          <Link className="btn primary large" to={newHref}>
            New investigation
          </Link>
        }
      />
      <ol className={styles.flow} aria-label="How an investigation works">
        {FLOW.map(({ Icon, title, text }, index) => (
          <li key={title}>
            <span className={styles.flowIcon}>
              <Icon size={16} aria-hidden />
            </span>
            <span className={styles.flowText}>
              <span className={styles.flowTitle}>
                <span className={styles.flowStep}>{index + 1}</span>
                {title}
              </span>
              <span className="meta">{text}</span>
            </span>
          </li>
        ))}
      </ol>
      {investigations.isPending && <SkeletonRows />}
      {investigations.isError && <ErrorNotice error={investigations.error} />}
      {investigations.data?.length === 0 && (
        <EmptyState action={<Link to={newHref}>Start an investigation</Link>}>
          No investigations yet. Start one from a flagged value in Review or from a complaint.
        </EmptyState>
      )}
      {!!investigations.data?.length &&
        SECTIONS.map(({ title, test }) => {
          const items = investigations.data.filter(test);
          return items.length ? (
            <section key={title} className={styles.section} aria-label={title}>
              <h2 className={styles.sectionTitle}>
                {title} <span className={styles.count}>{items.length}</span>
              </h2>
              <InvestigationTable items={items} accounts={accounts.data ?? []} />
            </section>
          ) : null;
        })}
    </>
  );
}

interface TableProps {
  items: Investigation[];
  accounts: Account[];
}

function InvestigationTable({ items, accounts }: TableProps) {
  const navigate = useNavigate();
  const health = useHealth();
  const values = useValuesOf([...new Set(items.map((item) => item.account_id))]);
  const context = (item: Investigation): InvestigationContext => ({
    investigation: item,
    value: values.get(item.account_id)?.find((value) => value.id === item.value_id),
    documents: accounts.find((account) => account.id === item.account_id)?.documents ?? [],
  });
  return (
    <div className="frame">
      <table className={`table ${styles.table}`}>
        <thead>
          <tr>
            <th>Question and answer</th>
            <th>Account</th>
            <th>Agent</th>
            <th>Review</th>
            <th className="right">Cost</th>
            <th className={styles.when}>Started</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            const account = accounts.find((candidate) => candidate.id === item.account_id);
            return (
              <tr
                key={item.id}
                className="link"
                onClick={() => navigate(`/investigate/${item.id}`)}
              >
                <td className={styles.question}>
                  <Link to={`/investigate/${item.id}`} onClick={(event) => event.stopPropagation()}>
                    {investigationTitle(context(item))}
                  </Link>
                  <span className={styles.headline}>
                    <StateChip investigation={item} />
                    {findingAmounts(context(item))}
                  </span>
                  {item.simulated && (
                    <span className={styles.tagRow}>
                      <Tag>Test complaint</Tag>
                    </span>
                  )}
                </td>
                <td data-label="Account">{account ? accountTitle(account) : "—"}</td>
                <td className="meta" data-label="Agent">
                  {modelLabel(health.data?.models, item.model)}
                  <span className={styles.steps}>
                    {item.tool_calls} tool calls
                    {item.latency_ms != null && ` · ${formatMs(item.latency_ms)}`}
                  </span>
                </td>
                <td data-label="Review">
                  <ReviewState investigation={item} />
                </td>
                <td className="right num" data-label="Cost">
                  {formatUsd(item.cost_usd)}
                </td>
                <td className={`meta ${styles.when}`}>{formatDateTime(item.created_at)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
