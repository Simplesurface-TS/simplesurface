// @vitest-environment jsdom

/**
 * "Made from <deck>" (Open as PPTX, 24 Nov): the line above a PPTX made from a deck names the deck and opens it; it is
 * not shown when the deck is not in the list (deleted, moved).
 */

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useDocumentStore } from "@/lib/document-store";
import { MadeFromLine } from "../made-from-line";

const row = (id: string, title: string, format: string) => ({
  id,
  workspaceId: "ws-1",
  title,
  format,
  mimeType: "application/octet-stream",
  sizeBytes: 1,
  storagePath: `/${id}`,
  fileId: null,
  position: 0,
  version: 1,
  createdAt: "2026-11-24T00:00:00.000Z",
  updatedAt: "2026-11-24T00:00:00.000Z",
  isDirty: false,
  isSaving: false,
  lastSavedAt: null,
  saveError: null,
  lastSaveError: null,
});

afterEach(cleanup);

describe("MadeFromLine", () => {
  it("names the deck the PPTX was made from, and opens it", () => {
    useDocumentStore.setState({
      docsById: {
        deck: row("deck", "Harbor deck", "simpleslides"),
        pp: { ...row("pp", "Harbor deck.pptx", "pptx"), madeFromDocumentId: "deck" },
      } as never,
      docOrder: ["deck", "pp"],
      activeDocumentId: "pp",
    });
    render(<MadeFromLine deckId="deck" />);
    expect(screen.getByTestId("made-from-line").textContent).toBe("Made fromHarbor deck");
    fireEvent.click(screen.getByTestId("made-from-open"));
    expect(useDocumentStore.getState().activeDocumentId).toBe("deck");
  });

  it("says nothing when the deck is not in the list", () => {
    useDocumentStore.setState({ docsById: {} as never, docOrder: [], activeDocumentId: null });
    render(<MadeFromLine deckId="gone" />);
    expect(screen.queryByTestId("made-from-line")).toBeNull();
  });
});
