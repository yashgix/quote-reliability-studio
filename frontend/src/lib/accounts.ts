import type { Account, Origin } from "../api";

const GENERATED_NAME = /^synthetic sample\s*/i;

export const ORIGIN_LABELS: Record<Origin, string> = {
  synthetic: "Synthetic sample",
  upload: "Uploaded",
};

type Named = Pick<Account, "name" | "origin" | "documents" | "display_name" | "description">;

const unique = (items: (string | undefined)[]) => [
  ...new Set(items.filter((item): item is string => !!item)),
];

/** The sample id inside a generated name ("dev-03"); undefined for names a person typed. */
export function accountKey(account: Pick<Account, "name">): string | undefined {
  return GENERATED_NAME.test(account.name) ? account.name.replace(GENERATED_NAME, "") : undefined;
}

/** A human name: the API's display name, a typed name, else the carriers or files of its documents. */
export function accountTitle(account: Named): string {
  if (account.display_name) return account.display_name;
  if (!accountKey(account)) return account.name;
  const carriers = unique(account.documents.map((document) => document.carrier));
  if (carriers.length) return carriers.join(" & ");
  const files = unique(
    account.documents.map((document) => document.filename.replace(/\.pdf$/i, "")),
  );
  return files.length ? files.join(", ") : account.name;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The API's description when there is one (sample notes), else what the account holds; used for search. */
export const accountDescription = (account: Named): string =>
  account.description || documentSummary(account);

/** One line on what the account holds, from its documents alone. */
export function documentSummary(account: Named): string {
  const { documents } = account;
  if (documents.length === 0) return "No documents yet";
  const quotes = unique(documents.map((document) => document.quote_number));
  if (quotes.length === 1 && documents.length > 1) {
    return `Quote ${quotes[0]}, ${plural(documents.length, "version")}`;
  }
  if (documents.length === 1) {
    const [only] = documents;
    const pages = plural(only?.page_count ?? 0, "page");
    return quotes[0] ? `Quote ${quotes[0]}, ${pages}` : pages;
  }
  return plural(documents.length, "document");
}

/** Whether a search query matches the account's name, id or description. */
export function accountMatches(account: Named, query: string): boolean {
  const text = [
    accountTitle(account),
    accountKey(account),
    accountDescription(account),
    account.name,
  ]
    .join(" ")
    .toLowerCase();
  return text.includes(query.trim().toLowerCase());
}

/** Values still waiting for a reviewer on the current quote versions; older APIs only report every document. */
export function openCount(account: Pick<Account, "open_flags" | "open_flags_current">): number {
  return account.open_flags_current ?? account.open_flags;
}
