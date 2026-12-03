import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { BindingCandidate } from "../src/api";
import { account, health, investigation, values } from "./fixtures";
import { json, mockApi, renderApp } from "./helpers";

const candidates: BindingCandidate[] = [
  {
    value_id: 101,
    document_id: 10,
    filename: "northwind-quote.pdf",
    option_name: "Option A",
    field: "total",
    value_text: "$12,500.00",
    value_cents: 1_250_000,
    page: 1,
    superseded: false,
  },
  {
    value_id: 102,
    document_id: 11,
    filename: "northwind-quote-v1.pdf",
    option_name: "Option B",
    field: "premium",
    value_text: "$12,500.00",
    value_cents: 1_250_000,
    page: 2,
    superseded: true,
  },
];

const COMPLAINT = "The $12,500 looks wrong.";

const other = { ...account, id: 2, name: "Quay Florists" };

function setup(answers: Array<() => Response>) {
  const queue = [...answers];
  return mockApi({
    "GET /api/health": health,
    "GET /api/accounts": [account, other],
    "GET /api/accounts/2": other,
    "GET /api/accounts/2/values": [],
    "GET /api/accounts/2/complaints": [],
    "GET /api/accounts/1": account,
    "GET /api/accounts/1/values": values,
    "GET /api/accounts/1/complaints": [],
    "POST /api/investigations": () => queue.shift()?.() ?? json({ detail: "none" }, 500),
  });
}

const ambiguous = () =>
  json(
    {
      detail: "The complaint names several recorded values. Choose the one it is about.",
      candidates,
    },
    409,
  );

async function typeComplaint(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("radio", { name: "A complaint" }));
  await user.type(await screen.findByRole("textbox", { name: /Or type a complaint/ }), COMPLAINT);
  await user.click(screen.getByRole("button", { name: "Start investigation" }));
}

const posts = (fetchMock: ReturnType<typeof setup>) =>
  fetchMock.mock.calls
    .filter(([, init]) => init?.method === "POST")
    .map(([, init]) => JSON.parse(String(init?.body)) as Record<string, unknown>);

describe("Binding picker", () => {
  it("lists every candidate when the complaint is ambiguous", async () => {
    const user = userEvent.setup();
    setup([ambiguous]);
    renderApp("/investigate/new?account=1");
    await typeComplaint(user);

    const group = await screen.findByRole("group", { name: /Which value is the complaint about/ });
    const radios = within(group).getAllByRole("radio");
    expect(radios).toHaveLength(2);
    expect(radios[0]).toHaveAccessibleName("Total, Option A, $12,500, northwind-quote.pdf, page 1");
    expect(radios[1]).toHaveAccessibleName(/superseded version/);
    expect(within(group).getByText("Superseded version")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Start investigation" })).toBeNull();
    expect(screen.getByRole("button", { name: "Investigate this value" })).toBeDisabled();
  });

  it("posts again with the chosen value_id and opens the investigation", async () => {
    const user = userEvent.setup();
    const fetchMock = setup([
      ambiguous,
      () => json({ ...investigation, id: 9, binding: "chosen" }),
    ]);
    renderApp("/investigate/new?account=1");
    await typeComplaint(user);

    await user.click(await screen.findByRole("radio", { name: /Option B/ }));
    await user.click(screen.getByRole("button", { name: "Investigate this value" }));

    await screen.findByText("Back to Investigate");
    expect(posts(fetchMock)).toEqual([
      { account_id: 1, model: "sonnet", complaint: COMPLAINT, simulated: false },
      { account_id: 1, model: "sonnet", complaint: COMPLAINT, simulated: false, value_id: 102 },
    ]);
  });

  it("goes back to the form with the typed complaint kept", async () => {
    const user = userEvent.setup();
    setup([ambiguous]);
    renderApp("/investigate/new?account=1");
    await typeComplaint(user);

    await user.click(await screen.findByRole("button", { name: "Back to the complaint" }));
    expect(screen.getByRole("textbox", { name: /Or type a complaint/ })).toHaveValue(COMPLAINT);
    expect(screen.getByRole("button", { name: "Start investigation" })).toBeEnabled();
    expect(screen.queryByRole("group", { name: /Which value/ })).toBeNull();
  });

  it("keeps the normal error display for other failures", async () => {
    const user = userEvent.setup();
    setup([() => json({ detail: "Budget used up." }, 409)]);
    renderApp("/investigate/new?account=1");
    await typeComplaint(user);

    expect(await screen.findByRole("alert")).toHaveTextContent("Investigation did not start");
    expect(screen.queryByRole("group", { name: /Which value/ })).toBeNull();
  });

  it("drops the picker when the account changes, so no retry can use the new account", async () => {
    const user = userEvent.setup();
    const fetchMock = setup([ambiguous]);
    renderApp("/investigate/new?account=1");
    await typeComplaint(user);
    await screen.findByRole("group", { name: /Which value is the complaint about/ });

    await user.selectOptions(screen.getByRole("combobox", { name: "Account" }), "2");
    expect(screen.queryByRole("group", { name: /Which value/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Start investigation" })).toBeInTheDocument();
    expect(posts(fetchMock)).toHaveLength(1);
  });

  it("retries with the original request even after the model is changed", async () => {
    const user = userEvent.setup();
    const fetchMock = setup([
      ambiguous,
      () => json({ ...investigation, id: 9, binding: "chosen" }),
    ]);
    renderApp("/investigate/new?account=1");
    await typeComplaint(user);

    await user.click(await screen.findByRole("radio", { name: /Option A/ }));
    await user.click(screen.getByText("Model"));
    await user.selectOptions(
      screen.getByRole("combobox", { name: /Investigation model/ }),
      "haiku",
    );
    await user.click(screen.getByRole("button", { name: "Investigate this value" }));

    await screen.findByText("Back to Investigate");
    expect(posts(fetchMock)[1]).toEqual({
      account_id: 1,
      model: "sonnet",
      complaint: COMPLAINT,
      simulated: false,
      value_id: 101,
    });
  });
});
