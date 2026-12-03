import type { Document, Field, TraceStep, Verdict } from "../api";
import { lineNumber, readableDetail } from "./format";
import { FIELD_LABELS, STATUS_LABELS, VERDICT_LABELS } from "./labels";

/** One model turn and the tool calls it asked for. */
export interface Turn {
  model?: TraceStep;
  tools: TraceStep[];
}

/** A step placed on the run's time axis, as fractions of the whole run. */
export interface Timed {
  step: TraceStep;
  start: number;
  width: number;
  /** Spend up to and including this step. */
  cost: number;
}

type Input = Record<string, unknown>;

const text = (value: unknown) => (typeof value === "string" ? value : undefined);
const num = (value: unknown) => (typeof value === "number" ? value : undefined);

/** Splits a flat trace into turns: each model step owns the tool calls that follow it. */
export function turns(steps: TraceStep[]): Turn[] {
  const result: Turn[] = [];
  for (const step of steps) {
    const last = result.at(-1);
    if (step.kind === "model" || !last)
      result.push({ model: step.kind === "model" ? step : undefined, tools: [] });
    if (step.kind === "tool") result.at(-1)?.tools.push(step);
  }
  return result;
}

/** Where each step sits in time and what the run had spent by then. */
export function timeline(steps: TraceStep[]): Timed[] {
  const total = steps.reduce((sum, step) => sum + step.ms, 0) || 1;
  let elapsed = 0;
  let spent = 0;
  return steps.map((step) => {
    const timed = {
      step,
      start: elapsed / total,
      width: step.ms / total,
      cost: spent + (step.cost_usd ?? 0),
    };
    elapsed += step.ms;
    spent = timed.cost;
    return timed;
  });
}

function documentName(documents: Document[], id: unknown): string {
  const document = documents.find((candidate) => candidate.id === num(id));
  return document?.filename ?? (id == null ? "a document" : `document ${String(id)}`);
}

const fieldName = (field: unknown) => FIELD_LABELS[field as Field] ?? text(field) ?? "value";

/** What a tool call did, in plain words. */
export function toolAction(step: TraceStep, documents: Document[]): string {
  const input = (step.input ?? {}) as Input;
  const doc = () => documentName(documents, input.document_id);
  switch (step.tool) {
    case "list_documents":
      return "Listed the documents in the account";
    case "search_documents": {
      const where = input.document_id == null ? "all documents" : doc();
      return `Searched ${where} for “${text(input.query) ?? ""}”`;
    }
    case "read_page":
      return `Read page ${String(input.page ?? "?")} of ${doc()}`;
    case "get_extraction": {
      const option = text(input.option_name);
      return `Looked up the values the model read in ${doc()}${option ? `, option ${option}` : ""}`;
    }
    case "check_value":
      return `Ran every check on ${text(input.value_text) ?? "a value"} as the ${fieldName(input.field).toLowerCase()} of ${text(input.option_name) ?? "the option"}, line ${lineNumber(text(input.line_id) ?? "?")}`;
    case "submit_finding": {
      const verdict =
        VERDICT_LABELS[input.verdict as Verdict] ?? text(input.verdict) ?? "a finding";
      return `Gave its answer: ${verdict}`;
    }
    default:
      return `Used ${step.tool ?? "a tool"}`;
  }
}

const COUNTED: Record<string, [string, string]> = {
  list_documents: ["document", "documents"],
  get_extraction: ["value", "values"],
  search_documents: ["matching line", "matching lines"],
};

/** The tool's one-line output summary, reworded where its shape is known. */
export function toolResult(step: TraceStep): string | undefined {
  const summary = step.output_summary;
  if (!summary) return undefined;
  const items = summary.match(/^(\d+) items?$/);
  const words = step.tool ? COUNTED[step.tool] : undefined;
  if (items && words) {
    const n = Number(items[1]);
    return `${n} ${n === 1 ? words[0] : words[1]}`;
  }
  const page = summary.match(/^page \d+: (\d+) lines$/);
  if (page) return `${page[1]} lines`;
  const status = summary.match(/^status (\w+)$/)?.[1];
  if (status && status in STATUS_LABELS) return STATUS_LABELS[status as keyof typeof STATUS_LABELS];
  if (step.tool === "submit_finding") return undefined;
  return readableDetail(summary);
}

/** What a model turn did: its own words when it wrote any, else the tools it chose. */
export function modelAction(turn: Turn): string {
  return modelSaid(turn) ?? toolsAsked(turn);
}

/** The first line the model wrote in this turn, if it wrote one. */
export const modelSaid = (turn: Turn) => turn.model?.text?.trim().split("\n")[0] || undefined;

/** The tool calls a turn asked for, counted: "Asked for 2 tool calls: read_page ×2". */
export function toolsAsked(turn: Turn): string {
  const names = turn.tools.map((step) => step.tool ?? "a tool");
  if (names.length === 0) return "Answered without calling a tool";
  if (names.length === 1 && names[0] === "submit_finding") return "Decided to give its answer";
  const counted = [...new Set(names)].map((name) => {
    const times = names.filter((other) => other === name).length;
    const words = readableDetail(name);
    return times > 1 ? `${words} \u00d7${times}` : words;
  });
  const calls = names.length === 1 ? "a tool" : `${names.length} tool calls`;
  return `Asked for ${calls}: ${counted.join(", ")}`;
}
