import { Check, Minus, X } from "lucide-react";
import type { CSSProperties } from "react";
import type { Ratio } from "../../api";
import type { ResultColumn } from "../../lib/overview";
import { agentAnswers, targetRows, type TargetRow } from "../../lib/targets";
import { Annotations } from "./Annotations";
import styles from "./Targets.module.css";

const VERDICTS = {
  met: { Icon: Check, label: "Met", tone: styles.met },
  "not met": { Icon: X, label: "Not met", tone: styles.missed },
  "not measured": { Icon: Minus, label: "Not measured", tone: styles.unmeasured },
} as const;

const CHANGE_WORDS = {
  better: "That is fewer than the old code.",
  worse: "That is more than the old code.",
  same: "That is the same as the old code.",
};

/** One mark per case, so a denominator is visible; filled marks are the cases counted. Text sits beside it. */
interface UnitsProps {
  ratio: Ratio;
  kind: "bad" | "warn" | "neutral";
  /** A target share, drawn as a line after that many marks. */
  limit?: number;
}

export function Units({ ratio, kind, limit }: UnitsProps) {
  const dots = ratio.of <= 24;
  const rows = dots ? 1 : 3;
  const limitColumns = limit == null ? undefined : Math.round((limit * ratio.of) / rows);
  return (
    <span className={`${dots ? styles.dots : styles.waffle} ${styles[kind]}`} aria-hidden>
      {Array.from({ length: ratio.of }, (_, index) => (
        <i key={index} className={index < ratio.count ? styles.filled : undefined} />
      ))}
      {limitColumns != null && (
        <span className={styles.limit} style={{ "--at": limitColumns } as CSSProperties} />
      )}
    </span>
  );
}

const plain = (ratio: Ratio) => `${ratio.count} of ${ratio.of}`;

/** Bad results first, as the Evaluate page promises; equal verdicts keep their listed order. */
const ORDER: Record<TargetRow["verdict"], number> = { "not met": 0, "not measured": 1, met: 2 };

/** Each target with its verdict in words, the old and new counts as units, and the change between. */
export function Targets({ columns }: { columns: ResultColumn[] }) {
  const rows = targetRows(columns).toSorted((a, b) => ORDER[a.verdict] - ORDER[b.verdict]);
  const answers = agentAnswers(columns);
  const who = {
    old: columns.length > 1 ? (columns[0]?.short ?? columns[0]?.label ?? "Old code") : undefined,
    now: columns.length > 1 ? "New code" : "Result",
  };
  return (
    <div className={styles.targets}>
      <ol className={styles.list}>
        {rows.map((row) => (
          <TargetItem key={row.target} row={row} who={who} />
        ))}
      </ol>
      {answers.now && answers.verdicts && (
        <p className={styles.context}>
          The official score: the agent gave the right answer in {plain(answers.verdicts)} cases,
          and the right answer with the right value in {plain(answers.now)}
          {answers.old && ` (the old code: ${plain(answers.old)})`}. Notes on how the agent runs
          went, including any rerun, are shown with the agent target above.
        </p>
      )}
    </div>
  );
}

interface ItemProps {
  row: TargetRow;
  who: { old?: string; now: string };
}

function TargetItem({ row, who }: ItemProps) {
  const compared = who.old !== undefined;
  const { Icon, label, tone } = VERDICTS[row.verdict];
  const kind = row.verdict === "not met" ? "bad" : "neutral";
  return (
    <li className={styles.item}>
      <div className={styles.head}>
        <span className={`${styles.verdict} ${tone}`}>
          <Icon size={13} strokeWidth={2.5} aria-hidden />
          {label}
        </span>
        <span className={styles.target}>{row.target}</span>
      </div>
      <div className={styles.measure}>
        <span className={styles.measureName}>{row.measure}</span>
        {compared && row.old && (
          <span className={styles.line}>
            <span className={styles.who}>{who.old}</span>
            <Units ratio={row.old} kind="neutral" limit={row.limit} />
            <span className="num">{plain(row.old)}</span>
          </span>
        )}
        {compared && !row.old && row.oldMissing && (
          <span className={styles.line}>
            <span className={styles.who}>{who.old}</span>
            <span className="meta">{row.oldMissing}</span>
          </span>
        )}
        {row.now && (
          <span className={styles.line}>
            <span className={styles.who}>{who.now}</span>
            <Units ratio={row.now} kind={kind} limit={row.limit} />
            <span className={`num ${styles.now}`}>{plain(row.now)}</span>
          </span>
        )}
        <span className={styles.reason}>
          {row.reason}
          {compared && row.change && row.old && ` ${CHANGE_WORDS[row.change]}`}
        </span>
        {row.annotations && row.annotations.length > 0 && (
          <details className={`disclosure ${styles.notes}`}>
            <summary>Notes added later ({row.annotations.length})</summary>
            <Annotations annotations={row.annotations} />
          </details>
        )}
      </div>
    </li>
  );
}
