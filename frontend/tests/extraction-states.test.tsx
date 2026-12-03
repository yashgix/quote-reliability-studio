import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { Account, ExtractionRun, Value } from "../src/api";
import { CorrectionForm } from "../src/components/review/CorrectionForm";
import { ExtractionBar } from "../src/components/review/ExtractionBar";
import { ValueActions } from "../src/components/review/ValueActions";
import { account, health, values } from "./fixtures";
import { json, mockApi, renderWithProviders } from "./helpers";

const doneRun = account.latest_run as ExtractionRun;
const newRun: ExtractionRun = {
  ...doneRun,
  id: 6,
  status: "running",
  started_at: new Date().toISOString(),
  finished_at: undefined,
  latency_ms: undefined,
  cost_usd: 0,
  recorded: false,
};
const failedRun: ExtractionRun = { ...newRun, status: "failed", error: "Broker timed out" };

const withRuns = (latest: ExtractionRun, done: ExtractionRun | null = doneRun): Account => ({
  ...account,
  latest_run: latest,
  latest_done_run: done,
});

const routes = { "GET /api/health": health, "GET /api/runs/6": newRun };

describe("ExtractionBar states", () => {
  it("running: names the model, keeps the previous run in view and disables Run", async () => {
    mockApi(routes);
    renderWithProviders(<ExtractionBar account={withRuns(newRun)} />);
    expect(await screen.findByText(/Extracting with .*started .*s so far/)).toBeVisible();
    expect(screen.getByText("Running")).toBeVisible();
    expect(screen.getByText(/Showing values from run/)).toHaveTextContent(
      /run 5 .*until it finishes/,
    );
    expect(screen.getByRole("button", { name: "Run extraction again" })).toBeDisabled();
    expect(screen.getByText(/An extraction is running/)).toBeVisible();
  });

  it("failed: shows the error and the last finished run, and allows Run again", async () => {
    mockApi(routes);
    renderWithProviders(<ExtractionBar account={withRuns(failedRun)} />);
    expect(await screen.findByText(/Last extraction failed: Broker timed out/)).toBeVisible();
    expect(screen.getByText("Failed")).toBeVisible();
    expect(screen.getByText(/Showing values from run/)).toHaveTextContent(
      /run 5 .*the last one that finished/,
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Run extraction again" })).toBeEnabled(),
    );
  });

  it("done: a compact line without previous-run notes", async () => {
    mockApi(routes);
    renderWithProviders(<ExtractionBar account={withRuns(doneRun)} />);
    expect(await screen.findByText("Done")).toBeVisible();
    expect(screen.queryByText(/Showing values from run/)).toBeNull();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Run extraction again" })).toBeEnabled(),
    );
  });

  it("lists the run history newest first, and hides it when the endpoint answers 404", async () => {
    mockApi({ ...routes, "GET /api/accounts/1/runs": [failedRun, doneRun] });
    const first = renderWithProviders(<ExtractionBar account={withRuns(failedRun)} />);
    const summary = await screen.findByText("Extraction history (2)");
    await userEvent.setup().click(summary);
    const items = screen.getAllByRole("listitem");
    expect(items[0]).toHaveTextContent(/Run 6 failed\. .*Broker timed out/);
    expect(items[1]).toHaveTextContent(/Run 5 finished\./);
    first.unmount();

    mockApi(routes);
    renderWithProviders(<ExtractionBar account={withRuns(doneRun)} />);
    await screen.findByText("Done");
    expect(screen.queryByText(/Extraction history/)).toBeNull();
  });
});

