import type { EvalRun } from "../../api";
import { readableDetail } from "../../lib/format";
import { columnKeys, formatMetric, humanize, isRatio } from "../../lib/metrics";
import styles from "./Evaluate.module.css";

const isNumeric = (value: unknown) => typeof value === "number" || isRatio(value);

/** Fallback for eval kinds or shapes without a dedicated view: the summary, then every row. */
export function GenericEval({ run }: { run: EvalRun }) {
  const summary = Object.entries(run.summary);
  return (
    <>
      {summary.length > 0 && (
        <details className="disclosure">
          <summary>Show the stored record</summary>
          <dl className={styles.summary}>
            {summary.map(([key, value]) => (
              <div key={key}>
                <dt className="muted">{humanize(key)}</dt>
                <dd className="num">{formatMetric(value)}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
      {run.rows.length > 0 && <RowsTable rows={run.rows} />}
    </>
  );
}

function RowsTable({ rows }: { rows: Record<string, unknown>[] }) {
  const columns = columnKeys(rows);
  return (
    <div className={styles.scroll}>
      <table className="table">
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column} className={isNumeric(rows[0]?.[column]) ? "right" : undefined}>
                {humanize(column)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>
              {columns.map((column) => (
                <td key={column} className={isNumeric(row[column]) ? "right num" : undefined}>
                  {readableDetail(formatMetric(row[column]))}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
