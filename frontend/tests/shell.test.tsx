import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { health } from "./fixtures";
import { json, mockApi, renderApp } from "./helpers";

describe("Shell budget indicator", () => {
  it("shows spend against the total cap and whether a key is set", async () => {
    mockApi({ "GET /api/health": health, "GET /api/accounts": [] });
    renderApp("/review");
    expect(await screen.findByText("of $15.00")).toBeVisible();
    expect(screen.getByRole("meter", { name: "Budget spent" })).toHaveAttribute(
      "aria-valuenow",
      "1.2",
    );
    expect(screen.getByText("API key set")).toBeVisible();
    expect(await screen.findByText(/No accounts yet\. Create one/)).toBeVisible();
  });

  it("states a model access problem in plain words", async () => {
    mockApi({
      "GET /api/health": {
        ...health,
        model_access: { ...health.model_access, ok: false, problem: "No API key is set." },
      },
      "GET /api/accounts": [],
    });
    renderApp("/review");
    expect(await screen.findByText("No API key is set.")).toBeVisible();
  });

  it("says when the backend cannot be reached", async () => {
    mockApi({ "GET /api/health": () => json({ detail: "down" }, 503), "GET /api/accounts": [] });
    renderApp("/review");
    expect(await screen.findByText("Backend not reachable")).toBeVisible();
  });
});
