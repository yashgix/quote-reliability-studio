import { ChevronsUpDown, Search } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Link, useNavigate } from "react-router";
import type { Account } from "../api";
import { accountMatches, accountTitle, openCount, ORIGIN_LABELS } from "../lib/accounts";
import { useAccounts } from "../lib/queries";
import { useEscape } from "../lib/useEscape";
import styles from "./AccountSwitcher.module.css";

/** The account in focus, with a searchable list of every account by its human name and id. */
export function AccountSwitcher({ selected }: { selected: number | undefined }) {
  const accounts = useAccounts();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const navigate = useNavigate();
  const wrap = useRef<HTMLDivElement>(null);
  const listId = useId();
  const current = accounts.data?.find((account) => account.id === selected);
  const close = () => {
    setOpen(false);
    setQuery("");
    setActive(0);
  };
  useEscape(close);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!wrap.current?.contains(event.target as Node)) close();
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [open]);

  const shown = accounts.data?.filter((account) => accountMatches(account, query)) ?? [];
  const optionId = (id: number) => `${listId}-${id}`;
  // Arrow keys move through the filtered list and Enter opens the highlighted account.
  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    const last = shown.length - 1;
    if (event.key === "ArrowDown") setActive(Math.min(active + 1, last));
    else if (event.key === "ArrowUp") setActive(Math.max(active - 1, 0));
    else if (event.key === "Enter" && shown[active]) {
      navigate(`/review/${shown[active].id}`);
      close();
    } else return;
    event.preventDefault();
  };
  return (
    <div className={styles.wrap} ref={wrap}>
      <span className={styles.caption}>Account</span>
      <button
        type="button"
        className={styles.trigger}
        aria-expanded={open}
        aria-controls={listId}
        aria-label={`Account: ${current ? accountTitle(current) : "none chosen"}`}
        disabled={!accounts.data?.length}
        onClick={() => setOpen(!open)}
      >
        <span className={styles.triggerText}>
          <span className={styles.title}>
            {current
              ? accountTitle(current)
              : accounts.isPending
                ? "Loading accounts"
                : accounts.data?.length
                  ? "Choose an account"
                  : "No accounts yet"}
          </span>
          {current && <AccountId account={current} />}
        </span>
        <ChevronsUpDown size={14} aria-hidden />
      </button>
      {open && (
        <div className={styles.popover} id={listId}>
          <label className={styles.search}>
            <Search size={14} aria-hidden />
            <input
              autoFocus
              role="combobox"
              aria-expanded
              aria-controls={`${listId}-list`}
              aria-activedescendant={shown[active] ? optionId(shown[active].id) : undefined}
              placeholder="Find an account"
              aria-label="Find an account"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActive(0);
              }}
              onKeyDown={onKey}
            />
          </label>
          <ul className={styles.list} id={`${listId}-list`} role="listbox" aria-label="Accounts">
            {shown.map((account, index) => (
              <li
                key={account.id}
                id={optionId(account.id)}
                role="option"
                aria-selected={index === active}
              >
                <Link
                  to={`/review/${account.id}`}
                  tabIndex={-1}
                  className={`${styles.option} ${account.id === selected ? styles.current : ""} ${index === active ? styles.active : ""}`}
                  aria-current={account.id === selected ? "true" : undefined}
                  onClick={close}
                >
                  <span className={styles.optionText}>
                    <span className={styles.title}>{accountTitle(account)}</span>
                    <AccountId account={account} />
                  </span>
                  {openCount(account) > 0 && (
                    <span className={styles.flags} title="Current values that need a reviewer">
                      {openCount(account)}
                    </span>
                  )}
                </Link>
              </li>
            ))}
            {shown.length === 0 && <li className={styles.none}>No account matches.</li>}
          </ul>
        </div>
      )}
    </div>
  );
}

function AccountId({ account }: { account: Account }) {
  return <span className={styles.id}>{ORIGIN_LABELS[account.origin]}</span>;
}