describe("ValueActions scoping", () => {
  const value = { ...(values[0] as Value), status: "discrepancy" as const };
  const view = (current?: boolean) =>
    renderWithProviders(
      <ValueActions value={{ ...value, current }} accountId={1} onCorrect={() => undefined} />,
    );
  const latest = { ...account, latest_done_run: { ...doneRun, id: 7 } };

  it("disables decisions and says why when the value's run was replaced", async () => {
    mockApi({ ...routes, "GET /api/accounts/1": latest });
    view(false);
    expect(await screen.findByText(/From extraction run 5, replaced by run 7/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Correct value" })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Accept anyway/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Investigate this value/ })).toBeDisabled();
  });

  it("turns a stale 409 into refreshed context and a link to the current value", async () => {
    const message = "This value is from extraction run 5; run 7 replaced it.";
    const original = { ...(values[0] as Value), current: true };
    let replaced = false;
    mockApi({
      ...routes,
      "GET /api/accounts/1": () => json(replaced ? latest : account),
      "GET /api/accounts/1/values": () =>
        json(
          replaced
            ? [
                { ...original, current: false },
                { ...original, id: 300, run_id: 7, current: true },
              ]
            : [original],
        ),
      "POST /api/values/100/decision": () => {
        replaced = true;
        return json({ detail: message }, 409);
      },
    });
    renderWithProviders(
      <ValueActions value={original} accountId={1} onCorrect={() => undefined} />,
    );
    await userEvent.setup().click(await screen.findByRole("button", { name: "Approve value" }));
    expect(await screen.findByText(message)).toBeVisible();
    expect(await screen.findByRole("link", { name: "Open current value" })).toHaveAttribute(
      "href",
      "/review/1?value=300",
    );
    expect(screen.getByRole("button", { name: "Approve value" })).toBeDisabled();
  });

  // The server replaced the value while a form was open: the next decision answers 409.
  const replacedOnPost = (message: string) => {
    const original = { ...(values[0] as Value), current: true };
    let replaced = false;
    mockApi({
      ...routes,
      "GET /api/accounts/1": () => json(replaced ? latest : account),
      "GET /api/accounts/1/values": () =>
        json(
          replaced
            ? [
                { ...original, current: false },
                { ...original, id: 300, run_id: 7, current: true },
              ]
            : [original],
        ),
      "GET /api/documents/10/lines?page=1": [
        { id: "p1-L9", page: 1, text: "Total $13,100.00", bbox: [72, 200, 300, 212] },
      ],
      "POST /api/values/100/decision": () => {
        replaced = true;
        return json({ detail: message }, 409);
      },
    });
    return original;
  };

  it("guards an open override the same way when the value is replaced", async () => {
    const user = userEvent.setup();
    const original = { ...replacedOnPost("Replaced."), status: "discrepancy" as const };
    renderWithProviders(
      <ValueActions value={original} accountId={1} onCorrect={() => undefined} />,
    );
    await user.click(await screen.findByRole("button", { name: /Accept anyway/ }));
    await user.type(
      screen.getByRole("textbox", { name: /Why accept this value/ }),
      "Broker said so",
    );
    await user.click(screen.getByRole("button", { name: "Accept with this reason" }));
    expect(await screen.findByRole("link", { name: "Open current value" })).toHaveAttribute(
      "href",
      "/review/1?value=300",
    );
    expect(screen.getByRole("button", { name: "Accept with this reason" })).toBeDisabled();
  });

  it("needs a note to correct a value whose document version is unclear", async () => {
    const user = userEvent.setup();
    const original = replacedOnPost("unused");
    const [first] = account.documents;
    if (!first) throw new Error("fixture missing");
    const unclear = {
      ...first,
      identity: { kind: "ambiguous" as const, note: "", related_document_ids: [11] },
    };
    renderWithProviders(
      <CorrectionForm value={original} document={unclear} accountId={1} onDone={() => undefined} />,
    );
    await user.click(await screen.findByRole("button", { name: /Line p1-L9/ }));
    const save = screen.getByRole("button", { name: "Save correction" });
    expect(save).toBeDisabled();
    expect(screen.getByText(/Say why you correct it in the note/)).toBeVisible();
    await user.type(screen.getByRole("textbox", { name: "Note" }), "Broker confirmed");
    expect(save).toBeEnabled();
  });

  it("guards a manual correction the same way when the value is replaced", async () => {
    const user = userEvent.setup();
    const original = replacedOnPost("Replaced.");
    const document = account.documents[0];
    if (!document) throw new Error("fixture missing");
    renderWithProviders(
      <CorrectionForm
        value={original}
        document={document}
        accountId={1}
        onDone={() => undefined}
      />,
    );
    await user.click(await screen.findByRole("button", { name: /Line p1-L9/ }));
    expect(screen.getByText("Page 1, line 9: Total $13,100.00")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Save correction" }));
    expect(await screen.findByRole("link", { name: "Open current value" })).toHaveAttribute(
      "href",
      "/review/1?value=300",
    );
    expect(screen.getByText(/From extraction run 5, replaced by run 7/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Save correction" })).toBeDisabled();
  });

  it("asks for a reason before approving a value whose document version is unclear", async () => {
    const user = userEvent.setup();
    const verified = { ...(values[0] as Value), status: "verified" as const, current: true };
    const fetchMock = mockApi({
      ...routes,
      "GET /api/accounts/1": account,
      "POST /api/values/100/decision": () => json({ ok: true }),
    });
    renderWithProviders(
      <ValueActions value={verified} accountId={1} versionUnclear onCorrect={() => undefined} />,
    );
    expect(
      await screen.findByText(/It is unclear whether this document is the current version/),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Approve value\u2026" }));
    const accept = screen.getByRole("button", { name: "Accept with this reason" });
    expect(accept).toBeDisabled();
    await user.type(
      screen.getByRole("textbox", { name: /although it is unclear which document is current/ }),
      "Broker confirmed the reissue",
    );
    await user.click(accept);
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({
      action: "approved",
      note: "Broker confirmed the reissue",
    });
  });

  it("closes decisions while an extraction is replacing the value, not only once it has", async () => {
    mockApi({ ...routes, "GET /api/accounts/1": withRuns(newRun) });
    renderWithProviders(
      <ValueActions
        value={{ ...(values[0] as Value), current: true }}
        accountId={1}
        onCorrect={() => undefined}
      />,
    );
    expect(
      await screen.findByText(/An extraction is running and will replace this value/),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Approve value" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Correct value" })).toBeDisabled();
  });
});

describe("Recorded and just-finished runs", () => {
  it("labels a run that was already done when the page loaded as recorded", async () => {
    mockApi(routes);
    renderWithProviders(<ExtractionBar account={withRuns({ ...doneRun, recorded: false })} />);
    expect(await screen.findByText(/Recorded run, finished/)).toBeVisible();
    expect(screen.queryByText(/Finished just now/)).toBeNull();
  });
});
