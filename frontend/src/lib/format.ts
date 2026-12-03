const dollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});
const dollarsAndCents = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

export function formatCents(cents: number): string {
  return (cents % 100 === 0 ? dollars : dollarsAndCents).format(cents / 100);
}

export function formatAmount(cents?: number | null, text?: string): string | undefined {
  if (cents !== undefined && cents !== null) return formatCents(cents);
  return text;
}

/** Cents from an amount as printed ("$17,820.00"), or undefined when it is not a plain amount. */
export function parseCents(text: string | undefined): number | undefined {
  const match = text?.trim().match(/^\$?(\d[\d,]*)(?:\.(\d{1,2}))?$/);
  if (!match?.[1]) return undefined;
  return Number(match[1].replace(/,/g, "")) * 100 + Number((match[2] ?? "0").padEnd(2, "0"));
}

/** The last money-looking token on a line, used to prefill a correction. */
export function lastAmount(text: string): string | undefined {
  return text.match(/\$?\d[\d,]*(?:\.\d+)?/g)?.at(-1);
}

export function formatUsd(usd: number): string {
  if (usd > 0 && usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

export function formatMs(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

const dateTime = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
export const formatDateTime = (iso: string) => dateTime.format(new Date(iso));

const dateOnly = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

/** Version dates are extracted as printed; ISO dates are shown as "12 Nov 2026", anything else as printed. */
export function formatVersionDate(text: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? dateOnly.format(new Date(`${text}T00:00:00Z`)) : text;
}

export function secondsSince(iso: string, now: number): number {
  return Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
}

/** A short commit hash that keeps markers such as "-dirty". */
export const shortCommit = (commit: string) => commit.replace(/^([0-9a-f]{7})[0-9a-f]*/, "$1");

/** A line id such as "p3L6" reads as its number on the page; the page is named beside it. */
export const lineNumber = (lineId: string) => /^p\d+-?L(\d+)$/.exec(lineId)?.[1] ?? lineId;

const SPECIAL_WORDS: Record<string, string> = { taxes_fees: "taxes and fees" };

// A snake_case word on its own, not part of a file name such as "acme_quote.pdf" or a path.
const SNAKE_WORD = /(?<![\w./-])[a-z]+(?:_[a-z]+)+(?![\w-]|[./]\w)/g;

/**
 * Shorthand in a stored sentence from the server, shown in words: "Line p3L5" reads "Page 3, line 5", status and
 * field names lose their underscores, "discrepancy" becomes a failed check and a raw "Conflict:" prefix
 * is dropped. Only the display changes.
 */
export function readableDetail(text: string): string {
  return text
    .replace(/\b([Ll])ine p(\d+)-?L(\d+)\b/g, (_, l: string, page: string, line: string) =>
      l === "L" ? `Page ${page}, line ${line}` : `page ${page}, line ${line}`,
    )
    .replace(/\bp(\d+)-?L(\d+)\b/g, "page $1, line $2")
    .replace(/^Conflict:\s*(.)/, (_, first: string) => first.toUpperCase())
    .replace(/(:\s+)Conflict:\s*/g, "$1")
    .replace(/\(discrepancy\)/gi, "(a check failed)")
    .replace(/\ba discrepancy\b/gi, "a failed check")
    .replace(/\bdiscrepanc(y|ies)\b/gi, (_, end: string) =>
      end === "y" ? "failed check" : "failed checks",
    )
    .replace(SNAKE_WORD, (word) => SPECIAL_WORDS[word] ?? word.replaceAll("_", " "));
}
