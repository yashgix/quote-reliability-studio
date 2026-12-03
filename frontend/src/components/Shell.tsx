import { NavLink, Outlet, useMatch } from "react-router";
import { openCount } from "../lib/accounts";
import { formatUsd } from "../lib/format";
import { useAccounts, useHealth, useInvestigations } from "../lib/queries";
import { SelectedAccountContext, useRememberedAccount } from "../lib/selectedAccount";
import { AccountSwitcher } from "./AccountSwitcher";
import { ProductMark } from "./ProductMark";
import styles from "./Shell.module.css";

interface NavItem {
  to: string;
  label: string;
  count?: number;
  countLabel: string;
}

/** A light top bar over the whole width: product, the three workflows, the account in focus and the budget. */
export function Shell() {
  const selected = useRememberedAccount(useRouteAccount());
  return (
    <SelectedAccountContext.Provider value={selected}>
      <div className={styles.shell}>
        <header className={styles.topbar}>
          <span className={styles.brand}>
            <ProductMark />
            <span className={styles.name}>Quote Reliability Studio</span>
          </span>
          <Workflows />
          <div className={styles.right}>
            <AccountSwitcher selected={selected} />
            <BudgetIndicator />
          </div>
        </header>
        <ModelAccessProblem />
        <main className={styles.main}>
          <Outlet />
        </main>
      </div>
    </SelectedAccountContext.Provider>
  );
}

/** The account the page is about: from a Review address, or the account an open investigation belongs to. */
function useRouteAccount(): number | undefined {
  const reviewed = Number(useMatch("/review/:accountId/*")?.params.accountId) || undefined;
  const investigationId = Number(useMatch("/investigate/:investigationId")?.params.investigationId);
  const investigations = useInvestigations();
  return reviewed ?? investigations.data?.find((item) => item.id === investigationId)?.account_id;
}

/** The three workflows, each with the number of things waiting in it on the current quote versions. */
function Workflows() {
  const accounts = useAccounts();
  const investigations = useInvestigations();
  const unresolved = accounts.data?.reduce((sum, account) => sum + openCount(account), 0);
  const awaiting = investigations.data?.filter(
    (item) => item.status === "done" && item.review === "pending",
  ).length;
  const items: NavItem[] = [
    { to: "/review", label: "Review", count: unresolved, countLabel: "values to review" },
    { to: "/investigate", label: "Investigate", count: awaiting, countLabel: "findings to decide" },
    { to: "/evaluate", label: "Evaluate", countLabel: "" },
  ];
  return (
    <nav className={styles.nav} aria-label="Main">
      {items.map(({ to, label, count, countLabel }) => (
        <NavLink
          key={to}
          to={to}
          className={({ isActive }) => `${styles.item} ${isActive ? styles.active : ""}`}
        >
          {label}
          {!!count && (
            <span className={`num ${styles.count}`} aria-label={`${count} ${countLabel}`}>
              {count}
            </span>
          )}
        </NavLink>
      ))}
    </nav>
  );
}

function BudgetIndicator() {
  const health = useHealth();
  if (health.isPending) return <div className={styles.budget} />;
  if (health.isError) {
    return (
      <div className={styles.budget}>
        <span className={`${styles.status} ${styles.down}`}>Backend not reachable</span>
      </div>
    );
  }
  const { spent_usd, total_cap_usd, run_cap_usd, ok } = health.data.model_access;
  const used = total_cap_usd > 0 ? Math.min(1, spent_usd / total_cap_usd) : 0;
  return (
    <div className={styles.budget} title={`One run may spend up to ${formatUsd(run_cap_usd)}`}>
      <div
        className={styles.meter}
        role="meter"
        aria-label="Budget spent"
        aria-valuemin={0}
        aria-valuemax={total_cap_usd}
        aria-valuenow={spent_usd}
      >
        <div className={styles.fill} style={{ width: `${used * 100}%` }} />
      </div>
      <span className="num">
        <span className={styles.spent}>{formatUsd(spent_usd)}</span>{" "}
        <span className={styles.of}>of {formatUsd(total_cap_usd)}</span>
      </span>
      {ok && (
        <span className={styles.status}>
          <span className={styles.dot} aria-hidden />
          <span className={styles.statusText}>API key set</span>
        </span>
      )}
    </div>
  );
}

/** A key or backend problem stops paid work, so it gets a full-width line under the bar at every width. */
function ModelAccessProblem() {
  const health = useHealth();
  if (health.isError) {
    return (
      <p className={styles.problem} role="status">
        The backend is not reachable. Start it on 127.0.0.1:8000.
      </p>
    );
  }
  if (!health.data || health.data.model_access.ok) return null;
  return (
    <p className={styles.problem} role="status">
      {health.data.model_access.problem ??
        "Model access is not set up, so nothing new can be extracted."}
    </p>
  );
}
