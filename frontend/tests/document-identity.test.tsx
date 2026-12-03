import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { Document, DocumentIdentity } from "../src/api";
import { DocumentStrip } from "../src/components/review/DocumentStrip";
import { useUpload } from "../src/components/review/UploadDrop";
import { account } from "./fixtures";
import { mockApi, renderWithProviders } from "./helpers";

const base = account.documents[0] as Document;
const doc = (id: number, extra: Partial<Document> = {}): Document => ({
  ...base,
  id,
  filename: `quote-${id}.pdf`,
  ...extra,
});
const identity = (
  kind: DocumentIdentity["kind"],
  ids: number[],
  note = "Same number.",
): DocumentIdentity => ({
  kind,
  note,
  related_document_ids: ids,
});

function Strip({ documents }: { documents: Document[] }) {
  const upload = useUpload(1);
  return <DocumentStrip accountOrigin="synthetic" documents={documents} upload={upload} />;
}

const items = () => screen.getAllByRole("listitem").filter((li) => li.querySelector("img"));

describe("Document version state", () => {
  it("shows Current, Superseded by <file>, and orders current before superseded", () => {
    mockApi({});
    const old = doc(1, { superseded_by: 2, identity: identity("revision", [2]) });
    const newer = doc(2, { identity: identity("revision", [1]) });
    renderWithProviders(<Strip documents={[old, newer]} />);
    const [first, second] = items();
    expect(first).toHaveTextContent("quote-2.pdf");
    expect(first).toHaveTextContent("Current revision of quote-1.pdf");
    expect(second).toHaveTextContent("Older version, replaced by quote-2.pdf");
  });

  it("plain document is Current, separate quote says so", () => {
    mockApi({});
    renderWithProviders(
      <Strip documents={[doc(1), doc(2, { identity: identity("separate", [1]) })]} />,
    );
    const [one, two] = items();
    expect(within(one as HTMLElement).getByText("Current")).toBeVisible();
    expect(two).toHaveTextContent("Separate quote");
  });

  it("ambiguous: orders between current and superseded, shows the note and the related files", async () => {
    mockApi({});
    const amb = doc(3, { identity: identity("ambiguous", [4], "Both claim the same date.") });
    const other = doc(4, { identity: identity("ambiguous", [3], "Both claim the same date.") });
    const old = doc(5, { superseded_by: 1 });
    const current = doc(1);
    renderWithProviders(<Strip documents={[old, amb, other, current]} />);
    const names = items().map((li) => li.querySelector("[title]")?.getAttribute("title"));
    expect(names).toEqual(["quote-1.pdf", "quote-3.pdf", "quote-4.pdf", "quote-5.pdf"]);
    expect(screen.getAllByText("Which document is current is unclear")).toHaveLength(2);
    expect(screen.getAllByText("Both claim the same date.")[0]).toBeVisible();
    await userEvent
      .setup()
      .click(screen.getAllByText("Both claim the same date.")[0] as HTMLElement);
    expect(screen.getByText("Compare with quote-4.pdf.")).toBeVisible();
  });

  it("keeps the unreadable-document message", () => {
    mockApi({});
    renderWithProviders(
      <Strip documents={[doc(1, { text_ok: false, problem: "Scanned image." })]} />,
    );
    expect(screen.getByText("Scanned image.")).toBeVisible();
  });
});
