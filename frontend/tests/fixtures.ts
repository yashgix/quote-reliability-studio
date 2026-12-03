import type { Account, Health, Investigation, Value } from "../src/api";

export const health: Health = {
  model_access: { ok: true, spent_usd: 1.2, total_cap_usd: 15, run_cap_usd: 1.5 },
  models: [
    {
      id: "haiku",
      label: "Haiku",
      input_usd_per_mtok: 1,
      output_usd_per_mtok: 5,
      selected_for: ["extraction"],
    },
    {
      id: "sonnet",
      label: "Sonnet",
      input_usd_per_mtok: 3,
      output_usd_per_mtok: 15,
      selected_for: ["investigation"],
    },
  ],
};

export const account: Account = {
  id: 1,
  name: "Harbor Bakery",
  origin: "synthetic",
  created_at: "2026-12-03T09:00:00Z",
  open_flags: 1,
  documents: [
    {
      id: 10,
      filename: "northwind-quote.pdf",
      page_count: 2,
      origin: "synthetic",
      carrier: "Northwind Mutual",
      quote_number: "Q-100",
      version_date: "2026-11-02",
      text_ok: true,
      pages: [
        { width: 612, height: 792 },
        { width: 612, height: 792 },
      ],
    },
  ],
  latest_run: {
    id: 5,
    account_id: 1,
    model: "haiku",
    prompt_version: "extract_v1",
    status: "done",
    cost_usd: 0.02,
    latency_ms: 8000,
    started_at: "2026-12-03T09:10:00Z",
    finished_at: "2026-12-03T09:10:08Z",
    recorded: true,
  },
};

const base = { run_id: 5, document_id: 10, option_name: "Option A" };

export const values: Value[] = [
  {
    ...base,
    id: 100,
    field: "premium",
    value_text: "$12,500.00",
    value_cents: 1_250_000,
    status: "verified",
    evidence: { document_id: 10, page: 1, line_id: "p1-L4", quote: "Premium $12,500.00" },
    checks: [
      { name: "on_page", passed: true, severity: "discrepancy", detail: "Quote is on page 1." },
    ],
  },
  {
    ...base,
    id: 101,
    field: "total",
    value_text: "$12,500.00",
    value_cents: 1_250_000,
    status: "discrepancy",
    evidence: {
      document_id: 10,
      page: 1,
      line_id: "p1-L9",
      quote: "Premium $12,500.00",
      bbox: [250, 200, 300, 212],
      line_bbox: [72, 200, 300, 212],
    },
    checks: [
      {
        name: "label_matches",
        passed: false,
        severity: "discrepancy",
        detail: "The cited line is labelled Premium, not Total.",
      },
    ],
  },
];

export const emptyValue: Value = {
  ...base,
  id: 102,
  field: "deductible",
  status: "missing",
  checks: [],
  note: "No deductible is printed for this option.",
};

export const feesValue: Value = {
  ...base,
  id: 103,
  field: "taxes_fees",
  value_text: "$600.00",
  value_cents: 60_000,
  status: "verified",
  checks: [],
  parts: [
    { value_text: "$450.00", line_id: "p2-L4", label: "Surplus lines tax" },
    { value_text: "$150.00", line_id: "p2-L5", label: "Policy fee" },
  ],
};

export const investigation: Investigation = {
  id: 7,
  account_id: 1,
  value_id: 101,
  simulated: false,
  model: "sonnet",
  status: "done",
  verdict: "confirmed_error",
  explanation: "The total includes fees on page 2.",
  proposed_value_text: "$13,100.00",
  proposed_cents: 1_310_000,
  proposed_field: "total",
  proposed_option: "Option A",
  evidence: [{ document_id: 10, page: 2, line_id: "p2-L3", quote: "Total $13,100.00" }],
  proposal_checks: [
    {
      name: "adds_up",
      passed: true,
      severity: "discrepancy",
      detail: "Premium plus fees equals the total.",
    },
  ],
  proposal_verified: true,
  review: "pending",
  cost_usd: 0.05,
  turns: 3,
  tool_calls: 4,
  latency_ms: 21000,
  trace: [
    { n: 1, kind: "model", ms: 1500, model: "sonnet", text: "I will read page 2.", cost_usd: 0.01 },
    {
      n: 2,
      kind: "tool",
      ms: 12,
      tool: "read_page",
      input: { document_id: 10, page: 2 },
      output_summary: "34 lines from page 2",
    },
  ],
  created_at: "2026-12-03T09:20:00Z",
};
