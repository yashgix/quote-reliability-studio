export type Field =
  "premium" | "taxes_fees" | "total" | "each_occurrence" | "general_aggregate" | "deductible";
export type Status = "verified" | "discrepancy" | "needs_review" | "missing";
export type Origin = "synthetic" | "upload";
export type BBox = [number, number, number, number];

export interface Health {
  model_access: {
    ok: boolean;
    problem?: string | null;
    spent_usd: number;
    total_cap_usd: number;
    run_cap_usd: number;
  };
  models: ModelInfo[];
  /** The investigation agent's limits, as the server enforces them. */
  agent?: AgentLimits;
}

export interface AgentLimits {
  max_tool_calls: number;
  max_turns: number;
  deadline_s: number;
  cost_caps_usd: Record<string, number>;
  tools: string[];
}

export interface ModelInfo {
  id: string;
  label: string;
  input_usd_per_mtok: number;
  output_usd_per_mtok: number;
  selected_for: ("extraction" | "investigation")[];
}

export interface Account {
  id: number;
  name: string;
  origin: Origin;
  created_at: string;
  documents: Document[];
  latest_run?: ExtractionRun;
  /** The run the shown values come from; older than latest_run while a new run is running or after it failed. */
  latest_done_run?: ExtractionRun | null;
  /** Every document of the latest done run; prefer open_flags_current for work still to do. */
  open_flags: number;
  open_flags_current?: number;
  counts?: { current: ValueCounts; superseded: ValueCounts } | null;
  /** A human scenario name, when the account has one. */
  display_name?: string;
  description?: string;
}

export interface ValueCounts {
  values: number;
  verified: number;
  discrepancy: number;
  needs_review: number;
  missing: number;
  decided: number;
  /** Discrepancy or needs review without a decision. */
  open: number;
}

/** How a document relates to a look-alike quote in its account: a revision of it, a separate quote, or unclear. */
export interface DocumentIdentity {
  kind: "revision" | "separate" | "ambiguous";
  note: string;
  related_document_ids: number[];
}

export interface Document {
  id: number;
  filename: string;
  page_count: number;
  origin: Origin;
  carrier?: string;
  quote_number?: string;
  version_date?: string;
  superseded_by?: number;
  /** Null when no other document looks like the same quote; ambiguous sends both documents' values to review. */
  identity?: DocumentIdentity | null;
  text_ok: boolean;
  problem?: string;
  pages: { width: number; height: number }[];
}

export interface Line {
  id: string;
  page: number;
  text: string;
  bbox: BBox;
}

export interface ExtractionRun {
  id: number;
  account_id: number;
  model: string;
  prompt_version: string;
  status: "running" | "done" | "failed";
  error?: string;
  cost_usd: number;
  latency_ms?: number;
  started_at: string;
  finished_at?: string;
  recorded: boolean;
}

export interface Check {
  name: string;
  passed: boolean | null;
  severity: "discrepancy" | "review";
  detail: string;
}

export interface Evidence {
  document_id: number;
  page: number;
  line_id: string;
  quote: string;
  bbox?: BBox;
  line_bbox?: BBox;
}

export interface Value {
  id: number;
  run_id: number;
  document_id: number;
  option_name: string;
  field: Field;
  value_text?: string;
  value_cents?: number;
  evidence?: Evidence;
  status: Status;
  checks: Check[];
  decision?: Decision;
  label?: string;
  note?: string;
  parts?: FeeLine[];
  verification?: Verification | null;
  /** The newest investigation of this value, if any. */
  investigation?: InvestigationRef | null;
  /** False when a later done extraction replaced this value's run. */
  current?: boolean;
}

export interface InvestigationRef {
  id: number;
  status: Investigation["status"];
  verdict?: Verdict | null;
  review: Investigation["review"];
}

/** A second, independent read of a value, when the checks alone could not settle it. */
export interface Verification {
  method: string;
  result: string;
  reason?: string;
}

/** One fee or tax line that taxes and fees were summed from. */
export interface FeeLine {
  value_text?: string;
  line_id?: string;
  quote?: string;
  label?: string;
  note?: string;
}

export interface Decision {
  id: number;
  value_id: number;
  action: "approved" | "corrected" | "rejected";
  value_text?: string;
  value_cents?: number;
  evidence?: Evidence;
  note?: string;
  investigation_id?: number;
  created_at: string;
}

export interface TraceStep {
  n: number;
  kind: "model" | "tool";
  ms: number;
  model?: string;
  text?: string;
  tokens_in?: number;
  tokens_out?: number;
  cost_usd?: number;
  tool?: string;
  input?: unknown;
  output_summary?: string;
  is_error?: boolean;
}

