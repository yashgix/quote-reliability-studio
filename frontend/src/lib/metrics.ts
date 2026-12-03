import type { Ratio } from "../api";

export function isRatio(value: unknown): value is Ratio {
  if (typeof value !== "object" || value === null) return false;
  const { count, of } = value as Record<string, unknown>;
  return typeof count === "number" && typeof of === "number";
}

/** "50.9%", or undefined when there is no denominator. */
export function percent({ count, of }: Ratio): string | undefined {
  if (of === 0) return undefined;
  const pct = (count / of) * 100;
  return `${Number.isInteger(pct) ? pct : pct.toFixed(1)}%`;
}

export function formatRatio(ratio: Ratio): string {
  const pct = percent(ratio);
  return `${ratio.count} of ${ratio.of}${pct ? ` (${pct})` : ""}`;
}

export function formatMetric(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (isRatio(value)) return formatRatio(value);
  if (typeof value === "number") return value.toLocaleString("en-US", { maximumFractionDigits: 4 });
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

export function humanize(key: string): string {
  const words = key.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function columnKeys(rows: Record<string, unknown>[]): string[] {
  return [...new Set(rows.flatMap((row) => Object.keys(row)))];
}
