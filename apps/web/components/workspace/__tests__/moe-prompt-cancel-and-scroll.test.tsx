// @vitest-environment jsdom

/**
 * FIXES 2026-08-09 (3b) — a full-MoePrompt-mount regression with `runMoe` mocked.
 *
 * A deliberate Esc/Stop cancel used to ALSO set `pausedTurn`, rendering
 * "Paused — the run was interrupted... you navigated away, or the connection
 * dropped" alongside the honest `msg.cancelled` marker. Two contradictory
 * messages for one user-initiated stop.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

const apiFetchMock = vi.hoisted(() => vi.fn((_path: string) => Promise.resolve({})));
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiFetch: apiFetchMock };
});

import { MoePrompt } from "../moe-prompt";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useSessionsStore } from "@/lib/sessions-store";

const scrollIntoViewSpy = vi.fn();

beforeEach(() => {
  useWorkspaceStore.setState({ moePanelOpen: true });
  Element.prototype.scrollIntoView = scrollIntoViewSpy;
  scrollIntoViewSpy.mockClear();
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

/** The run reached the server: `run:started` arrived with its id. */
function runStarted(runId = "r1") {
  act(() => runMoeMock.mock.calls[runMoeMock.mock.calls.length - 1]![0].onRunStarted?.(runId));
}

describe("MoePrompt — cancel honesty (3b)", () => {
  it("a deliberate cancel shows the 'Stopped' marker and does NOT also show the 'Paused — connection dropped' card", () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);

    sendViaButton("Research the widget market");
    expect(runMoeMock).toHaveBeenCalledOnce();
    runStarted();

    fireEvent.click(screen.getByLabelText("Cancel Moe run"));

    // The honest, cancel-specific marker is present...
    // D9 — the marker names who stopped the run, and claims nothing about what
    // the server does next (Stop cancels it).
    expect(screen.getByTestId("moe-cancelled-marker").textContent).toBe("Stopped by you.");
    // ...and the "you navigated away, or the connection dropped" card — which
    // is accurate for the OTHER two causes of pausedTurn, not a deliberate
    // stop — must not also render.
    expect(screen.queryByTestId("moe-paused-resume")).toBeNull();
  });

  it("shows what landed before the Stop without a reload, once the turn has saved it (H7)", async () => {
    const text = "Stopped. Done before the stop: Placed on the canvas: 2 notes";
    apiFetchMock.mockImplementation((path: string) =>
      Promise.resolve(
        path === "/workspaces/ws-1/moe/runs/r9"
          ? {
              run: { id: "r9", status: "aborted" },
              plans: [],
              messages: [
                { role: "user", sequence_num: 1, segments: [], tool_calls: [] },
                {
                  role: "assistant",
                  sequence_num: 2,
                  segments: [],
                  tool_calls: [
                    {
                      name: "moe_receipt",
                      output: { ended: "stopped", lines: [{ kind: "stopped", text }] },
                    },
                  ],
                },
              ],
            }
          : {}
      )
    );
    // A fresh chat: the run an earlier test stopped is not opened again on mount.
    useSessionsStore.setState({ currentRunId: null });
    try {
      render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
      sendViaButton("Put two short notes on the canvas");
      runStarted("r9");
      fireEvent.click(screen.getByLabelText("Cancel Moe run"));
      expect(screen.getByTestId("moe-cancelled-marker").textContent).toBe("Stopped by you.");
      await waitFor(
        () => expect(screen.getByTestId("moe-receipt-stopped").textContent).toBe(text),
        {
          timeout: 8000,
        }
      );
      // The receipt says it; the bare marker goes, as after a reload.
      expect(screen.queryByTestId("moe-cancelled-marker")).toBeNull();
    } finally {
      apiFetchMock.mockImplementation(() => Promise.resolve({}));
    }
  }, 15_000);

  it("Escape while streaming cancels the same way (no paused-resume card either)", () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);

    sendViaButton("Research the widget market");
    expect(runMoeMock).toHaveBeenCalledOnce();
    runStarted();

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });

    expect(screen.getByTestId("moe-cancelled-marker")).toBeTruthy();
    expect(screen.queryByTestId("moe-paused-resume")).toBeNull();
  });

  it("a stop before the run reached the server says nothing about stopping it: the empty answer goes (point 67)", () => {
    const fetchSpy = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchSpy);
    try {
      render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
      sendViaButton("Research the widget market");
      expect(screen.getByLabelText("Cancel Moe run")).toBeTruthy();

      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });

      expect(screen.queryByTestId("moe-cancelled-marker")).toBeNull();
      expect(screen.queryByText("Stopped by you.")).toBeNull();
      expect(screen.queryByTestId("moe-byline")).toBeNull();
      // The question stays; nothing was posted to cancel.
      expect(screen.getByText("Research the widget market")).toBeTruthy();
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(screen.queryByLabelText("Cancel Moe run")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
