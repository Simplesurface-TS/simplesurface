// @vitest-environment jsdom

/** The composer's tier switch: the pick goes out with the run, is remembered, follows an opened chat, and locks while running. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { RunMoeOptions } from "@/lib/moe-run";
import type { SessionDetail } from "@/lib/sessions-api";

vi.mock("@/lib/agents/use-agents", () => ({
  useAgents: () => ({
    agents: [],
    isLoading: false,
    error: null,
    refetch: () => {},
    deleteAgent: async () => {},
  }),
}));
vi.mock("@/lib/moe-studio/use-visible-models", () => ({
  useVisibleModels: () => ({ models: [], isLoading: false, error: null }),
}));
vi.mock("@/lib/sources-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sources-api")>();
  return {
    ...actual,
    fetchSessionSources: vi.fn().mockResolvedValue([]),
    fetchSessionCitations: vi.fn().mockResolvedValue([]),
  };
});

const runMoeMock = vi.hoisted(() => vi.fn<(options: RunMoeOptions) => () => void>(() => () => {}));
vi.mock("@/lib/moe-run", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/moe-run")>();
  return { ...actual, runMoe: runMoeMock };
});
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiFetch: vi.fn().mockResolvedValue({}) };
});

const fetchSessionDetailMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/sessions-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sessions-api")>();
  return {
    ...actual,
    fetchSessions: vi.fn().mockResolvedValue({ runs: [], limit: 20, offset: 0 }),
    fetchSessionDetail: fetchSessionDetailMock,
    fetchCanvasArtifacts: vi.fn().mockResolvedValue(null),
  };
});

import { MoePrompt } from "../moe-prompt";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useSessionsStore } from "@/lib/sessions-store";

function detail(tier: "casual" | "serious" | null): SessionDetail {
  return {
    run: {
      id: "run-1",
      title: "A conversation",
      status: "completed",
      started_at: new Date().toISOString(),
      last_message_at: new Date().toISOString(),
      ended_at: new Date().toISOString(),
      total_credits_billed: 0,
      spent_usd: 0,
      fallback_used: false,
      stop_reason: null,
      last_persisted_frame_id: null,
      tier,
    },
    messages: [],
    plans: [],
  };
}

const KEY = "blitz:moe-tier-v1";
const send = (text: string) => {
  fireEvent.change(screen.getByTestId("moe-prompt-input"), { target: { value: text } });
  fireEvent.click(screen.getByTestId("moe-prompt-submit"));
};

beforeEach(() => {
  useWorkspaceStore.setState({ moePanelOpen: true });
  Element.prototype.scrollIntoView = vi.fn();
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  runMoeMock.mockClear();
  fetchSessionDetailMock.mockReset();
  useWorkspaceStore.setState({ moePanelOpen: false });
  useSessionsStore.setState({ currentRunId: null });
});

describe("MoePrompt composer: the tier switch", () => {
  it("starts a new chat on $ and sends that tier with the run", () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    expect(screen.getByTestId("moe-tier-casual").getAttribute("aria-checked")).toBe("true");
    send("Size the market");
    expect(runMoeMock.mock.calls[0]![0].tier).toBe("casual");
  });

  it("sends $$ once picked, and remembers the pick for the next chat", () => {
    const first = render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    fireEvent.click(screen.getByTestId("moe-tier-serious"));
    expect(window.localStorage.getItem(KEY)).toBe("serious");
    send("Size the market");
    expect(runMoeMock.mock.calls[0]![0].tier).toBe("serious");
    first.unmount();

    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    expect(screen.getByTestId("moe-tier-serious").getAttribute("aria-checked")).toBe("true");
  });

  it("falls back to $ when storage holds nothing usable", () => {
    window.localStorage.setItem(KEY, "platinum");
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    expect(screen.getByTestId("moe-tier-casual").getAttribute("aria-checked")).toBe("true");
  });

  it("shows an opened chat's own tier, over the remembered pick", async () => {
    window.localStorage.setItem(KEY, "casual");
    useSessionsStore.setState({ currentRunId: "run-1" });
    fetchSessionDetailMock.mockResolvedValue(detail("serious"));
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    await waitFor(() =>
      expect(screen.getByTestId("moe-tier-serious").getAttribute("aria-checked")).toBe("true")
    );
    expect(window.localStorage.getItem(KEY)).toBe("casual");
  });

  it("is locked while a run is in progress", () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    send("Size the market");
    const two = screen.getByTestId("moe-tier-serious");
    expect(two.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(two);
    expect(screen.getByTestId("moe-tier-casual").getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("moe-tier-locked").textContent).toBe(
      "Switch after this answer finishes"
    );
  });

  it("applies to the next message and to the chat from then on", () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    send("Size the market");
    expect(runMoeMock.mock.calls[0]![0].tier).toBe("casual");
    // The first answer finishes: the switch frees up.
    act(() => {
      const events = runMoeMock.mock.calls[0]![0];
      events.onRunStarted?.("run-1");
      events.onRunCompleted?.({
        runId: "run-1",
        stopReason: null,
        sources: [],
        fallbackUsed: false,
      });
    });
    expect(screen.getByTestId("moe-tier-serious").getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(screen.getByTestId("moe-tier-serious"));
    // The very next message goes out on $$, and so does the one after it.
    send("Now the segments");
    expect(runMoeMock.mock.calls[1]![0].tier).toBe("serious");
    act(() => {
      const events = runMoeMock.mock.calls[1]![0];
      events.onRunStarted?.("run-1");
      events.onRunCompleted?.({
        runId: "run-1",
        stopReason: null,
        sources: [],
        fallbackUsed: false,
      });
    });
    send("And the outlook");
    expect(runMoeMock.mock.calls[2]![0].tier).toBe("serious");
    expect(screen.getByTestId("moe-tier-serious").getAttribute("aria-checked")).toBe("true");
  });
});
