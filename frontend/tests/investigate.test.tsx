import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type {
  ApprovalResult,
  Decision,
  ExtractionRun,
  Investigation,
  RegressionCase,
} from "../src/api";
import { account, health, investigation, values } from "./fixtures";
import { json, mockApi, renderApp } from "./helpers";

const regressionCase: RegressionCase = {
  id: 3,
  account_id: 1,
  document_id: 10,
  option_name: "Option A",
  field: "total",
  expected_cents: 1_310_000,
  expected_page: 2,
  investigation_id: 7,
  title: "Total for Option A",
  created_at: "2026-12-03T09:30:00Z",
};

const failedCheck = (name: string, severity: "review" | "discrepancy") => ({
  name,
  passed: false,
  severity,
  detail: "Another line prints a different amount.",
});

const decision = (action: Decision["action"]): Decision => ({
  id: 1,
  value_id: 101,
  action,
  investigation_id: 7,
  created_at: "2026-12-03T09:30:00Z",
});

function mockInvestigation(start: Investigation, reply?: Partial<ApprovalResult>) {
  let current = start;
  return mockApi({
    "GET /api/health": health,
    "GET /api/accounts": [account],
    "GET /api/accounts/1": account,
    "GET /api/accounts/1/values": values,
    "GET /api/investigations/7": () => json(current),
    "GET /api/regressions": [],
    "POST /api/investigations/7/approve": () => {
      current = { ...current, review: "approved" };
      return json({ decision: null, regression_case: null, ...reply, investigation: current });
    },
    "POST /api/investigations/7/cancel": () => {
      current = { ...current, status: "cancelling" };
      return json(current);
    },
  });
}