export type Verdict = "confirmed_error" | "no_error" | "insufficient_evidence";

export interface Investigation {
  id: number;
  account_id: number;
  value_id?: number;
  complaint?: string;
  simulated: boolean;
  model: string;
  status: "running" | "cancelling" | "done" | "failed" | "stopped";
  error?: string;
  verdict?: Verdict;
  explanation?: string;
  proposed_value_text?: string;
  proposed_cents?: number;
  proposed_field?: Field;
  proposed_option?: string;
  proposed_document_id?: number;
  evidence: Evidence[];
  proposal_checks: Check[];
  proposal_verified: boolean;
  review: "pending" | "approved" | "rejected";
  review_note?: string;
  cost_usd: number;
  turns: number;
  tool_calls: number;
  latency_ms?: number;
  stop_reason?: string;
  trace: TraceStep[];
  /** The questioned value as it was when the investigation started, even if a later run replaced it. */
  subject?: Value | null;
  binding?: Binding;
  binding_candidates?: BindingCandidate[];
  /** For `mismatched`: what the complaint names instead of the matched value. */
  binding_note?: string | null;
  created_at: string;
}

/** How the investigated value was fixed before the run. */
export type Binding =
  "flagged" | "bound" | "chosen" | "restated" | "mismatched" | "ambiguous" | "none";

export interface BindingCandidate {
  value_id: number;
  document_id: number;
  filename: string;
  option_name: string;
  field: Field;
  value_text: string | null;
  value_cents: number | null;
  page: number | null;
  superseded: boolean;
}

export interface RegressionCase {
  id: number;
  account_id: number;
  document_id: number;
  option_name: string;
  field: Field;
  expected_cents: number | null;
  expected_page?: number;
  investigation_id?: number;
  title: string;
  /** The wrong value as it was first extracted; never edited later. */
  original?: { value_text?: string; value_cents?: number; line_id?: string; quote?: string };
  created_at: string;
  last_result?: ReplayResult;
  /** Every replay, newest first, failures kept. */
  replays?: ReplayResult[];
  /** Cases with the same key are the same scenario. */
  scenario_key?: string;
  scenario_case_ids?: number[];
}

export type ReplayMode = "checks" | "extract";

export interface ReplayResult {
  id?: number;
  case_id: number;
  mode: ReplayMode;
  passed: boolean;
  detail: string;
  cost_usd: number;
  at: string;
}

/** A note added after a run; the stored result itself never changes. */
export interface Annotation {
  kind: "correction" | "cause" | "note";
  text: string;
  created_at: string;
}

export interface EvalRun {
  id: number;
  kind: "model_comparison" | "baseline" | "investigation" | "replay";
  name: string;
  data_split: "dev" | "heldout" | "fresh" | "confirm" | "confirm3" | "regression";
  commit: string;
  created_at: string;
  summary: Record<string, unknown>;
  rows: Record<string, unknown>[];
  notes: string;
  annotations?: Annotation[];
}

export interface ExtractionCounts {
  fields: number;
  right?: number;
  correct: number;
  abstained_correctly: number;
  wrong_value: number;
  missed: number;
  extraction_failed: number;
  /** Fields whose option the extraction did not find at all. */
  option_missing?: number;
  invented_option: number;
  wrong_value_passing_checks?: number;
  /** Invented options plus wrong values that passed every check; what the selection rule counts. */
  unsafe?: number;
  documents?: number;
  schema_first_try?: number;
  cost_usd: number;
  median_ms_per_document?: number | null;
}

export interface InvestigationCounts {
  cases: number;
  verdict_correct: number;
  value_correct: number;
  wrong_fixes: number;
  wrong_fixes_passing_checks: number;
  abstain_expected: number;
  abstain_correct: number;
  abstained_wrongly: number;
  stopped_or_failed: number;
  /** Wrong "no error" answers; earlier results did not record them. */
  wrong_confirmations?: number;
  wrong_confirmations_passing_checks?: number;
  /** How complaints were bound to recorded values; "ambiguous" ones named several and were not investigated. */
  bindings?: Partial<
    Record<"flagged" | "bound" | "chosen" | "restated" | "ambiguous" | "none", number>
  >;
  mean_tool_calls: number | null;
  cost_usd: number;
  median_ms: number | null;
}

export interface TaskSelection {
  model: string;
  rule_met: boolean;
  scores: Record<string, string>;
}

export interface ModelComparisonSummary {
  models: Record<string, { extraction: ExtractionCounts; investigation: InvestigationCounts }>;
  selection: {
    selected: { extraction: string; investigation: string };
    rule: string;
    extraction: TaskSelection;
    investigation: TaskSelection;
  };
}

