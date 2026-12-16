// @vitest-environment jsdom

/**
 * 3.5.11 Name the deck, in the app: the file card's Rename, Moe's rename frame, and the name a download is saved as.
 * The API is mocked at `apiFetch`, so the real document store sends the real PATCH.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type * as ApiLib from "@/lib/api";

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = (await importOriginal()) as typeof ApiLib;
  return {
    ...actual,
    apiFetch: (path: string, opts?: RequestInit) => fetchMock(path, opts),
    getActiveClerkToken: vi.fn(async () => "test-token"),
  };
});

import { CardName } from "@/components/moe/files/card-name";
import { useDocumentStore } from "@/lib/document-store";
import { applyMoeRename, RENAME_FILE_TOOL } from "@/lib/moe-rename";
import { deckFileName } from "@/lib/api-simpleslides";

const DECK = "33333333-3333-4333-8333-333333333333";

function listDeck(title = "Slides from the chat") {
  useDocumentStore.setState({
    workspaceId: "ws1",
    activeDocumentId: DECK,
    docOrder: [DECK],
    docsById: {
      [DECK]: {
        id: DECK,
        title,
        format: "simpleslides",
        version: 3,
        isDirty: false,
      },
    },
  } as never);
}

/** The PATCH answers with the row as the server saved it: the exact words, one version on. */
function serverSaves() {
  fetchMock.mockImplementation(async (path: string, opts?: RequestInit) => {
    if (opts?.method === "PATCH" && path === `/documents/${DECK}`) {
      const { title } = JSON.parse(String(opts.body)) as { title: string };
      return { id: DECK, title, version: 4, updatedAt: new Date().toISOString() };
    }
    throw new Error(`unexpected ${path}`);
  });
}

const patches = () =>
  fetchMock.mock.calls
    .filter(([, o]) => (o as RequestInit | undefined)?.method === "PATCH")
    .map(([p, o]) => ({ path: p, body: JSON.parse(String((o as RequestInit).body)) }));

beforeEach(() => {
  fetchMock.mockReset();
  listDeck();
});
afterEach(() => cleanup());

describe("the file card: Rename", () => {
  it("renames the made deck in place, the same PATCH", async () => {
    serverSaves();
    const onOpen = vi.fn();
    const Card = () => {
      const name = useDocumentStore((s) => s.docsById[DECK]?.title ?? "");
      return (
        <CardName documentId={DECK} name={name} canRename onOpen={onOpen} onError={() => {}} />
      );
    };
    render(<Card />);
    fireEvent.click(screen.getByTestId("moe-file-card-rename"));
    const field = screen.getByTestId("moe-file-card-name-input");
    fireEvent.change(field, { target: { value: "Battery outlook 2030" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() =>
      expect(screen.getByTestId("moe-file-card-title").textContent).toBe("Battery outlook 2030")
    );
    expect(patches()).toEqual([
      { path: `/documents/${DECK}`, body: { title: "Battery outlook 2030" } },
    ]);
    fireEvent.click(screen.getByTestId("moe-file-card-title"));
    expect(onOpen).toHaveBeenCalledWith(DECK);
  });

  it("a card from another chat offers no Rename", () => {
    render(
      <CardName
        documentId={DECK}
        name="Deck"
        canRename={false}
        onOpen={() => {}}
        onError={() => {}}
      />
    );
    expect(screen.queryByTestId("moe-file-card-rename")).toBeNull();
  });
});

describe("Moe renamed it (rename_file)", () => {
  it("the files list has the name as saved, with nothing sent", () => {
    expect(RENAME_FILE_TOOL).toBe("rename_file");
    let applied = false;
    act(() => {
      applied = applyMoeRename({
        documentId: DECK,
        title: "Heat pumps 2030",
        format: "simpleslides",
      });
    });
    expect(applied).toBe(true);
    expect(useDocumentStore.getState().docsById[DECK]?.title).toBe("Heat pumps 2030");
    expect(fetchMock).not.toHaveBeenCalled();
    // A frame that is not a rename changes nothing.
    expect(applyMoeRename({ documentId: DECK })).toBe(false);
    expect(useDocumentStore.getState().docsById[DECK]?.title).toBe("Heat pumps 2030");
  });
});

describe("the name a download is saved as", () => {
  it("is the deck's name with the format's extension, as the server names it", () => {
    expect(deckFileName("Q3 outlook: Europe – draft", "pptx")).toBe(
      "Q3 outlook Europe – draft.pptx"
    );
    expect(deckFileName("Battery outlook", "pdf")).toBe("Battery outlook.pdf");
    expect(deckFileName("Board deck.simpleslides", "pdf")).toBe("Board deck.pdf");
    expect(deckFileName("  ", "pptx")).toBe("Deck.pptx");
  });
});