describe("Investigation review", () => {
  it("makes the reviewer confirm a restated question before approving", async () => {
    const user = userEvent.setup();
    const fetchMock = mockInvestigation(
      {
        ...investigation,
        binding: "restated",
        binding_candidates: [
          {
            value_id: 99,
            document_id: 10,
            filename: "northwind-quote.pdf",
            option_name: "Option B",
            field: "premium",
            value_text: "$9,000",
            value_cents: 900_000,
            page: 1,
            superseded: false,
          },
        ],
      },
      { decision: decision("corrected") },
    );
    renderApp("/investigate/7");

    const box = await screen.findByRole("region", { name: "Your decision" });
    expect(
      await within(box).findByText(
        "The complaint's amount matched $9,000 in northwind-quote.pdf. The agent checked $12,500 in northwind-quote.pdf (Total, Option A) instead. Confirm which value the complaint is about.",
      ),
    ).toBeVisible();
    const header = screen.getByRole("region", { name: "The question" });
    expect(
      within(header).getByText(/^The complaint's amount matched \$9,000 in northwind-quote\.pdf\./),
    ).toBeVisible();
    expect(within(header).getByText(/^Agent: .*, on a different value$/)).toBeVisible();
    const approve = within(box).getByRole("button", { name: "Approve $13,100" });
    await user.type(within(box).getByRole("textbox", { name: "Reason for approving" }), "Yes");
    expect(approve).toBeDisabled();
    await user.click(
      within(box).getByRole("checkbox", {
        name: "The complaint is about $12,500 in northwind-quote.pdf",
      }),
    );
    await user.click(approve);
    const post = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/approve"));
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({
      note: "Yes",
      confirm_question_value_id: investigation.value_id,
    });
  });

  it("makes the reviewer confirm a complaint that names another option than the matched value", async () => {
    const user = userEvent.setup();
    const fetchMock = mockInvestigation(
      {
        ...investigation,
        binding: "mismatched",
        binding_note: "the complaint names option Option B next to the amount",
        binding_candidates: [
          {
            value_id: investigation.value_id ?? 0,
            document_id: 10,
            filename: "northwind-quote.pdf",
            option_name: "Option A",
            field: "total",
            value_text: "$12,500",
            value_cents: 1_250_000,
            page: 1,
            superseded: false,
          },
        ],
      },
      { decision: decision("corrected") },
    );
    renderApp("/investigate/7");

    const box = await screen.findByRole("region", { name: "Your decision" });
    expect(
      await within(box).findByText(
        "The complaint's amount matched $12,500 in northwind-quote.pdf, but the complaint names Option B next to that amount. Confirm which value the complaint is about.",
      ),
    ).toBeVisible();
    expect(within(box).getByText(/Required: the complaint names a different option/)).toBeVisible();
    const approve = within(box).getByRole("button", { name: "Approve $13,100" });
    await user.type(within(box).getByRole("textbox", { name: "Reason for approving" }), "Yes");
    expect(approve).toBeDisabled();
    await user.click(
      within(box).getByRole("checkbox", {
        name: "The complaint is about $12,500 in northwind-quote.pdf",
      }),
    );
    await user.click(approve);
    const post = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/approve"));
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({
      note: "Yes",
      confirm_question_value_id: investigation.value_id,
    });
  });

  it("needs a reason to approve a finding on a document of unclear version", async () => {
    const user = userEvent.setup();
    const [first, ...others] = account.documents;
    if (!first) throw new Error("fixture missing");
    const unclear = {
      ...account,
      documents: [
        { ...first, identity: { kind: "ambiguous" as const, note: "", related_document_ids: [] } },
        ...others,
      ],
    };
    mockInvestigation(investigation, { decision: decision("corrected") });
    mockApi({
      "GET /api/health": health,
      "GET /api/accounts": [unclear],
      "GET /api/accounts/1": unclear,
      "GET /api/accounts/1/values": values,
      "GET /api/investigations/7": investigation,
      "GET /api/regressions": [],
    });
    renderApp("/investigate/7");
    const box = await screen.findByRole("region", { name: "Your decision" });
    expect(
      await within(box).findByText(
        /Required: it is unclear whether the document is the current version/,
      ),
    ).toBeVisible();
    const approve = within(box).getByRole("button", { name: "Approve $13,100" });
    expect(approve).toBeDisabled();
    await user.type(within(box).getByRole("textbox", { name: "Reason for approving" }), "Checked");
    expect(approve).toBeEnabled();
  });

  it("keeps the open warnings and the second reader beside the approval", async () => {
    mockInvestigation({
      ...investigation,
      proposal_verified: false,
      proposal_checks: [
        failedCheck("competing_value", "review"),
        {
          name: "second_reader",
          passed: null,
          severity: "review",
          detail: "Second reader (Claude Sonnet 5.5) read label 'x'. Bound to the amount: nothing.",
        },
      ],
    });
    renderApp("/investigate/7");

    const box = await screen.findByRole("region", { name: "Your decision" });
    expect(within(box).getByText(/Still uncertain: 1 open warning/)).toBeVisible();
    expect(within(box).getByText("Second reader")).toBeVisible();
    expect(within(box).getByText("Unclear")).toBeVisible();
    expect(within(box).getByText("Required: some warnings are still open")).toBeVisible();
  });

  it("saves a correction and links the new regression case", async () => {
    const user = userEvent.setup();
    mockInvestigation(investigation, {
      decision: decision("corrected"),
      regression_case: regressionCase,
    });
    renderApp("/investigate/7");

    expect(
      await screen.findByRole("heading", {
        name: "Is $12,500 the right total for Option A?",
      }),
    ).toBeVisible();
    expect(
      screen.getByRole("heading", { name: "Agent finds a wrong value: $12,500 \u2192 $13,100" }),
    ).toBeVisible();
    expect(screen.getByText(/Approving saves \$13,100 as the Total for Option A/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Approve $13,100" }));
    expect(await screen.findByText(/^Total for Option A corrected from \$12,500/)).toBeVisible();
    expect(screen.getByRole("link", { name: "#3 Total for Option A" })).toHaveAttribute(
      "href",
      "/evaluate?tab=regressions#case-3",
    );
  });

  it("words a superseded value by the document that holds the right one", async () => {
    const user = userEvent.setup();
    mockInvestigation(
      { ...investigation, proposed_document_id: 10 },
      {
        decision: decision("rejected"),
      },
    );
    renderApp("/investigate/7");

    await user.click(await screen.findByRole("button", { name: "Approve $13,100" }));
    expect(
      await screen.findByText(
        "$12,500 marked as coming from an older version of the quote. The right value, $13,100, is in northwind-quote.pdf.",
      ),
    ).toBeVisible();
    expect(
      screen.getByText(/No test case was saved, because the model read its own document correctly/),
    ).toBeVisible();
  });

  it("closes an insufficient-evidence finding without a proposal check", async () => {
    const user = userEvent.setup();
    mockInvestigation({
      ...investigation,
      verdict: "insufficient_evidence",
      proposal_verified: false,
    });
    renderApp("/investigate/7");

    await user.click(await screen.findByRole("button", { name: "Close: not enough evidence" }));
    expect(
      await screen.findByText(/^Closed as not enough evidence\. The value stays in Needs review/),
    ).toBeVisible();
  });

  it("sends a finding whose value failed a check to review by hand", async () => {
    mockInvestigation({
      ...investigation,
      verdict: "no_error",
      proposal_verified: false,
      proposal_checks: [failedCheck("value_on_line", "discrepancy")],
    });
    renderApp("/investigate/7");

    expect(await screen.findByText(/cannot be approved here/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Confirm the value" })).toBeNull();
    expect(screen.getByRole("link", { name: "Review by hand" })).toHaveAttribute(
      "href",
      "/review/1?value=101&mode=correct",
    );
  });

  it("approves a finding with open warnings only with a written reason", async () => {
    const user = userEvent.setup();
    const fetchMock = mockInvestigation(
      {
        ...investigation,
        proposal_verified: false,
        proposal_checks: [failedCheck("competing_value", "review")],
      },
      { decision: decision("corrected") },
    );
    renderApp("/investigate/7");

    const decisionBox = await screen.findByRole("region", { name: "Your decision" });
    expect(within(decisionBox).getByText("Another line prints a different amount.")).toBeVisible();
    const approve = within(decisionBox).getByRole("button", { name: "Approve $13,100" });
    expect(approve).toBeDisabled();
    await user.type(
      within(decisionBox).getByRole("textbox", { name: "Reason for approving" }),
      "The endorsement amends it",
    );
    await user.click(approve);
    const post = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/approve"));
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ note: "The endorsement amends it" });
    expect(
      await screen.findByText(/No test case was saved, because the approved amount/),
    ).toBeVisible();
  });
});

describe("Investigation run", () => {
  it("cancels a running investigation and shows it plainly", async () => {
    const user = userEvent.setup();
    mockInvestigation({ ...investigation, status: "running", verdict: undefined });
    renderApp("/investigate/7");

    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(
      await screen.findByText("Cancelling: the run stops before its next model call."),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Cancelling" })).toBeDisabled();
  });

  it("shows the stop reason of a stopped run", async () => {
    mockInvestigation({
      ...investigation,
      status: "stopped",
      verdict: undefined,
      stop_reason: "reached the 180 s time limit",
    });
    renderApp("/investigate/7");

    expect(
      await screen.findByText(/Stopped: reached the 180 s time limit\. No finding was recorded\./),
    ).toBeVisible();
  });

  it("labels model steps by model name and expands tool input", async () => {
    const user = userEvent.setup();
    mockInvestigation(investigation);
    renderApp("/investigate/7");

    const run = await screen.findByRole("region", { name: "Agent run" });
    expect(screen.getByText("Tool calls").nextElementSibling).toHaveTextContent("4");
    const modelStep = within(run).getByRole("button", { name: /Model turn/ });
    expect(modelStep).toHaveTextContent("I will read page 2.");
    expect(modelStep).toHaveTextContent("Sonnet");
    const read = await within(run).findByRole("button", {
      name: /Read page 2 of northwind-quote\.pdf/,
    });
    expect(read).toHaveTextContent("34 lines from page 2");
    await user.click(read);
    expect(screen.getByText(/"document_id": 10/)).toBeVisible();
  });
});

describe("New investigation", () => {
  it("starts from a seeded complaint in one click, marked simulated", async () => {
    const user = userEvent.setup();
    const fetchMock = mockApi({
      "GET /api/health": health,
      "GET /api/accounts": [account],
      "GET /api/accounts/1": account,
      "GET /api/accounts/1/values": values,
      "GET /api/accounts/1/complaints": [{ id: 11, text: "Option A total looks low." }],
      "POST /api/investigations": () => json({ ...investigation, id: 9 }),
    });
    renderApp("/investigate/new?account=1");

    await user.click(await screen.findByRole("radio", { name: "A complaint" }));
    const choice = await screen.findByRole("button", { name: /Option A total looks low\./ });
    expect(choice).toHaveTextContent("Simulated complaint");
    await user.click(choice);

    const post = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({
      account_id: 1,
      model: "sonnet",
      complaint: "Option A total looks low.",
      simulated: true,
    });
  });

  it("shows a corrected questioned value as corrected, not as an approved amount", async () => {
    const questioned = values.find((value) => value.id === 101);
    if (!questioned) throw new Error("fixture missing");
    const corrected = {
      ...decision("corrected"),
      value_text: "$13,100.00",
      value_cents: 1_310_000,
    };
    mockInvestigation({
      ...investigation,
      review: "approved",
      subject: { ...questioned, decision: corrected },
    });
    renderApp("/investigate/7");

    const finding = await screen.findByRole("region", { name: "Finding" });
    expect(within(finding).getByText("Corrected to $13,100")).toBeVisible();
    expect(within(finding).getByText("Extracted")).toBeVisible();
    expect(within(finding).queryByText(/Approved by/)).toBeNull();
  });
});

describe("Agent claims and stale values", () => {
  it("calls an undecided finding the agent's claim and a stored run recorded", async () => {
    mockInvestigation(investigation);
    renderApp("/investigate/7");
    expect(await screen.findByText("Agent: wrong value")).toBeVisible();
    expect(screen.queryByText(/Confirmed error/)).toBeNull();
    expect(screen.getByText(/Recorded run, started/)).toBeVisible();
  });

  it("names the reviewer once a finding is approved", async () => {
    mockInvestigation({ ...investigation, review: "approved" });
    renderApp("/investigate/7");
    expect(await screen.findByText("Reviewer: wrong value")).toBeVisible();
    expect(
      await screen.findByRole("heading", { name: "Wrong value extracted: $12,500 \u2192 $13,100" }),
    ).toBeVisible();
  });

  it("closes the decision when a later extraction replaced the questioned value", async () => {
    const newer = { ...(account.latest_run as ExtractionRun), id: 8 };
    mockApi({
      "GET /api/health": health,
      "GET /api/accounts": [account],
      "GET /api/accounts/1": { ...account, latest_run: newer, latest_done_run: newer },
      "GET /api/accounts/1/values": values,
      "GET /api/investigations/7": investigation,
      "GET /api/regressions": [],
    });
    renderApp("/investigate/7");
    expect(await screen.findByText(/From extraction run 5, replaced by run 8/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Approve $13,100" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Reject finding" })).toBeDisabled();
  });
});
