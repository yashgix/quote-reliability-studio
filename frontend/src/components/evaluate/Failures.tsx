import { formatMetric } from "../../lib/metrics";
import styles from "./Evaluate.module.css";

type Row = Record<string, unknown>;

export interface FailureColumn {
  key: string;
  label: string;
  format?: (value: unknown, row: Row) => string;
}

export interface FailureGroup {
  title: string;
  rows: Row[];
  columns: FailureColumn[];
}

/** A closed disclosure listing every row that went wrong, one compact table per group. */
interface Props {
  groups: FailureGroup[];
  /** Open when the failures are the point of the view rather than supporting detail. */
  open?: boolean;
}

export function Failures({ groups, open = false }: Props) {
  const count = groups.reduce((sum, group) => sum + group.rows.length, 0);
  if (count === 0) return <p className="muted">No failures in this run.</p>;
  return (
    <details className={`disclosure ${styles.failures}`} open={open}>
      <summary>Rows that went wrong ({count})</summary>
      {groups
        .filter((group) => group.rows.length > 0)
        .map((group) => (
          <div key={group.title} className={styles.failureGroup}>
            <h4>
              {group.title} ({group.rows.length})
            </h4>
            <div className={styles.scroll}>
              <table className={`table ${styles.compact}`}>
                <thead>
                  <tr>
                    {group.columns.map((column) => (
                      <th key={column.key}>{column.label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {group.rows.map((row, index) => (
                    <tr key={index}>
                      {group.columns.map((column) => (
                        <td key={column.key}>
                          {column.format
                            ? column.format(row[column.key], row)
                            : formatMetric(row[column.key])}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ))}
    </details>
  );
}