export interface Ratio {
  count: number;
  of: number;
}

export type Baseline = "B0" | "B1" | "B2";

export type BaselineRates = {
  claims: number;
  wrong: number;
  right: number;
  could_not_check: number;
  b2_status: Record<"verified" | "needs_review" | "discrepancy", number>;
} & Record<Baseline, { wrong_accepted: Ratio; wrong_among_accepted: Ratio; right_rejected: Ratio }>;

export interface BaselineSummary {
  /** Absent on a checks-only run, which reuses another run's extraction. */
  model?: string;
  unit?: string;
  extraction?: ExtractionCounts;
  natural?: BaselineRates;
  injected?: BaselineRates;
  challenge?: BaselineRates;
  /** Values from documents whose identity is ambiguous: every one should go to review. */
  ambiguous?: BaselineRates;
}

export type InvestigationEvalSummary = InvestigationCounts & {
  model: string;
  extraction_model: string;
  unit: string;
};

export interface DecisionRequest {
  action: Decision["action"];
  value_text?: string;
  page?: number;
  line_id?: string;
  note?: string;
}

export interface InvestigationRequest {
  account_id: number;
  value_id?: number;
  complaint?: string;
  model?: string;
  simulated?: boolean;
}

export interface Complaint {
  id: number;
  text: string;
}

/** `decision` and `regression_case` are null for insufficient_evidence; a case exists only when extraction was wrong. */
export interface ApprovalResult {
  investigation: Investigation;
  decision: Decision | null;
  regression_case: RegressionCase | null;
}

export class ApiError extends Error {
  readonly status: number;
  /** The parsed JSON error body, when there was one, e.g. the candidates of an ambiguous complaint. */
  readonly body?: unknown;

  constructor(status: number, message: string, body?: unknown) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

async function errorBody(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined; // Non-JSON error bodies fall back to the status text.
  }
}

function errorDetail(response: Response, body: unknown): string {
  const detail = (body as { detail?: unknown } | null | undefined)?.detail;
  if (typeof detail === "string") return detail;
  return response.statusText || `Request failed with status ${response.status}`;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, init);
  if (!response.ok) {
    const body = await errorBody(response);
    throw new ApiError(response.status, errorDetail(response, body), body);
  }
  return (await response.json()) as T;
}

function post<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function uploadDocuments(accountId: number, files: File[]): Promise<Document[]> {
  const form = new FormData();
  for (const file of files) form.append("files", file);
  return request<Document[]>(`/accounts/${accountId}/documents`, { method: "POST", body: form });
}

export const api = {
  health: () => request<Health>("/health"),
  accounts: () => request<Account[]>("/accounts"),
  account: (id: number) => request<Account>(`/accounts/${id}`),
  createAccount: (name: string) => post<Account>("/accounts", { name }),
  uploadDocuments,
  lines: (documentId: number, page: number) =>
    request<Line[]>(`/documents/${documentId}/lines?page=${page}`),
  extract: (accountId: number, model?: string) =>
    post<ExtractionRun>(`/accounts/${accountId}/extract`, { model }),
  run: (id: number) => request<ExtractionRun>(`/runs/${id}`),
  runs: (accountId: number) => request<ExtractionRun[]>(`/accounts/${accountId}/runs`),
  values: (accountId: number) => request<Value[]>(`/accounts/${accountId}/values`),
  decide: (valueId: number, body: DecisionRequest) =>
    post<Decision>(`/values/${valueId}/decision`, body),
  complaints: (accountId: number) => request<Complaint[]>(`/accounts/${accountId}/complaints`),
  investigate: (body: InvestigationRequest) => post<Investigation>("/investigations", body),
  cancel: (id: number) => post<Investigation>(`/investigations/${id}/cancel`, {}),
  investigations: () => request<Investigation[]>("/investigations"),
  investigation: (id: number) => request<Investigation>(`/investigations/${id}`),
  approve: (id: number, note?: string, confirmQuestionValueId?: number) =>
    post<ApprovalResult>(`/investigations/${id}/approve`, {
      note,
      confirm_question_value_id: confirmQuestionValueId,
    }),
  reject: (id: number, note?: string) =>
    post<Investigation>(`/investigations/${id}/reject`, { note }),
  regressions: () => request<RegressionCase[]>("/regressions"),
  replay: (mode: ReplayMode, ids?: number[]) =>
    post<ReplayResult[]>("/regressions/replay", { mode, ids }),
  evals: () => request<EvalRun[]>("/evals"),
};

export const pageImageUrl = (documentId: number, page: number) =>
  `/api/documents/${documentId}/pages/${page}.png`;
