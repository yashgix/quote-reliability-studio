import { ChevronDown, Sparkles, Wrench } from "lucide-react";
import { useState } from "react";
import type { Document, TraceStep } from "../../api";
import { formatMs, formatUsd } from "../../lib/format";
import { modelLabel, useHealth } from "../../lib/queries";
import {
  modelAction,
  modelSaid,
  timeline,
  toolAction,
  toolResult,
  toolsAsked,
  turns,
  type Timed,
} from "../../lib/trace";
import { pinsIn, pinsOnPage, type Pinned } from "../../lib/evidencePins";
import { Pin } from "../Pin";
import { Tag } from "../Tag";
import styles from "./Trace.module.css";

interface Props {
  steps: TraceStep[];
  documents: Document[];
  /** Numbered evidence lines, so a step that read or checked one points at it. */
  pinned?: Pinned[];
  /** The run is still going: a live row closes the list. */
  live?: boolean;
  elapsed?: number;
}

/** The agent's run as turns: each model step, then the tools it called, on one time axis. */
export function Trace({ steps, documents, pinned = [], live = false, elapsed }: Props) {
  if (steps.length === 0 && !live) return <p className="muted">No steps were recorded.</p>;
  const timed = new Map(timeline(steps).map((item) => [item.step, item]));
  return (
    <ol className={styles.trace}>
      {turns(steps).map((turn, index) => (
        <li key={turn.model?.n ?? `t${index}`} className={styles.turn}>
          {turn.model && (
            <StepRow
              timed={timed.get(turn.model)}
              title={modelAction(turn)}
              result={modelSaid(turn) && toolsAsked(turn)}
            />
          )}
          {turn.tools.length > 0 && (
            <ol className={styles.tools}>
              {turn.tools.map((step) => (
                <li key={step.n}>
                  <StepRow
                    timed={timed.get(step)}
                    title={toolAction(step, documents)}
                    result={toolResult(step)}
                    pins={stepPins(step, pinned)}
                  />
                </li>
              ))}
            </ol>
          )}
        </li>
      ))}
      {live && (
        <li className={styles.live} role="status">
          <span className={styles.pulse} aria-hidden />
          <span>Working on the next step{elapsed != null ? `, ${elapsed} s so far` : ""}</span>
        </li>
      )}
    </ol>
  );
}

/** Evidence lines a tool call touched: the page it read, or the line it checked. */
function stepPins(step: TraceStep, pinned: Pinned[]): number[] {
  const input = (step.input ?? {}) as Record<string, unknown>;
  if (step.tool === "read_page") return pinsOnPage(input.document_id, input.page, pinned);
  if (step.tool === "check_value" && typeof input.line_id === "string") {
    return pinsIn(input.line_id, pinned);
  }
  return [];
}

interface RowProps {
  timed?: Timed;
  title: string;
  result?: string;
  pins?: number[];
}

function StepRow({ timed, title, result, pins = [] }: RowProps) {
  const [open, setOpen] = useState(false);
  const health = useHealth();
  if (!timed) return null;
  const { step } = timed;
  const model = step.kind === "model";
  const finding = step.tool === "submit_finding";
  return (
    <div
      className={`${styles.step} ${model ? styles.model : styles.tool} ${finding ? styles.finding : ""}`}
    >
      <button
        type="button"
        className={styles.row}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span className={styles.node}>
          {model ? (
            <Sparkles size={13} aria-label="Model turn" />
          ) : (
            <Wrench size={12} aria-label="Tool call" />
          )}
        </span>
        <span className={styles.main}>
          <span className={styles.title}>{title}</span>
          <span className={styles.meta}>
            {model ? (
              <span>{modelLabel(health.data?.models, step.model ?? "Model")}</span>
            ) : (
              <code className={styles.toolName}>{step.tool}</code>
            )}
            {result && <span className={styles.result}>{result}</span>}
            {pins.length > 0 && (
              <span className={styles.pins}>
                {pins.map((n) => (
                  <Pin key={n} n={n} />
                ))}
              </span>
            )}
            {step.is_error && <Tag tone="bad">Tool error</Tag>}
          </span>
        </span>
        <span className={styles.timing}>
          <span className={styles.lane} aria-hidden>
            <span
              className={styles.span}
              style={{ left: `${timed.start * 100}%`, width: `max(2px, ${timed.width * 100}%)` }}
            />
          </span>
          <span className={`num ${styles.numbers}`}>
            {formatMs(step.ms)}
            {step.cost_usd != null && <span> · {formatUsd(step.cost_usd)}</span>}
          </span>
        </span>
        <ChevronDown size={14} className={styles.chevron} aria-hidden />
      </button>
      {open && <StepDetail timed={timed} />}
    </div>
  );
}

function StepDetail({ timed }: { timed: Timed }) {
  const { step } = timed;
  if (step.kind === "model") {
    return (
      <div className={styles.detail}>
        {step.text && (
          <>
            <span className="eyebrow">Model text</span>
            <pre className={styles.pre}>{step.text}</pre>
          </>
        )}
        <span className="meta num">
          {(step.tokens_in ?? 0).toLocaleString("en-US")} input tokens,{" "}
          {(step.tokens_out ?? 0).toLocaleString("en-US")} output tokens · run total so far{" "}
          {formatUsd(timed.cost)}
        </span>
      </div>
    );
  }
  return (
    <div className={styles.detail}>
      <span className="eyebrow">Input</span>
      <pre className={styles.pre}>{JSON.stringify(step.input, null, 2)}</pre>
      <span className="eyebrow">Output</span>
      <pre className={styles.pre}>{step.output_summary || "No output."}</pre>
    </div>
  );
}
