// @vitest-environment jsdom

/**
 * Sprint M4 / PR M4-2 — sanitize pasted HTML in the USER's own message
 * bubble. M2-A (Sprint M2) fixed the assistant render path; a user who
 * pasted raw HTML into chat still saw it painted as literal tags in their
 * own bubble (a separate, unsanitized render path). This pins:
 *   - a user message carrying `<b>bold</b>` and a `<ul><li>` renders as
 *     clean text (no literal tag characters reach the DOM);
 *   - a plain-text/plain-markdown user message renders byte-identical
 *     (this stays a plain-text render, not ReactMarkdown — the user's own
 *     typed text is never reinterpreted as markdown).
 *
 * Mirrors moe-prompt-plan-checkpoint.test.tsx's mocking strategy (mock
 * runMoe + apiFetch + useAgents, drive the composer via the real
 * MoePrompt so the actual render path under test is exercised, not a
 * hand-extracted stand-in).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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
import { useWorkspaceStore } from "@/lib/workspace-store";

beforeEach(() => {
  useWorkspaceStore.setState({ moePanelOpen: true });
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  runMoeMock.mockClear();
  useWorkspaceStore.setState({ moePanelOpen: false });
});

function sendViaButton(text: string) {
  fireEvent.change(screen.getByTestId("moe-prompt-input"), { target: { value: text } });
  fireEvent.click(screen.getByTestId("moe-prompt-submit"));
}

describe("MoePrompt — user message bubble sanitization (M4-2)", () => {
  it("renders pasted raw HTML as clean text, never literal tags", () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);

    sendViaButton("<b>bold</b> and <ul><li>one</li><li>two</li></ul>");

    const bubble = screen.getByTestId("moe-user-message-0");
    expect(bubble.textContent).not.toMatch(/<\/?[a-z]/i);
    expect(bubble.textContent).toContain("bold");
    expect(bubble.textContent).toContain("one");
    expect(bubble.textContent).toContain("two");
  });

  it("renders a plain-text user message byte-identical", () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);

    const plain = "Revenue grew when x < y and margin > 10%.";
    sendViaButton(plain);

    expect(screen.getByTestId("moe-user-message-0").textContent).toBe(plain);
  });

  it("does not send the sanitized text to the model — the raw typed text is preserved for the run", () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);

    const raw = "<b>bold</b> please";
    sendViaButton(raw);

    expect(runMoeMock).toHaveBeenCalledOnce();
    expect(runMoeMock.mock.calls[0]?.[0]?.prompt).toBe(raw);
  });
});
