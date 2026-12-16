// @vitest-environment jsdom

/**
 * A failed turn says why and offers one Retry (staging stress test, 13 Oct).
 *
 * - A thread whose last question the server recorded as failed (`status: "errored"`) shows that failure with Retry,
 *   never the "you navigated away" card, which stays for a stream the client lost.
 * - Retry re-runs the question with `retry: true` and never adds a second copy of it to the thread, however many
 *   times it is pressed.
 */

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

const fetchSessionsMock = vi.hoisted(() =>
  vi.fn().mockResolvedValue({ runs: [], limit: 20, offset: 0 })
);
const fetchSessionDetailMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/sessions-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sessions-api")>();
  return {
    ...actual,
    fetchSessions: fetchSessionsMock,
    fetchSessionDetail: fetchSessionDetailMock,
    fetchCanvasArtifacts: vi.fn().mockResolvedValue(null),
  };
});

import { MoePrompt } from "../moe-prompt";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useSessionsStore } from "@/lib/sessions-store";

function erroredDetail(stopReason: string | null): SessionDetail {
  return {
    run: {
      id: "run-failed-1",
      title: "Failed",
      status: "errored",
      started_at: new Date().toISOString(),
      last_message_at: new Date().toISOString(),
      ended_at: new Date().toISOString(),
      total_credits_billed: 0,
      spent_usd: 0,
      fallback_used: false,
      stop_reason: stopReason,
      last_persisted_frame_id: null,
    },
    messages: [
      {
        id: "m1",
        role: "user",
        segments: [{ type: "text", text: "Research the widget market" }],
        tool_calls: [],
        sequence_num: 1,
        created_at: new Date().toISOString(),
        round_id: "round-1",
      },
    ],
    plans: [],
  };
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  fetchSessionsMock.mockReset().mockResolvedValue({ runs: [], limit: 20, offset: 0 });
  fetchSessionDetailMock.mockReset();
  useWorkspaceStore.setState({ moePanelOpen: true });
  useSessionsStore.setState({ currentRunId: null, sessionsByWorkspace: {} });
});

afterEach(() => {
  cleanup();
  runMoeMock.mockClear();
  useWorkspaceStore.setState({ moePanelOpen: false });
  useSessionsStore.setState({ currentRunId: null, sessionsByWorkspace: {} });
});

async function openFailedThread(stopReason: string | null) {
  fetchSessionDetailMock.mockResolvedValue(erroredDetail(stopReason));
  render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
  act(() => {
    useSessionsStore.getState().setCurrentRunId("run-failed-1");
  });
  await waitFor(() => {
    expect(screen.getByTestId("moe-retry-button")).toBeTruthy();
  });
}

describe("MoePrompt — a failed turn says why and offers Retry", () => {
  it("shows the server's model-service failure, not the navigated-away card", async () => {
    await openFailedThread("model_unavailable");
    expect(screen.getByRole("alert").textContent).toContain(
      "Moe's model service isn't responding right now."
    );
    expect(screen.queryByTestId("moe-paused-resume")).toBeNull();
    expect(document.body.textContent).not.toContain("navigated away");
    expect(document.body.textContent).not.toMatch(/rephras/i);
  });

  it("shows a plain failure for any other server-recorded error", async () => {
    await openFailedThread(null);
    expect(screen.getByRole("alert").textContent).toContain("Moe couldn't finish that reply.");
    expect(screen.queryByTestId("moe-paused-resume")).toBeNull();
  });

  it("Retry re-runs the question without a second copy, however often it is pressed", async () => {
    await openFailedThread("model_unavailable");
    const copies = () => screen.getAllByText("Research the widget market").length;
    expect(copies()).toBe(1);

    fireEvent.click(screen.getByTestId("moe-retry-button"));
    expect(runMoeMock).toHaveBeenCalledTimes(1);
    expect(runMoeMock.mock.calls[0]![0]).toMatchObject({
      prompt: "Research the widget market",
      sessionId: "run-failed-1",
      retry: true,
    });
    expect(copies()).toBe(1);

    // It fails again; Retry again.
    act(() => {
      runMoeMock.mock.calls[0]![0].onError?.("model_unavailable");
    });
    await waitFor(() => expect(screen.getByTestId("moe-retry-button")).toBeTruthy());
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    fireEvent.click(screen.getByTestId("moe-retry-button"));
    expect(runMoeMock).toHaveBeenCalledTimes(2);
    expect(copies()).toBe(1);
  });

  it("Retry pressed again while the retried turn is still running starts no second run", async () => {
    await openFailedThread("model_unavailable");
    const button = screen.getByTestId("moe-retry-button");
    fireEvent.click(button);
    // A double press: the same button, again, before the retried run has ended (runMoe never settles here).
    fireEvent.click(button);
    expect(runMoeMock).toHaveBeenCalledTimes(1);
    // While the run is live there is no Retry to press, and the question is still there once.
    expect(screen.queryByTestId("moe-retry-button")).toBeNull();
    expect(screen.getAllByText("Research the widget market")).toHaveLength(1);
  });

  it("a lapsed sign-in says so, not 'something went wrong', and offers Resend", async () => {
    await openFailedThread("model_unavailable");
    fireEvent.click(screen.getByTestId("moe-retry-button"));
    act(() => {
      runMoeMock.mock.calls[0]![0].onError?.("signed_out");
    });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("You're signed out.");
    expect(alert.textContent).toContain("Sign in again, then resend.");
    expect(alert.textContent).not.toMatch(/something went wrong|Couldn't complete/);
    expect(screen.getByTestId("moe-retry-button").textContent).toBe("Resend");
  });
});
