import { Fragment, useEffect, useRef } from "react";
import type { Document, Value } from "../../api";
import { buildColumns, type Column } from "../../lib/comparison";
import { formatAmount, formatDateTime, formatVersionDate, readableDetail } from "../../lib/format";
import { valueIssue } from "../../lib/issues";
import {
  displayStatus,
  FIELD_GROUPS,
  FIELD_LABELS,
  shownAmount,
  STATUS_LABELS,
  type DisplayStatus,
} from "../../lib/labels";
import { revealColumn, useOverflow } from "../../lib/useOverflow";
import { StatusMark } from "../StatusMark";
import { Tooltip } from "../Tooltip";
import styles from "./ComparisonTable.module.css";

interface Props {
  documents: Document[];
  values: Value[];
  selectedId?: number;
  onSelect: (value: Value) => void;
  /** The values come from a run that a newer one is replacing. */
  stale?: boolean;
}

const LEGEND: DisplayStatus[] = ["verified", "needs_review", "discrepancy", "missing", "approved"];

export function ComparisonTable({ documents, values, selectedId, onSelect, stale }: Props) {
  const columns = buildColumns(documents, values);
  const versioned = documents.some((document) => document.superseded_by != null);
  const head: HeadOptions = {
    versioned,
    carrier: new Set(documents.map((document) => document.carrier)).size > 1,
    filename: documents.length > 1,
  };
  // Few columns stay near their labels instead of spreading across a wide screen.
  const width = [undefined, styles.narrowOne, styles.narrowTwo][columns.length] ?? "";
  const scroller = useRef<HTMLDivElement>(null);
  const overflow = useOverflow(scroller);

  useEffect(() => {
    const element = scroller.current;
    const cell = element?.querySelector('[aria-pressed="true"]')?.closest("td");
    const sticky = element?.querySelector<HTMLElement>("thead th");
    if (element && cell) revealColumn(element, cell, sticky?.offsetWidth ?? 0);
    cell?.scrollIntoView?.({ block: "nearest" });
  }, [selectedId]);

  return (
    <div className={`${styles.wrap} ${width} ${stale ? styles.stale : ""}`}>
      <div
        className={`frame ${styles.scrollArea} ${overflow.left ? styles.scrolledLeft : ""} ${overflow.right ? styles.moreRight : ""}`}
      >
        <div ref={scroller} className={styles.scroll}>
          <table className={`table ${styles.table}`}>
            <thead>
              <tr>
                <th scope="col" className={styles.fieldHead}>
                  <span className="sr-only">Field</span>
                </th>
                {columns.map((column) => (
                  <ColumnHead key={column.key} column={column} head={head} />
                ))}
              </tr>
            </thead>
            <tbody>
              {FIELD_GROUPS.map((group) => (
                <Fragment key={group.label}>
                  <tr className={styles.groupRow}>
                    <th scope="rowgroup" colSpan={columns.length + 1} className="eyebrow">
                      <span className={styles.groupLabel}>{group.label}</span>
                    </th>
                  </tr>
                  {group.fields.map((field) => (
                    <tr key={field} className={field === "total" ? styles.totalRow : undefined}>
                      <th scope="row" className={styles.rowHead}>
                        {FIELD_LABELS[field]}
                      </th>
                      {columns.map((column) => {
                        const value = column.values[field];
                        return (
                          <td key={column.key} className={cellClass(column)}>
                            {value ? (
                              <ValueCell
                                place={`${FIELD_LABELS[field]}, ${column.optionName}${isSuperseded(column) ? " (superseded)" : ""}`}
                                value={value}
                                selected={value.id === selectedId}
                                onSelect={() => onSelect(value)}
                              />
                            ) : (
                              <span className={styles.absent}>
                                <StatusMark status="missing" />
                              </span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <div className={styles.foot}>
        <ul className={styles.legend} aria-label="Status legend">
          {LEGEND.map((status) => (
            <li key={status}>
              <StatusMark status={status} showLabel />
            </li>
          ))}
          {values.some((value) => value.investigation) && (
            <li className={styles.legendAgent}>
              <span className={styles.agentDot} aria-hidden />
              An agent investigated it
            </li>
          )}
        </ul>
        {overflow.right && <p className={styles.scrollHint}>Scroll for more columns</p>}
      </div>
    </div>
  );
}

const isSuperseded = (column: Column) => column.document.superseded_by != null;

const cellClass = (column: Column) =>
  `${styles.cellTd} ${isSuperseded(column) ? styles.superseded : ""}`;

/** Version state and date, so two columns of the same quote number can be told apart. */
function versionLine(document: Document, versioned: boolean): string | undefined {
  const date = document.version_date ? formatVersionDate(document.version_date) : undefined;
  if (!versioned) return date;
  const state = document.superseded_by != null ? "Superseded" : "Current";
  return date ? `${state} · ${date}` : state;
}

/** Which lines a column head needs: the carrier and file only when columns differ in them. */
interface HeadOptions {
  versioned: boolean;
  carrier: boolean;
  filename: boolean;
}

function ColumnHead({ column, head }: { column: Column; head: HeadOptions }) {
  const { document } = column;
  const { versioned } = head;
  const version = versionLine(document, versioned);
  const old = isSuperseded(column);
  return (
    <th scope="col" className={`${styles.columnHead} ${old ? styles.supersededHead : ""}`}>
      {head.carrier && (
        <span className={styles.carrier}>{document.carrier ?? "Carrier not found"}</span>
      )}
      <span className={styles.option}>{column.optionName}</span>
      {version && (
        <span
          className={`${styles.version} ${old ? styles.versionOld : versioned ? styles.versionCurrent : ""}`}
        >
          {version}
        </span>
      )}
      {head.filename && (
        <span className={styles.filename} title={document.filename}>
          {document.filename}
        </span>
      )}
    </th>
  );
}

const clip = (text: string) => (text.length > 220 ? `${text.slice(0, 217)}…` : text);

function statusTip(value: Value, status: DisplayStatus): string {
  const issue = valueIssue(value);
  if (issue) return clip(`${issue.title}. ${readableDetail(issue.reason)}`);
  const decision = value.decision;
  if (status !== "approved" || !decision) return STATUS_LABELS[status];
  const verb = decision.action === "corrected" ? "Corrected" : "Approved";
  const note = decision.note ? ` Note: ${decision.note}` : "";
  return `${verb} by reviewer, ${formatDateTime(decision.created_at)}.${note}`;
}

interface CellProps {
  /** Field and column, so the button names what it opens. */
  place: string;
  value: Value;
  selected: boolean;
  onSelect: () => void;
}

function ValueCell({ place, value, selected, onSelect }: CellProps) {
  const status = displayStatus(value);
  const { cents, text } = shownAmount(value);
  const amount = formatAmount(cents, text);
  const issue = amount ? undefined : valueIssue(value);
  const investigation = value.investigation;
  const label = [
    `${place}: ${amount ?? issue?.cellLabel ?? "empty"}`,
    STATUS_LABELS[status].toLowerCase(),
    investigation && `investigation #${investigation.id}`,
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <button
      type="button"
      className={`${styles.cell} ${styles[status] ?? ""} ${selected ? styles.selected : ""}`}
      aria-pressed={selected}
      aria-label={label}
      onClick={onSelect}
    >
      {investigation && (
        <span className={styles.agentDot} title={`Investigation #${investigation.id}`} />
      )}
      {amount ? (
        <span className={styles.amount}>{amount}</span>
      ) : (
        <span className={styles.issue}>{issue?.cellLabel ?? "Empty"}</span>
      )}
      <Tooltip content={statusTip(value, status)}>
        <StatusMark status={status} />
      </Tooltip>
    </button>
  );
}
