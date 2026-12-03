import { describe, expect, it } from "vitest";
import { api, ApiError } from "../src/api";
import { json, mockApi } from "./helpers";

describe("api client", () => {
  it("raises the server's detail as an ApiError", async () => {
    mockApi({
      "POST /api/values/3/decision": () => json({ detail: "The quote is not on page 2." }, 422),
    });
    const attempt = api.decide(3, { action: "corrected", value_text: "$1", page: 2, line_id: "x" });
    await expect(attempt).rejects.toBeInstanceOf(ApiError);
    await expect(attempt).rejects.toMatchObject({
      status: 422,
      message: "The quote is not on page 2.",
    });
  });

  it("keeps the 409 body, so an ambiguous complaint's candidates reach the picker", async () => {
    const candidates = [{ value_id: 5 }, { value_id: 6 }];
    mockApi({
      "POST /api/investigations": () =>
        json({ detail: "Choose the one it is about.", candidates }, 409),
    });
    const attempt = api.investigate({ account_id: 1, complaint: "Total looks off" });
    await expect(attempt).rejects.toMatchObject({
      status: 409,
      message: "Choose the one it is about.",
      body: { candidates },
    });
  });

  it("sends the confirmed question value with an approval, and only the note otherwise", async () => {
    const fetchMock = mockApi({ "POST /api/investigations/7/approve": {} });
    await api.approve(7, "Checked", 101);
    await api.approve(7, "Checked");
    const bodies = fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
    expect(bodies).toEqual([
      { note: "Checked", confirm_question_value_id: 101 },
      { note: "Checked" },
    ]);
  });

  it("posts a chosen value together with the complaint", async () => {
    const fetchMock = mockApi({ "POST /api/investigations": {} });
    await api.investigate({ account_id: 1, complaint: "Total looks off", value_id: 6 });
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      account_id: 1,
      complaint: "Total looks off",
      value_id: 6,
    });
  });

  it("raises a stale-value 409 with the server's sentence", async () => {
    const detail =
      "This value is from extraction run 3; run 4 replaced it. Decide on the current value.";
    mockApi({ "POST /api/values/3/decision": () => json({ detail }, 409) });
    const attempt = api.decide(3, { action: "approved" });
    await expect(attempt).rejects.toMatchObject({ status: 409, message: detail });
  });

  it("uploads PDFs as multipart files", async () => {
    const fetchMock = mockApi({ "POST /api/accounts/1/documents": [] });
    await api.uploadDocuments(1, [new File(["%PDF"], "a.pdf", { type: "application/pdf" })]);
    const body = fetchMock.mock.calls[0]?.[1]?.body as FormData;
    expect((body.get("files") as File).name).toBe("a.pdf");
  });
});
