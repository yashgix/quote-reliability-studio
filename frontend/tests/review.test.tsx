import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { account, emptyValue, feesValue, health, values } from "./fixtures";
import { json, mockApi, renderApp, renderWithProviders } from "./helpers";
import { StrictMode, useState } from "react";
import { DocumentDialog } from "../src/components/EvidenceView";
import { valueIssue } from "../src/lib/issues";

const routes = {
  "GET /api/health": health,
  "GET /api/accounts": [account],
  "GET /api/accounts/1": account,
  "GET /api/accounts/1/values": values,
  "GET /api/documents/10/lines?page=1": [
    { id: "p1-L4", page: 1, text: "Premium $12,500.00", bbox: [72, 100, 300, 112] },
    { id: "p1-L9", page: 1, text: "Total $13,100.00", bbox: [72, 200, 300, 212] },
  ],
};

describe("Review", () => {
  it("shows the comparison table with status labels and a recorded-run label", async () => {
    mockApi(routes);
    renderApp("/review/1");
    expect(await screen.findByRole("heading", { name: "Harbor Bakery" })).toBeInTheDocument();
    expect(await screen.findByText("Option A")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /a check failed/i })).toHaveTextContent("$12,500");
    expect(screen.getByText(/Recorded run/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Account: Harbor Bakery" })).toBeVisible();
  });

  it("opens the evidence panel and shows a rejected correction's reason inline", async () => {
    const user = userEvent.setup();
    mockApi({
      ...routes,
      "POST /api/values/101/decision": () =>
        json({ detail: "The cited line is not on page 1." }, 422),
    });
    renderApp("/review/1");

    await user.click(await screen.findByRole("button", { name: /a check failed/i }));
    const panel = screen.getByRole("complementary", { name: "Evidence" });
    const attention = within(panel).getByRole("region", { name: "Why this needs attention" });
    expect(
      within(attention).getByText("The cited line is labelled Premium, not Total."),
    ).toBeVisible();

    await user.click(within(panel).getByRole("button", { name: "Correct value" }));
    await user.click(await within(panel).findByRole("button", { name: /Line p1-L9/ }));
    expect(within(panel).getByLabelText(/Correct value, as printed/)).toHaveValue("$13,100.00");

    await user.click(within(panel).getByRole("button", { name: "Save correction" }));
    expect(await within(panel).findByText("The cited line is not on page 1.")).toBeVisible();
  });

  it("zooms into the evidence and opens the full page above the panel", async () => {
    const user = userEvent.setup();
    mockApi(routes);
    renderApp("/review/1?value=101");

    const panel = await screen.findByRole("complementary", { name: "Evidence" });
    expect(within(panel).getByRole("img", { name: /Zoomed view of the evidence/ })).toBeVisible();
    await user.click(within(panel).getByRole("button", { name: "Open page 1" }));
    expect(screen.getByRole("dialog", { name: /Page 1 of northwind-quote.pdf/ })).toBeVisible();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("complementary", { name: "Evidence" })).toBeVisible();
  });

  it("moves focus into the page viewer when it opens, also under StrictMode", async () => {
    const user = userEvent.setup();
    mockApi(routes);
    const [document] = account.documents;
    if (!document) throw new Error("fixture missing");
    const shown = document;
    function Opener() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open the page
          </button>
          {open && <DocumentDialog document={shown} page={1} onClose={() => setOpen(false)} />}
        </>
      );
    }
    renderWithProviders(
      <StrictMode>
        <Opener />
      </StrictMode>,
    );
    await user.click(screen.getByRole("button", { name: "Open the page" }));
    expect(screen.getByRole("button", { name: "Close page" })).toHaveFocus();
  });

  it("keeps Tab inside the page viewer and returns focus to its trigger on Esc", async () => {
    const user = userEvent.setup();
    mockApi(routes);
    renderApp("/review/1?value=101");
    const panel = await screen.findByRole("complementary", { name: "Evidence" });
    const trigger = within(panel).getByRole("button", { name: "Open page 1" });
    await user.click(trigger);
    const dialog = screen.getByRole("dialog", { name: /Page 1 of northwind-quote.pdf/ });
    for (let step = 0; step < 12; step += 1) {
      await user.tab();
      expect(dialog).toContainElement(document.activeElement as HTMLElement);
    }
    await user.keyboard("{Escape}");
    expect(trigger).toHaveFocus();
  });

  it("states an empty value's reason once, under its Left empty label", async () => {
    const flaggedEmpty = {
      ...emptyValue,
      status: "needs_review" as const,
      checks: [
        {
          name: "left_empty",
          passed: false,
          severity: "review" as const,
          detail: "The extraction left this empty: No deductible is printed for this option.",
        },
      ],
    };
    expect(valueIssue(flaggedEmpty)?.reason).toBe("No deductible is printed for this option.");
    mockApi({ ...routes, "GET /api/accounts/1/values": [...values, flaggedEmpty] });
    renderApp("/review/1?value=102");
    const panel = await screen.findByRole("complementary", { name: "Evidence" });
    const attention = await within(panel).findByRole("region", {
      name: "Why this needs attention",
    });
    expect(attention).toHaveTextContent("No deductible is printed for this option.");
    expect(attention).not.toHaveTextContent("Left empty: ");
  });

  it("explains the investigation dot in the legend", async () => {
    const [first, ...rest] = values;
    if (!first) throw new Error("fixture missing");
    const investigated = {
      ...first,
      investigation: { id: 7, status: "done" as const, review: "pending" as const },
    };
    mockApi({ ...routes, "GET /api/accounts/1/values": [investigated, ...rest] });
    renderApp("/review/1");
    const legend = await screen.findByRole("list", { name: "Status legend" });
    expect(within(legend).getByText("An agent investigated it")).toBeVisible();
  });

  it("keeps an account's sample notes closed, since they can name the answer", async () => {
    const noted = { ...account, description: "Endorsement 2 amends the aggregate to $3,000,000." };
    mockApi({ ...routes, "GET /api/accounts": [noted], "GET /api/accounts/1": noted });
    renderApp("/review/1");
    const notes = (await screen.findByText("Technical details")).closest("details");
    expect(notes).not.toHaveAttribute("open");
    expect(screen.getByText(/Endorsement 2 amends/)).not.toBeVisible();
  });

  it("explains an empty value and lists the fee lines behind a sum", async () => {
    mockApi({ ...routes, "GET /api/accounts/1/values": [...values, emptyValue, feesValue] });
    const { unmount } = renderApp("/review/1?value=102");
    expect(
      await screen.findByText(
        "The extraction left this empty: No deductible is printed for this option.",
      ),
    ).toBeVisible();
    unmount();

    renderApp("/review/1?value=103");
    expect(await screen.findByText("Summed from these lines")).toBeVisible();
    expect(screen.getByText("Surplus lines tax")).toBeVisible();
    expect(screen.getByText("$150.00")).toBeVisible();
  });

  it("summarises the account and steps to the next unresolved value", async () => {
    const user = userEvent.setup();
    mockApi(routes);
    renderApp("/review/1");

    expect(await screen.findByText("1 value passed all checks")).toBeVisible();
    expect(screen.getByText("1 failed a check")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Review unresolved (1)" }));
    const panel = screen.getByRole("complementary", { name: "Evidence" });
    expect(within(panel).getByText("Total \u00b7 Option A")).toBeVisible();
  });

  it("names each column by version so revisions can be told apart", async () => {
    const [current] = account.documents;
    if (!current) throw new Error("fixture missing");
    const revised = {
      ...account,
      documents: [
        { ...current, version_date: "2026-11-12" },
        { ...current, id: 11, filename: "old.pdf", version_date: "2026-11-04", superseded_by: 10 },
      ],
    };
    const [premium] = values;
    if (!premium) throw new Error("fixture missing");
    mockApi({
      ...routes,
      "GET /api/accounts/1": revised,
      "GET /api/accounts/1/values": [premium, { ...premium, id: 200, document_id: 11 }],
    });
    renderApp("/review/1");

    expect(await screen.findByText("Current \u00b7 12 Nov 2026")).toBeVisible();
    expect(screen.getByText("Superseded \u00b7 4 Nov 2026")).toBeVisible();
  });

  it("lists conflicting lines and shows one on its page when clicked", async () => {
    const user = userEvent.setup();
    const [, flagged] = values;
    if (!flagged) throw new Error("fixture missing");
    const conflicted = {
      ...flagged,
      status: "needs_review" as const,
      checks: [
        {
          name: "competing_value",
          passed: false,
          severity: "review" as const,
          detail:
            "Line p2L9 ('Total Payable') prints a different amount for this field: $5,662.25.",
        },
      ],
    };
    mockApi({
      ...routes,
      "GET /api/accounts/1/values": [conflicted],
      "GET /api/documents/10/lines?page=2": [
        { id: "p2L9", page: 2, text: "Total Payable $5,662.25", bbox: [72, 300, 400, 312] },
      ],
    });
    renderApp("/review/1?value=101");

    const panel = await screen.findByRole("complementary", { name: "Evidence" });
    const attention = within(panel).getByRole("region", { name: "Why this needs attention" });
    expect(
      within(attention).getByText("Two printed totals disagree: $12,500 vs $5,662.25"),
    ).toBeVisible();
    expect(within(attention).getByText(/prints a different amount/)).not.toBeVisible();
    await user.click(
      await within(panel).findByRole("button", { name: /Page 2, line 9.*\$5,662\.25/ }),
    );
    expect(within(panel).getByRole("heading", { name: "Page 2, line 9" })).toBeVisible();
    expect(within(panel).getByRole("button", { name: "Show the cited value" })).toBeVisible();
  });

  it("leads a superseded value with the current version's amount and opens its evidence", async () => {
    const user = userEvent.setup();
    const [current] = account.documents;
    const [, total] = values;
    if (!current || !total) throw new Error("fixture missing");
    const old = { ...current, id: 11, filename: "old.pdf", superseded_by: 10 };
    const stale = {
      ...total,
      id: 300,
      document_id: 11,
      value_text: "$19,328.00",
      value_cents: 1_932_800,
      status: "needs_review" as const,
      checks: [
        { name: "on_page", passed: true, severity: "discrepancy" as const, detail: "On page 1." },
        {
          name: "latest_version",
          passed: false,
          severity: "review" as const,
          detail: "A newer version of this quote is in the account.",
        },
      ],
    };
    const fresh = {
      ...total,
      value_text: "$17,820.00",
      value_cents: 1_782_000,
      status: "verified" as const,
    };
    mockApi({
      ...routes,
      "GET /api/accounts/1": { ...account, documents: [current, old] },
      "GET /api/accounts/1/values": [fresh, stale],
    });
    renderApp("/review/1?value=300");

    const panel = await screen.findByRole("complementary", { name: "Evidence" });
    const attention = within(panel).getByRole("region", { name: "Why this needs attention" });
    expect(
      within(attention).getByText(
        "This is an older version of the quote. The current version prints $17,820 on page 1.",
      ),
    ).toBeVisible();
    expect(within(panel).getByText(/1 passed/)).toBeVisible();
    expect(within(panel).queryByText("on_page")).not.toBeVisible();

    await user.click(
      within(attention).getByRole("button", { name: "Show the current version's evidence" }),
    );
    expect(within(panel).getByRole("heading", { name: "Current version" })).toBeVisible();
  });

  it("makes approval primary only for a value that passed every check", async () => {
    mockApi(routes);
    renderApp("/review/1?value=100");
    const panel = await screen.findByRole("complementary", { name: "Evidence" });
    expect(within(panel).getByRole("button", { name: "Approve value" })).toHaveClass("primary");
    expect(within(panel).queryByRole("button", { name: /Accept anyway/ })).not.toBeInTheDocument();
  });

  it("asks for a reason to accept a flagged value and shows the server's refusal", async () => {
    const user = userEvent.setup();
    const fetchMock = mockApi({
      ...routes,
      "POST /api/values/101/decision": () =>
        json({ detail: "This value failed a check. Say why you approve it anyway." }, 422),
    });
    renderApp("/review/1?value=101");

    const panel = await screen.findByRole("complementary", { name: "Evidence" });
    expect(within(panel).getByRole("button", { name: "Correct value" })).toHaveClass("primary");
    expect(within(panel).queryByRole("button", { name: "Approve value" })).not.toBeInTheDocument();
    await user.click(within(panel).getByRole("button", { name: "Accept anyway\u2026" }));
    const accept = within(panel).getByRole("button", { name: "Accept with this reason" });
    expect(accept).toBeDisabled();
    await user.type(
      within(panel).getByRole("textbox", { name: /Why accept this value/ }),
      "Broker confirmed",
    );
    await user.click(accept);

    expect(await within(panel).findByText(/Say why you approve it anyway/)).toBeVisible();
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({
      action: "approved",
      note: "Broker confirmed",
    });
  });

  it("offers no approval for an empty value", async () => {
    mockApi({ ...routes, "GET /api/accounts/1/values": [...values, emptyValue] });
    renderApp("/review/1?value=102");
    const panel = await screen.findByRole("complementary", { name: "Evidence" });
    expect(within(panel).getByRole("button", { name: "Correct value" })).toHaveClass("primary");
    expect(
      within(panel).queryByRole("button", { name: /Approve value|Accept anyway/ }),
    ).not.toBeInTheDocument();
    expect(within(panel).getByText(/There is no value to accept/)).toBeVisible();
  });
});
