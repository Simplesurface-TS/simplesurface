// @vitest-environment jsdom

/**
 * Item 23: Escape closes what is open and never clears the message box; Enter vs Ctrl+Enter follows the analyst's own
 * setting exactly, in both settings.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { RunMoeOptions } from "@/lib/moe-run";

vi.mock("@/lib/agents/use-agents", () => ({
  useAgents: () => ({
    agents: [],
    isLoading: false,
    error: null,
    refetch: () => {},
    deleteAgent: async () => {},
  }),
}));

const runMoeMock = vi.hoisted(() => vi.fn<(options: RunMoeOptions) => () => void>(() => () => {}));
vi.mock("@/lib/moe-run", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/moe-run")>();
  return { ...actual, runMoe: runMoeMock };
});

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiFetch: vi.fn().mockResolvedValue({}) };
});

import { MoePrompt } from "../moe-prompt";
import { CitationGroup } from "@/components/moe/citation-marker";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useSourcesStore } from "@/lib/sources-store";
import { saveMoeSendMode } from "@/lib/moe-send-mode";

beforeEach(() => {
  useWorkspaceStore.setState({ moePanelOpen: true });
  Element.prototype.scrollIntoView = vi.fn();
  runMoeMock.mockClear();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  useWorkspaceStore.setState({ moePanelOpen: false });
  useSourcesStore.setState({ activeSessionId: null, sessions: {} });
});

const box = () => screen.getByTestId("moe-prompt-input") as HTMLTextAreaElement;

function type(text: string) {
  fireEvent.change(box(), { target: { value: text } });
}

describe("Enter follows the analyst's own setting", () => {
  it("Ctrl+Enter setting (the default): Enter adds a line and sends nothing; Ctrl+Enter and Cmd+Enter send", () => {
    render(<MoePrompt workspaceName="ws" workspaceId="ws-1" />);
    type("How big is the Indian coffee market?");
    // Plain Enter is a newline: the key is not taken, so the box adds its line.
    expect(fireEvent.keyDown(box(), { key: "Enter" })).toBe(true);
    expect(runMoeMock).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(box(), { key: "Enter", shiftKey: true })).toBe(true);
    expect(runMoeMock).not.toHaveBeenCalled();
    fireEvent.keyDown(box(), { key: "Enter", ctrlKey: true });
    expect(runMoeMock).toHaveBeenCalledTimes(1);
  });

  it("Ctrl+Enter setting: Cmd+Enter sends too", () => {
    render(<MoePrompt workspaceName="ws" workspaceId="ws-1" />);
    type("A question");
    fireEvent.keyDown(box(), { key: "Enter", metaKey: true });
    expect(runMoeMock).toHaveBeenCalledTimes(1);
  });

  it("Enter setting: Enter sends; Shift+Enter and Ctrl+Enter add a line", () => {
    saveMoeSendMode("enter");
    render(<MoePrompt workspaceName="ws" workspaceId="ws-1" />);
    type("A question");
    // Shift+Enter and Ctrl+Enter are left to the box (a new line): nothing is sent.
    expect(fireEvent.keyDown(box(), { key: "Enter", shiftKey: true })).toBe(true);
    expect(fireEvent.keyDown(box(), { key: "Enter", ctrlKey: true })).toBe(true);
    expect(runMoeMock).not.toHaveBeenCalled();
    // Plain Enter is taken and sends.
    expect(fireEvent.keyDown(box(), { key: "Enter" })).toBe(false);
    expect(runMoeMock).toHaveBeenCalledTimes(1);
  });

  it("a change of setting is followed at once", () => {
    render(<MoePrompt workspaceName="ws" workspaceId="ws-1" />);
    type("A question");
    act(() => saveMoeSendMode("enter"));
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(runMoeMock).toHaveBeenCalledTimes(1);
  });

  it("an Enter that picks a character in an input method sends nothing", () => {
    saveMoeSendMode("enter");
    render(<MoePrompt workspaceName="ws" workspaceId="ws-1" />);
    type("こんにちは");
    fireEvent.keyDown(box(), { key: "Enter", isComposing: true });
    expect(runMoeMock).not.toHaveBeenCalled();
  });
});

describe("Escape never clears the message box", () => {
  it("Escape in the box keeps the draft, whether it closes the panel or not", () => {
    render(<MoePrompt workspaceName="ws" workspaceId="ws-1" />);
    type("a half-written question");
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(runMoeMock).not.toHaveBeenCalled();
    // Reopened, the words are still there.
    act(() => useWorkspaceStore.setState({ moePanelOpen: true }));
    expect(box().value).toBe("a half-written question");
  });
});

describe("Escape closes an open source card and nothing else", () => {
  it("a card open under the pointer closes on Escape from the message box; the panel keeps listening for nothing", () => {
    useSourcesStore.setState({
      activeSessionId: "sess",
      sessions: {
        sess: {
          sources: [
            {
              id: "row-1",
              source_id: "s1",
              url: "https://a.example/x",
              title: "A source",
              published_at: null,
              excerpt: "The passage.",
              created_at: "2026-10-01T00:00:00Z",
            },
          ],
          citations: [],
          loadedAt: Date.now(),
          loading: false,
        },
      },
    });
    const panelSees = vi.fn();
    render(
      // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- stands in for the Moe panel's key handler
      <div onKeyDown={panelSees}>
        <textarea data-testid="composer" defaultValue="keep me" />
        <CitationGroup items={[{ sourceId: "s1" }]} />
      </div>
    );
    fireEvent.mouseEnter(screen.getByTestId("citation-marker").parentElement!);
    expect(screen.getByTestId("citation-card")).toBeTruthy();
    const composer = screen.getByTestId("composer") as HTMLTextAreaElement;
    composer.focus();
    fireEvent.keyDown(composer, { key: "Escape" });
    expect(screen.queryByTestId("citation-card")).toBeNull();
    // The panel around it never heard the key, and the box still holds its words.
    expect(panelSees).not.toHaveBeenCalled();
    expect(composer.value).toBe("keep me");
    // With nothing open, Escape reaches the panel as before.
    fireEvent.keyDown(composer, { key: "Escape" });
    expect(panelSees).toHaveBeenCalledTimes(1);
  });
});
