import { FileSearch, ShieldCheck, UserCheck } from "lucide-react";
import type { AgentLimits } from "../../api";
import { formatUsd } from "../../lib/format";
import styles from "./AgentPromises.module.css";

const PROMISES = [
  {
    Icon: FileSearch,
    title: "Reads this account's documents",
    text: "It lists, searches and reads their pages. It cannot see any other account.",
  },
  {
    Icon: ShieldCheck,
    title: "Checks its own answer",
    text: "Any value it proposes goes through the same checks as the values the model read.",
  },
  {
    Icon: UserCheck,
    title: "Changes nothing without you",
    text: "Its finding waits for your approval. Only an approval changes a value.",
  },
];

const TOOL_TEXT: Record<string, string> = {
  list_documents: "Lists the account's documents, versions and options.",
  search_documents: "Finds lines that contain a word or an amount.",
  read_page: "Reads every numbered line of one page.",
  get_extraction: "Shows the values the model read, with their checks.",
  check_value: "Runs every check on a possible value and its line.",
  submit_finding: "Ends the run with an answer and its evidence.",
};

interface Props {
  limits?: AgentLimits;
  model?: string;
}

/** What the agent will and will not do, in plain words; its tools and limits for whoever wants them. */
export function AgentPromises({ limits, model }: Props) {
  const cap = model ? limits?.cost_caps_usd[model] : undefined;
  return (
    <aside className={styles.aside} aria-label="What the agent does">
      <span className="eyebrow">What the agent does</span>
      <ul className={styles.promises}>
        {PROMISES.map(({ Icon, title, text }) => (
          <li key={title}>
            <Icon size={16} aria-hidden className={styles.icon} />
            <span>
              <strong>{title}</strong>
              <span className="meta">{text}</span>
            </span>
          </li>
        ))}
      </ul>
      <details className="disclosure">
        <summary>Tools and limits</summary>
        {limits ? (
          <>
            <ul className={styles.tools}>
              {limits.tools.map((tool) => (
                <li key={tool}>
                  <code>{tool}</code>
                  {TOOL_TEXT[tool] && <span className="meta">{TOOL_TEXT[tool]}</span>}
                </li>
              ))}
            </ul>
            <p className="meta">
              It stops after {limits.max_tool_calls} tool calls, {limits.max_turns} model turns or{" "}
              {limits.deadline_s} seconds
              {cap != null && `, and before it would spend more than ${formatUsd(cap)}`}.
            </p>
          </>
        ) : (
          <p className="meta">The server did not report the agent&apos;s limits.</p>
        )}
      </details>
    </aside>
  );
}
