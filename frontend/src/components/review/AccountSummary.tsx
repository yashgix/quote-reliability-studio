import type { Account, Value } from "../../api";
import { accountKey, documentSummary } from "../../lib/accounts";
import { incompleteExtraction } from "../../lib/extraction";
import { OriginTag } from "../Tag";
import styles from "./AccountSummary.module.css";

function extractionState(account: Account, values?: Value[]): string | undefined {
  const run = account.latest_run;
  if (!run) return "Not extracted yet";
  if (run.status === "running") return "Extracting";
  if (run.status === "failed") return "Extraction failed";
  if (incompleteExtraction(account, values?.length)) return "Extraction incomplete";
  return undefined;
}

/**
 * One line under the title: what the account holds, its id and origin, and a run that needs attention. The sample
 * notes can name the expected answer, so they stay closed until asked for.
 */
interface Props {
  account: Account;
  values?: Value[];
  /** Leave out the description, while the evidence panel needs the room. */
  compact?: boolean;
}

export function AccountSummary({ account, values, compact = false }: Props) {
  const key = accountKey(account);
  const state = extractionState(account, values);
  return (
    <div className={styles.summary}>
      {!compact && <span>{documentSummary(account)}</span>}
      <OriginTag origin={account.origin} />
      {state && <span className={styles.state}>{state}</span>}
      {!compact && (key || account.description) && (
        <details className={`disclosure ${styles.notes}`}>
          <summary>Technical details</summary>
          {key && (
            <p>
              Sample id: <span className="mono">{key}</span>
            </p>
          )}
          {account.description && <p>{account.description}</p>}
        </details>
      )}
    </div>
  );
}
