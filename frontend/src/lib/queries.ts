import { skipToken, useQueries, useQuery } from "@tanstack/react-query";
import { api, type Investigation, type ModelInfo, type Value } from "../api";
import { isActive } from "./labels";

export const keys = {
  health: ["health"],
  accounts: ["accounts"],
  account: (id: number) => ["accounts", id],
  values: (accountId: number) => ["values", accountId],
  run: (id: number) => ["runs", id],
  accountRuns: (accountId: number) => ["accounts", accountId, "runs"],
  lines: (documentId: number, page: number) => ["lines", documentId, page],
  complaints: (accountId: number) => ["complaints", accountId],
  investigations: ["investigations"],
  investigation: (id: number) => ["investigations", id],
  regressions: ["regressions"],
  evals: ["evals"],
};

const whileActive = (status: Investigation["status"] | undefined) =>
  status && isActive(status) ? 1000 : false;

export const useHealth = () =>
  useQuery({ queryKey: keys.health, queryFn: api.health, refetchInterval: 30_000 });

export const useAccounts = () => useQuery({ queryKey: keys.accounts, queryFn: api.accounts });

export const useAccount = (id: number | undefined) =>
  useQuery({
    queryKey: keys.account(id ?? 0),
    queryFn: id === undefined ? skipToken : () => api.account(id),
  });

export const useValues = (accountId: number | undefined) =>
  useQuery({
    queryKey: keys.values(accountId ?? 0),
    queryFn: accountId === undefined ? skipToken : () => api.values(accountId),
  });

/** Values of several accounts at once, keyed by account id; accounts still loading are absent. */
export function useValuesOf(accountIds: number[]): Map<number, Value[]> {
  return useQueries({
    queries: accountIds.map((id) => ({ queryKey: keys.values(id), queryFn: () => api.values(id) })),
    combine: (results) =>
      new Map(
        results.flatMap((result, index) => {
          const id = accountIds[index];
          return result.data && id !== undefined ? [[id, result.data] as const] : [];
        }),
      ),
  });
}

export const useRun = (id: number | undefined) =>
  useQuery({
    queryKey: keys.run(id ?? 0),
    queryFn: id === undefined ? skipToken : () => api.run(id),
    refetchInterval: (query) => (query.state.data?.status === "running" ? 1000 : false),
  });

/** Run history, newest first; an API without the endpoint answers 404, which the caller treats as no history. */
export const useAccountRuns = (accountId: number) =>
  useQuery({
    queryKey: keys.accountRuns(accountId),
    queryFn: () => api.runs(accountId),
    retry: false,
  });

export const useLines = (documentId: number, page: number, enabled: boolean) =>
  useQuery({
    queryKey: keys.lines(documentId, page),
    queryFn: enabled ? () => api.lines(documentId, page) : skipToken,
    staleTime: Infinity,
  });

const newestFirst = (items: Investigation[]) =>
  [...items].sort((a, b) => b.created_at.localeCompare(a.created_at));

export const useInvestigations = () =>
  useQuery({
    queryKey: keys.investigations,
    queryFn: async () => newestFirst(await api.investigations()),
    refetchInterval: (query) =>
      query.state.data?.some((item) => isActive(item.status)) ? 2000 : false,
  });

export const useInvestigation = (id: number) =>
  useQuery({
    queryKey: keys.investigation(id),
    queryFn: () => api.investigation(id),
    refetchInterval: (query) => whileActive(query.state.data?.status),
  });

export const useComplaints = (accountId: number | undefined) =>
  useQuery({
    queryKey: keys.complaints(accountId ?? 0),
    queryFn: accountId === undefined ? skipToken : () => api.complaints(accountId),
  });

export const useRegressions = () =>
  useQuery({ queryKey: keys.regressions, queryFn: api.regressions });

export const useEvals = () => useQuery({ queryKey: keys.evals, queryFn: api.evals });

export function defaultModel(
  models: ModelInfo[] | undefined,
  task: ModelInfo["selected_for"][number],
): string | undefined {
  return models?.find((model) => model.selected_for.includes(task))?.id;
}

export function modelLabel(models: ModelInfo[] | undefined, id: string): string {
  return models?.find((model) => model.id === id)?.label ?? id;
}
