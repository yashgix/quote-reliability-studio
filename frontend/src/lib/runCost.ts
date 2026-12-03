import { formatUsd } from "./format";
import { modelLabel, useHealth, useInvestigations } from "./queries";

/** What one investigation with this model tends to cost, from past runs, and the most it may spend. */
export function useRunCost(model: string | undefined): string | undefined {
  const health = useHealth();
  const investigations = useInvestigations();
  if (!model) return undefined;
  const costs = (investigations.data ?? [])
    .filter((item) => item.model === model && item.status === "done")
    .map((item) => item.cost_usd)
    .toSorted((a, b) => a - b);
  const typical = costs[Math.floor(costs.length / 2)];
  const cap = health.data?.agent?.cost_caps_usd[model];
  const parts = [
    `it uses ${modelLabel(health.data?.models, model)}`,
    typical != null && `usually costs about ${formatUsd(typical)}`,
    cap != null && `never more than ${formatUsd(cap)}`,
  ].filter(Boolean);
  return parts.length > 1
    ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`
    : String(parts[0]);
}
