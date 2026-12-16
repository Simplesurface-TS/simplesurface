// @vitest-environment jsdom

/**
 * CEO's rule (review N-11): a prompt chip never throws away what the analyst typed in Moe's box. An empty box
 * gets the chip's text; a box with text keeps it and gets the chip's text on a new line. Nothing is sent.
 * Both ways a workspace chip reaches Moe: into the open chat (a staged prompt with `append`), or a fresh thread.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { RunMoeOptions } from "@/lib/moe-run";
import type * as SourcesApi from "@/lib/sources-api";
import type * as MoeRun from "@/lib/moe-run";
import type * as Api from "@/lib/api";
import type * as SessionsApi from "@/lib/sessions-api";

vi.mock("@/lib/agents/use-agents", () => ({
  useAgents: () => ({
    agents: [],
    isLoading: false,
    error: null,
    refetch: () => {},
    deleteAgent: async () => {},
  }),
}));
vi.mock("@/lib/moe-studio/use-connectors", () => ({ useConnectors: () => ({ connectors: [] }) }));
vi.mock("@/lib/moe-studio/use-visible-models", () => ({
  useVisibleModels: () => ({ models: [], isLoading: false, error: null }),
}));
vi.mock("@/lib/sources-api", async (importOriginal) => {
  const actual = await importOriginal<typeof SourcesApi>();
  return {
    ...actual,
    fetchSessionSources: vi.fn().mockResolvedValue([]),
    fetchSessionCitations: vi.fn().mockResolvedValue([]),
  };
});
const runMoeMock = vi.hoisted(() => vi.fn<(options: RunMoeOptions) => () => void>(() => vi.fn()));
vi.mock("@/lib/moe-run", async (importOriginal) => {
  const actual = await importOriginal<typeof MoeRun>();
  return { ...actual, runMoe: runMoeMock };
});
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof Api>();
  return { ...actual, apiFetch: vi.fn().mockResolvedValue({}) };
});
vi.mock("@/lib/sessions-api", async (importOriginal) => {
  const actual = await importOriginal<typeof SessionsApi>();
  return {
    ...actual,
    fetchSessions: vi.fn().mockResolvedValue({ runs: [], limit: 20, offset: 0 }),
    fetchSessionDetail: vi.fn(),
    fetchCanvasArtifacts: vi.fn().mockResolvedValue(null),
  };
});
vi.mock("@/lib/api-filing", () => ({
  apiFileThread: vi.fn().mockResolvedValue(null),
  apiGetThreadReportState: vi.fn().mockResolvedValue({ documentId: null, exploring: false }),
  apiAnswerFiling: vi.fn(),
  apiUndoFiling: vi.fn(),
}));

import { MoePrompt } from "../moe-prompt";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useSessionsStore } from "@/lib/sessions-store";

const FILL = "Which Indian port grew fastest since 2022?";
const input = () => screen.getByTestId("moe-prompt-input") as HTMLTextAreaElement;

beforeEach(() => {
  window.localStorage.clear();
  runMoeMock.mockClear();
  Element.prototype.scrollIntoView = vi.fn();
  useWorkspaceStore.setState({
    moePanelOpen: true,
    docPanelOpen: false,
    pendingMoeAutoRun: null,
    stagedMoePrompt: null,
    pendingFreshMoeThread: null,
  });
  useSessionsStore.setState({ currentRunId: null, sessionsByWorkspace: {} });
});
afterEach(() => {
  cleanup();
  useWorkspaceStore.setState({
    moePanelOpen: false,
    stagedMoePrompt: null,
    pendingFreshMoeThread: null,
  });
});

describe("a prompt chip in Moe's box (review N-11)", () => {
  it("open chat, empty box: the chip's text fills it; nothing is sent", () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    act(() => useWorkspaceStore.getState().openMoeWithPrompt({ prompt: FILL, append: true }));
    expect(input().value).toBe(FILL);
    expect(runMoeMock).not.toHaveBeenCalled();
  });

  it("open chat, box with text: the text stays and the chip's text goes on a new line", () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    fireEvent.change(input(), { target: { value: "Ports on the west coast only.  " } });
    act(() => useWorkspaceStore.getState().openMoeWithPrompt({ prompt: FILL, append: true }));
    expect(input().value).toBe(`Ports on the west coast only.\n${FILL}`);
    expect(runMoeMock).not.toHaveBeenCalled();
  });

  it("a fresh thread keeps what was typed, with the chip's text after it", () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    fireEvent.change(input(), { target: { value: "Ports on the west coast only." } });
    act(() => useWorkspaceStore.getState().startFreshMoeThread(FILL));
    expect(input().value).toBe(`Ports on the west coast only.\n${FILL}`);
    expect(runMoeMock).not.toHaveBeenCalled();
  });

  it("other staged prompts (no append) still replace the box, as before", () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    fireEvent.change(input(), { target: { value: "draft" } });
    act(() => useWorkspaceStore.getState().openMoeWithPrompt({ prompt: "Explain this block" }));
    expect(input().value).toBe("Explain this block");
  });
});
