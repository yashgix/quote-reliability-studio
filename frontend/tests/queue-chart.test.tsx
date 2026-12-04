import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { Account, Value } from "../src/api";
import { monotonePath } from "../src/lib/monotone";
import { queueHistory } from "../src/lib/queueHistory";
import { account, health, values } from "./fixtures";
import { mockApi, renderApp } from "./helpers";

const decided: Value = {
  ...(values[1] as Value),
  decision: {
    id: 1,
    value_id: 101,
    action: "corrected",
    value_text: "$13,100.00",
    created_at: "2026-12-03T12:00:00Z",
  },
};

const uploadedAccount: Account = {
  ...account,
  id: 2,
  name: "My upload",
  origin: "upload",
  latest_run: {
    ...(account.latest_run as Account["latest_run"] & object),
    finished_at: "2026-12-03T11:00:00Z",
  },
};

describe("review queue history", () => {
  it("adds each extraction's values and moves decided ones, oldest event first", () => {
    const points = queueHistory(
      [account, uploadedAccount],
      new Map([
        [1, [values[0] as Value, decided]],
        [2, values],
      ]),
    );
    expect(points.map(({ passed, waiting, decided: done }) => [passed, waiting, done])).toEqual([
      [1, 1, 0],
      [2, 2, 0],
      [2, 1, 1],
    ]);
    expect(points[0]?.event.text).toBe(
      "The model read the quotes of Harbor Bakery. 1 of 2 values passed every check and 1 wait for review.",
    );
    expect(points[2]?.event.text).toBe(
      "A reviewer corrected the total of Option A for Harbor Bakery.",
    );
  });

  it("leaves out values on a superseded quote version", () => {
    const superseded = {
      ...account,
      documents: [{ ...(account.documents[0] as Account["documents"][number]), superseded_by: 11 }],
    };
    expect(queueHistory([superseded], new Map([[1, values]]))).toEqual([]);
  });

  it("draws a smooth curve that stays flat between equal points", () => {
    expect(
      monotonePath([
        [0, 10],
        [10, 10],
      ]),
    ).toMatch(/^M0,10C3\.33\d*,10 6\.66\d*,10 10,10$/);
  });
});

describe("review queue chart", () => {
  const routes = (accounts: Account[], data: Record<number, Value[]>) => ({
    "GET /api/health": health,
    "GET /api/accounts": accounts,
    ...Object.fromEntries(
      accounts.flatMap((item) => [
        [`GET /api/accounts/${item.id}`, item],
        [`GET /api/accounts/${item.id}/values`, data[item.id] ?? []],
      ]),
    ),
  });

  it("states where the queue stands, counts samples and uploads and lists every point", async () => {
    const user = userEvent.setup();
    mockApi(routes([account, uploadedAccount], { 1: [values[0] as Value, decided], 2: values }));
    renderApp("/review");
    const chart = await screen.findByRole("region", { name: "Review queue over time" });
    const summary = await within(chart).findByRole("complementary", { name: "The queue now" });
    await waitFor(() => expect(summary).toHaveTextContent("Of 4 values"));
    expect(summary).toHaveTextContent(/1\s*value waits for review in 1 account\./);
    expect(summary).toHaveTextContent(
      "Of 4 values, 2 passed every check and 1 was decided by a person.",
    );
    expect(summary).toHaveTextContent("1 synthetic sample account and 1 uploaded account");
    expect(within(summary).getByRole("link", { name: "My upload" })).toHaveAttribute(
      "href",
      "/review/2",
    );
    await user.click(within(chart).getByText("Show the chart as a table"));
    expect(within(chart).getAllByRole("row")).toHaveLength(4);
  });

  it("draws each line from zero, so equal counts draw the same line", async () => {
    mockApi(routes([account, uploadedAccount], { 1: values, 2: values }));
    renderApp("/review");
    const chart = await screen.findByRole("region", { name: "Review queue over time" });
    const line = (series: string) =>
      chart.querySelector(`[data-series="${series}"] path:last-child`)?.getAttribute("d");
    await waitFor(() => expect(line("passed")).toContain("C"));
    expect(line("waiting")).toBe(line("passed"));
  });

  it("opens an account from a point by keyboard", async () => {
    const user = userEvent.setup();
    mockApi(routes([account], { 1: values }));
    renderApp("/review");
    const point = await screen.findByRole("button", {
      name: /The model read the quotes of Harbor Bakery/,
    });
    point.focus();
    expect(await screen.findByRole("status")).toHaveTextContent("1 of 2 values passed every check");
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("heading", { name: "Harbor Bakery" })).toBeInTheDocument();
  });

  it("filters the accounts when a series is chosen", async () => {
    const user = userEvent.setup();
    mockApi(routes([account], { 1: values }));
    renderApp("/review");
    await user.click(await screen.findByRole("button", { name: /Waiting for review/ }));
    expect(screen.getByRole("tab", { name: /Needs attention/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("says when there is nothing to show yet", async () => {
    mockApi(routes([{ ...account, latest_run: undefined }], {}));
    renderApp("/review");
    expect(
      await screen.findByText(/The chart starts when the first account has been extracted/),
    ).toBeVisible();
  });
});
