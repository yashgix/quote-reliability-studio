import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { Account } from "../src/api";
import { account, health, investigation, values } from "./fixtures";
import { json, mockApi, renderApp } from "./helpers";

const [document] = account.documents;
if (!document) throw new Error("fixture missing");

const westbrook: Account = {
  ...account,
  id: 3,
  name: "Synthetic sample dev-03",
  open_flags: 7,
  documents: [{ ...document, id: 30, carrier: "Westbrook Specialty" }],
};
const clean: Account = { ...account, id: 2, name: "Clean run", open_flags: 0 };

const routes = {
  "GET /api/health": health,
  "GET /api/accounts": [clean, westbrook],
  "GET /api/accounts/1": account,
  "GET /api/accounts/1/values": values,
  "GET /api/accounts/2/values": values.map((value) => ({ ...value, status: "verified" })),
  "GET /api/accounts/3": westbrook,
  "GET /api/accounts/3/values": [],
};

describe("review queue", () => {
  it("lists flagged accounts first under their human names and filters them", async () => {
    const user = userEvent.setup();
    mockApi(routes);
    renderApp("/review");

    const table = await screen.findByRole("table");
    const names = within(table)
      .getAllByRole("link")
      .map((link) => link.textContent);
    expect(names).toEqual(["Westbrook Specialty", "Clean run"]);
    expect(within(table).queryByText("dev-03")).toBeNull();

    await user.click(screen.getByRole("tab", { name: /All clear/ }));
    expect(within(screen.getByRole("table")).queryByText("Westbrook Specialty")).toBeNull();
    await user.click(screen.getByRole("tab", { name: /^All\s?\d+$/ }));
    await user.type(screen.getByRole("textbox", { name: "Search accounts" }), "dev-03");
    expect(within(screen.getByRole("table")).queryByText("Clean run")).toBeNull();
  });

  it("switches accounts from the rail by searching and pressing Enter", async () => {
    const user = userEvent.setup();
    mockApi({ ...routes, "GET /api/accounts": [account, westbrook] });
    renderApp("/review/1");

    await user.click(await screen.findByRole("button", { name: "Account: Harbor Bakery" }));
    const find = screen.getByRole("combobox", { name: "Find an account" });
    await user.type(find, "westbrook");
    expect(within(screen.getByRole("listbox")).getAllByRole("option")).toHaveLength(1);
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("heading", { name: "Westbrook Specialty" })).toBeVisible();
  });
});

describe("account workspace", () => {
  it("opens the next unresolved value with the N key", async () => {
    const user = userEvent.setup();
    mockApi({ ...routes, "GET /api/accounts": [account] });
    renderApp("/review/1");

    await screen.findByRole("heading", { name: "Harbor Bakery" });
    await screen.findByText("Option A");
    await user.keyboard("n");
    const panel = screen.getByRole("complementary", { name: "Evidence" });
    expect(within(panel).getByText("Total · Option A")).toBeVisible();
  });

  it("shows the whole page with the cited line when Page is chosen", async () => {
    const user = userEvent.setup();
    mockApi({ ...routes, "GET /api/accounts": [account] });
    renderApp("/review/1?value=101");

    const panel = await screen.findByRole("complementary", { name: "Evidence" });
    await user.click(within(panel).getByRole("button", { name: "Page" }));
    expect(within(panel).getByRole("img", { name: "Page 1 of northwind-quote.pdf" })).toBeVisible();
    expect(within(panel).getByText("Page 1 of 2, line 9")).toBeVisible();
  });
});

describe("new investigation", () => {
  it("starts from a flagged value chosen in a list, with the selected model", async () => {
    const user = userEvent.setup();
    const fetchMock = mockApi({
      ...routes,
      "GET /api/accounts": [account],
      "POST /api/investigations": () => json({ ...investigation, id: 9 }),
      "GET /api/investigations/9": { ...investigation, id: 9 },
    });
    renderApp("/investigate/new?account=1");

    const list = await screen.findByRole("list", { name: "Flagged values" });
    await user.click(within(list).getByRole("radio"));
    await user.click(screen.getByRole("button", { name: "Start investigation" }));

    const post = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({
      account_id: 1,
      model: "sonnet",
      value_id: 101,
    });
  });
});

describe("evidence panel", () => {
  const [verified, flagged] = values;
  if (!verified || !flagged) throw new Error("fixture missing");
  const investigated = {
    ...flagged,
    investigation: {
      id: 2,
      status: "done" as const,
      verdict: "confirmed_error" as const,
      review: "pending" as const,
    },
    checks: [
      ...flagged.checks,
      {
        name: "second_reader",
        passed: null,
        severity: "review" as const,
        detail: "Second reader (Claude Sonnet 5.5) read label 'Premium' (p1-L9).",
      },
    ],
    verification: { method: "second_model_read", result: "unclear", reason: "Read 'Premium'." },
  };

  it("links the open investigation and keeps the second reader apart from code checks", async () => {
    mockApi({
      ...routes,
      "GET /api/accounts": [account],
      "GET /api/accounts/1/values": [verified, investigated],
      "GET /api/investigations": [],
    });
    renderApp("/review/1?value=101");

    const panel = await screen.findByRole("complementary", { name: "Evidence" });
    const note = within(panel).getByRole("region", { name: "Investigation of this value" });
    expect(note).toHaveTextContent(
      "Investigation #2 · Agent: wrong value · waiting for your decision",
    );
    expect(within(panel).getByRole("link", { name: /Open investigation #2/ })).toHaveAttribute(
      "href",
      "/investigate/2",
    );
    expect(within(panel).queryByRole("button", { name: "Investigate this value" })).toBeNull();
    expect(within(panel).getByText("1 failed")).toBeVisible();
    const reader = within(panel).getByRole("heading", { name: "Independent read" }).parentElement;
    expect(reader).toHaveTextContent("Unclear");
    expect(reader).toHaveTextContent("without seeing the value under question");
  });

  it("says the table shows the previous run while a new extraction runs", async () => {
    const run = account.latest_run;
    if (!run) throw new Error("fixture missing");
    const running = {
      ...account,
      latest_run: { ...run, id: run.id + 1, status: "running" as const },
    };
    mockApi({
      ...routes,
      "GET /api/accounts": [running],
      "GET /api/accounts/1": running,
    });
    renderApp("/review/1");

    expect(await screen.findByRole("heading", { name: "Previous extraction" })).toBeVisible();
    expect(screen.getByText(/These are the results of the previous run/)).toBeVisible();
  });
});
