import { Link } from "react-router";
import type { Value } from "../api";
import { currentCounterpart, type Staleness } from "../lib/extraction";
import { useValues } from "../lib/queries";

interface Props {
  value: Value;
  accountId: number;
  stale: Staleness;
}

/** Why a decision on this value is closed, with a way to the value that replaced it. */
export function StaleValue({ value, accountId, stale }: Props) {
  const values = useValues(accountId);
  const current = currentCounterpart(value, values.data);
  const href = current ? `/review/${accountId}?value=${current.id}` : `/review/${accountId}`;
  return (
    <p className="why" role="status">
      {stale.reason}{" "}
      {!stale.replacing && (
        <Link to={href}>
          {current ? "Open current value" : "Open the account's current values"}
        </Link>
      )}
    </p>
  );
}
