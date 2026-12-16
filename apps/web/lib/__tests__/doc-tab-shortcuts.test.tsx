// @vitest-environment jsdom

/**
 * Sprint 37 — useDocTabShortcuts contract tests.
 *
 * Bindings under test:
 *   - Ctrl+Alt+1..9 → jump to Nth tab (1-indexed).
 *   - Ctrl+Alt+PageDown / Ctrl+Alt+PageUp → cycle forward / backward.
 *   - Ctrl+Alt+W → close the active tab.
 *
 * Strategy: mock workspace + document stores at module level so the
 * hook reads from a deterministic state object. We assert that the
 * right store action fires with the right docId — store internals
 * (LRU, live-cap, etc.) are exercised in their own tests.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";

const activateTabAndOpenPane = vi.fn();
const closeTab = vi.fn();

const wsStoreState = {
  openTabs: [] as { docId: string; format: string }[],
  activateTabAndOpenPane,
  closeTab,
};
const docStoreState = {
  activeDocumentId: null as string | null,
};

vi.mock("@/lib/workspace-store", () => ({
  useWorkspaceStore: {
    getState: () => wsStoreState,
  },
}));
vi.mock("@/lib/document-store", () => ({
  useDocumentStore: {
    getState: () => docStoreState,
  },
}));

import { useDocTabShortcuts } from "../doc-tab-shortcuts";

function Mount() {
  useDocTabShortcuts();
  return null;
}

function dispatchKey(opts: Partial<KeyboardEventInit> & { key: string }) {
  const ev = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    ...opts,
  });
  act(() => {
    window.dispatchEvent(ev);
  });
  return ev;
}

beforeEach(() => {
  activateTabAndOpenPane.mockClear();
  closeTab.mockClear();
  wsStoreState.openTabs = [
    { docId: "doc-a", format: "docx" },
    { docId: "doc-b", format: "pdf" },
    { docId: "doc-c", format: "xlsx" },
  ];
  docStoreState.activeDocumentId = "doc-a";
});

afterEach(() => {
  cleanup();
});

describe("useDocTabShortcuts — digit jump", () => {
  it("Ctrl+Alt+2 activates the second tab", () => {
    render(<Mount />);
    dispatchKey({ key: "2", ctrlKey: true, altKey: true });
    expect(activateTabAndOpenPane).toHaveBeenCalledWith("doc-b");
  });

  it("Ctrl+Alt+1 activates the first tab", () => {
    render(<Mount />);
    dispatchKey({ key: "1", ctrlKey: true, altKey: true });
    expect(activateTabAndOpenPane).toHaveBeenCalledWith("doc-a");
  });

  it("out-of-range digit no-ops silently", () => {
    render(<Mount />);
    dispatchKey({ key: "9", ctrlKey: true, altKey: true });
    expect(activateTabAndOpenPane).not.toHaveBeenCalled();
  });

  it("ignores digits without the Alt modifier", () => {
    render(<Mount />);
    dispatchKey({ key: "2", ctrlKey: true, altKey: false });
    expect(activateTabAndOpenPane).not.toHaveBeenCalled();
  });
});

describe("useDocTabShortcuts — PageDown / PageUp cycle", () => {
  it("Ctrl+Alt+PageDown steps forward (a → b)", () => {
    render(<Mount />);
    dispatchKey({ key: "PageDown", ctrlKey: true, altKey: true });
    expect(activateTabAndOpenPane).toHaveBeenCalledWith("doc-b");
  });

  it("Ctrl+Alt+PageDown wraps at the last tab (c → a)", () => {
    docStoreState.activeDocumentId = "doc-c";
    render(<Mount />);
    dispatchKey({ key: "PageDown", ctrlKey: true, altKey: true });
    expect(activateTabAndOpenPane).toHaveBeenCalledWith("doc-a");
  });

  it("Ctrl+Alt+PageUp steps backward and wraps (a → c)", () => {
    render(<Mount />);
    dispatchKey({ key: "PageUp", ctrlKey: true, altKey: true });
    expect(activateTabAndOpenPane).toHaveBeenCalledWith("doc-c");
  });

  it("PageDown with no active tab lands on the first tab", () => {
    docStoreState.activeDocumentId = null;
    render(<Mount />);
    dispatchKey({ key: "PageDown", ctrlKey: true, altKey: true });
    expect(activateTabAndOpenPane).toHaveBeenCalledWith("doc-a");
  });
});

describe("useDocTabShortcuts — Windows keeps Ctrl+Alt+Tab", () => {
  it("does not claim Ctrl+Alt+Tab", () => {
    render(<Mount />);
    dispatchKey({ key: "Tab", ctrlKey: true, altKey: true });
    expect(activateTabAndOpenPane).not.toHaveBeenCalled();
  });
});

describe("useDocTabShortcuts — close", () => {
  it("Ctrl+Alt+W closes the active doc tab", () => {
    render(<Mount />);
    dispatchKey({ key: "w", ctrlKey: true, altKey: true });
    expect(closeTab).toHaveBeenCalledWith("doc-a");
  });

  it("Ctrl+Alt+W no-ops when no doc is active", () => {
    docStoreState.activeDocumentId = null;
    render(<Mount />);
    dispatchKey({ key: "w", ctrlKey: true, altKey: true });
    expect(closeTab).not.toHaveBeenCalled();
  });

  it("Ctrl+Alt+W no-ops when active doc is not in the strip", () => {
    docStoreState.activeDocumentId = "doc-not-in-strip";
    render(<Mount />);
    dispatchKey({ key: "w", ctrlKey: true, altKey: true });
    expect(closeTab).not.toHaveBeenCalled();
  });
});

describe("useDocTabShortcuts — editable target guard", () => {
  it("skips when an INPUT has focus", () => {
    render(
      <>
        <input data-testid="text-input" />
        <Mount />
      </>
    );
    const input = document.querySelector("[data-testid='text-input']") as HTMLInputElement;
    input.focus();
    // dispatch from the input element directly so the event target IS
    // the input — the hook reads e.target to gate.
    const ev = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "1",
      ctrlKey: true,
      altKey: true,
    });
    act(() => {
      input.dispatchEvent(ev);
    });
    expect(activateTabAndOpenPane).not.toHaveBeenCalled();
  });

  it("skips when a TEXTAREA has focus", () => {
    render(
      <>
        <textarea data-testid="text-area" />
        <Mount />
      </>
    );
    const ta = document.querySelector("[data-testid='text-area']") as HTMLTextAreaElement;
    ta.focus();
    const ev = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "Tab",
      ctrlKey: true,
      altKey: true,
    });
    act(() => {
      ta.dispatchEvent(ev);
    });
    expect(activateTabAndOpenPane).not.toHaveBeenCalled();
  });
});

describe("useDocTabShortcuts — empty strip", () => {
  it("no-ops when openTabs is empty", () => {
    wsStoreState.openTabs = [];
    render(<Mount />);
    dispatchKey({ key: "1", ctrlKey: true, altKey: true });
    dispatchKey({ key: "PageDown", ctrlKey: true, altKey: true });
    dispatchKey({ key: "w", ctrlKey: true, altKey: true });
    expect(activateTabAndOpenPane).not.toHaveBeenCalled();
    expect(closeTab).not.toHaveBeenCalled();
  });
});
