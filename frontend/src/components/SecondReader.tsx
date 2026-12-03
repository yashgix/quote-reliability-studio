import type { Check, Verification } from "../api";
import { readerModel, readerResult, splitChecks, type ReaderResult } from "../lib/reader";
import { readableDetail } from "../lib/format";
import { ChecksList } from "./ChecksList";
import styles from "./SecondReader.module.css";
import { Tag, type Tone } from "./Tag";

const RESULTS: Record<ReaderResult, { label: string; tone: Tone; text: string }> = {
  agrees: {
    label: "Agrees",
    tone: "ok",
    text: "It matched what it read to this amount, and code found those words printed in the right place.",
  },
  disagrees: {
    label: "Disagrees",
    tone: "bad",
    text: "It put this amount under a different option than the model did when it first read the quote.",
  },
  unclear: {
    label: "Unclear",
    tone: "warn",
    text: "It could not match this amount to a label or option that code could find on the page, so the warning stays.",
  },
  failed: {
    label: "Did not run",
    tone: "neutral",
    text: "The second reading failed, so only code checked this value.",
  },
};

const how = (detail: string) =>
  `A different model, ${readerModel(detail)}, read the page without seeing the value under question. Code then checked that the words it named are printed in the right place.`;

interface Props {
  checks: Check[];
  verification?: Verification | null;
  /** Leave out the raw reading, where space is short. */
  compact?: boolean;
}

/** The blind second read, kept apart from the code checks: who read, what it settled, and its own words. */
export function SecondReader({ checks, verification, compact = false }: Props) {
  const outcome = readerResult(checks, verification);
  if (!outcome) return null;
  const { label, tone, text } = RESULTS[outcome.result];
  const settled = splitChecks(checks).reader;
  return (
    <div className={styles.reader}>
      <div className={styles.head}>
        <span className={styles.title}>Second reader</span>
        <Tag tone={tone}>{label}</Tag>
      </div>
      <p>{text}</p>
      {compact ? (
        <details className="disclosure">
          <summary>How the second reader works</summary>
          <p className={styles.how}>{how(outcome.detail)}</p>
        </details>
      ) : (
        <p className={styles.how}>{how(outcome.detail)}</p>
      )}
      {settled.length > 0 && <ChecksList checks={settled} />}
      {!compact && outcome.detail && (
        <details className="disclosure">
          <summary>What it read</summary>
          <p className={styles.raw}>{readableDetail(outcome.detail)}</p>
        </details>
      )}
    </div>
  );
}
