// @vitest-environment jsdom

/**
 * D14 — the report's title ran off the right edge instead of wrapping.
 * The cause was the control itself: a single-line `<input>` cannot wrap,
 * and Moe names a report after the analyst's question, which is long.
 *
 * Collaboration S4 (3 Nov run, register 7) — a title typed before
 * check-out stayed "Untitled" everywhere. The title is a label, not
 * document content: any Can edit member renames it without the
 * check-out, and a rename that fails says so instead of reverting
 * silently.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useCommandsStore } from "@/lib/commands-store";
import { useDocumentStore } from "@/lib/document-store";
import { SimpleDocTitle } from "../simpledoc-title";

// The debounced rename would otherwise reach the network when a test's
// timer fires; the store action itself is covered by its own tests.
vi.mock("@/lib/api", () => ({
  // Echo the PATCHed title back, as the real server does, so the store's
  // reconcile step carries a real title rather than `undefined`.
  apiFetch: vi.fn(async (_path: string, init?: { body?: string }) => ({
    title: init?.body ? (JSON.parse(init.body) as { title: string }).title : "",
    version: 1,
    updatedAt: "2026-01-01T00:00:00.000Z",
  })),
  apiCreateDocumentFromUrl: vi.fn(),
  apiDownloadDocument: vi.fn(),
  apiReplaceDocumentContent: vi.fn(),
  apiUploadFile: vi.fn(),
}));

const DOC_ID = "doc-1";
const WS_ID = "ws-1";

function seedTitle(title: string) {
  useDocumentStore.setState({
    docsById: { [DOC_ID]: { id: DOC_ID, title } },
  } as never);
}

afterEach(() => {
  cleanup();
  useDocumentStore.setState({ docsById: {} } as never);
  useCommandsStore.setState({ workspaces: [] } as never);
});

describe("SimpleDocTitle", () => {
  it("renders a wrapping control, not a single-line input", () => {
    seedTitle("What is Nvidia's latest reported quarterly revenue, and how did it compare?");
    render(<SimpleDocTitle documentId={DOC_ID} readOnly={false} />);

    const field = screen.getByTestId("simpledoc-title");
    expect(field.tagName).toBe("TEXTAREA");
    // It grows to fit instead of scrolling or offering a drag grip, so
    // a long title reads as a heading over two lines.
    expect(field.className).toContain("overflow-hidden");
    expect(field.className).toContain("resize-none");
  });

  it("keeps the title one logical line — a pasted newline collapses to a space", () => {
    seedTitle("Untitled");
    render(<SimpleDocTitle documentId={DOC_ID} readOnly={false} />);
    const field = screen.getByTestId("simpledoc-title") as HTMLTextAreaElement;

    fireEvent.change(field, { target: { value: "Line one\nline two" } });
    expect(field.value).toBe("Line one line two");
  });

  it("keeps a typed space when the debounced rename fires mid-sentence", async () => {
    vi.useFakeTimers();
    try {
      seedTitle("Untitled");
      render(<SimpleDocTitle documentId={DOC_ID} readOnly={false} />);
      const field = screen.getByTestId("simpledoc-title") as HTMLTextAreaElement;
      field.focus();

      fireEvent.change(field, { target: { value: "Global " } });
      // Pause long enough for the debounced rename (trims to "Global").
      await act(async () => {
        await vi.advanceTimersByTimeAsync(700);
      });
      expect(useDocumentStore.getState().docsById[DOC_ID]?.title).toBe("Global");
      // The store echo of the trimmed title must not overwrite the field.
      expect(field.value).toBe("Global ");

      fireEvent.change(field, { target: { value: "Global Datacenter" } });
      expect(field.value).toBe("Global Datacenter");
    } finally {
      vi.useRealTimers();
    }
  });

  it("normalises the trimmed title once the field loses focus", async () => {
    seedTitle("Untitled");
    render(<SimpleDocTitle documentId={DOC_ID} readOnly={false} />);
    const field = screen.getByTestId("simpledoc-title") as HTMLTextAreaElement;
    field.focus();
    fireEvent.change(field, { target: { value: "Global " } });
    await act(async () => {
      field.blur();
    });
    expect(field.value).toBe("Global");
  });

  it("lets the user delete characters, down to empty, without anything coming back", async () => {
    vi.useFakeTimers();
    try {
      seedTitle("Sourcing Market Intelligence Report");
      render(<SimpleDocTitle documentId={DOC_ID} readOnly={false} />);
      const field = screen.getByTestId("simpledoc-title") as HTMLTextAreaElement;
      field.focus();

      for (const typed of ["Sourcing Market", "Sourci", ""]) {
        fireEvent.change(field, { target: { value: typed } });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(700);
        });
        expect(field.value).toBe(typed);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("a failed rename says so, and keeps what was typed so Enter tries again", async () => {
    const { apiFetch } = await import("@/lib/api");
    const patch = vi.mocked(apiFetch);
    patch.mockRejectedValueOnce(Object.assign(new Error("Rate limit exceeded"), { status: 429 }));
    seedTitle("Untitled");
    render(<SimpleDocTitle documentId={DOC_ID} readOnly={false} />);
    const field = screen.getByTestId("simpledoc-title") as HTMLTextAreaElement;
    field.focus();
    fireEvent.change(field, { target: { value: "Checkout doc" } });
    await act(async () => {
      fireEvent.keyDown(field, { key: "Enter" });
    });
    expect(screen.getByTestId("simpledoc-title-failed").textContent).toBe(
      "The title didn't save. Press Enter to try again."
    );
    expect(field.value).toBe("Checkout doc");
    expect(useDocumentStore.getState().docsById[DOC_ID]?.title).toBe("Untitled");

    // Trying again saves it, and the line goes.
    field.focus();
    await act(async () => {
      fireEvent.keyDown(field, { key: "Enter" });
    });
    expect(useDocumentStore.getState().docsById[DOC_ID]?.title).toBe("Checkout doc");
    expect(screen.queryByTestId("simpledoc-title-failed")).toBeNull();
  });

  it("a just-created simpledoc the store does not list yet still saves its title", async () => {
    const { apiFetch } = await import("@/lib/api");
    const patch = vi.mocked(apiFetch);
    patch.mockClear();
    render(<SimpleDocTitle documentId={DOC_ID} readOnly={false} />);
    const field = screen.getByTestId("simpledoc-title") as HTMLTextAreaElement;
    field.focus();
    fireEvent.change(field, { target: { value: "Checkout doc" } });
    await act(async () => {
      fireEvent.keyDown(field, { key: "Enter" });
    });
    expect(patch).toHaveBeenCalledWith(`/documents/${DOC_ID}`, {
      method: "PATCH",
      body: JSON.stringify({ title: "Checkout doc" }),
    });
    expect(screen.queryByTestId("simpledoc-title-failed")).toBeNull();
  });

  it("leaving an untouched title sends nothing", async () => {
    const { apiFetch } = await import("@/lib/api");
    const patch = vi.mocked(apiFetch);
    patch.mockClear();
    render(<SimpleDocTitle documentId={DOC_ID} readOnly={false} />);
    const field = screen.getByTestId("simpledoc-title") as HTMLTextAreaElement;
    field.focus();
    await act(async () => {
      field.blur();
    });
    expect(patch).not.toHaveBeenCalled();
  });

  it("the title is a label: a Can edit member renames it while the simpledoc is not checked out to them", async () => {
    // The socket is read-only (someone else holds it, or nobody does), but the workspace list says Can edit.
    useCommandsStore.setState({
      workspaces: [{ id: WS_ID, name: "Two", role: "editor" }],
    } as never);
    seedTitle("Untitled");
    render(<SimpleDocTitle documentId={DOC_ID} workspaceId={WS_ID} readOnly />);
    const field = screen.getByTestId("simpledoc-title") as HTMLTextAreaElement;
    expect(field.readOnly).toBe(false);
    field.focus();
    fireEvent.change(field, { target: { value: "Checkout doc" } });
    await act(async () => {
      fireEvent.keyDown(field, { key: "Enter" });
    });
    expect(useDocumentStore.getState().docsById[DOC_ID]?.title).toBe("Checkout doc");
  });

  it("Can view reads the title and cannot change it", () => {
    useCommandsStore.setState({
      workspaces: [{ id: WS_ID, name: "Two", role: "viewer" }],
    } as never);
    seedTitle("Outlook");
    render(<SimpleDocTitle documentId={DOC_ID} workspaceId={WS_ID} readOnly={false} />);
    expect((screen.getByTestId("simpledoc-title") as HTMLTextAreaElement).readOnly).toBe(true);
  });

  it("no role known (collaboration off): follows the socket, as before", () => {
    seedTitle("Outlook");
    render(<SimpleDocTitle documentId={DOC_ID} workspaceId={WS_ID} readOnly />);
    expect((screen.getByTestId("simpledoc-title") as HTMLTextAreaElement).readOnly).toBe(true);
  });

  it("does not let a title arriving from outside overwrite what the user is editing", async () => {
    seedTitle("Sourcing Market Intelligence Report");
    render(<SimpleDocTitle documentId={DOC_ID} readOnly={false} />);
    const field = screen.getByTestId("simpledoc-title") as HTMLTextAreaElement;
    field.focus();
    fireEvent.change(field, { target: { value: "Sourci" } });

    await act(async () => {
      seedTitle("Sourci. Needs to be 70-100 slides in…");
    });
    expect(field.value).toBe("Sourci");
  });
});
