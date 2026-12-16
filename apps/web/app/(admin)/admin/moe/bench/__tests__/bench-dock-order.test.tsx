// @vitest-environment jsdom

/**
 * The docked id is in place before the docked chat's own effects run (review of PR #915: bench-wire.test.tsx failed
 * now and then). The dock set it in a passive effect, and a parent's passive effects run after its children's, so for
 * one render a newly mounted chat saw no docked workspace: a resume, a post-turn request or a turn it sent from its
 * mount effects went out without `bench: true` or under the old workspace's Draft | Live mode. This checks the order
 * itself, so it fails every time on the old code, not one run in twenty.
 */

import { useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const { apiFetchImpl, seenOnMount } = vi.hoisted(() => ({
  apiFetchImpl: vi.fn(),
  /** What the chat saw from its own mount effect: is its workspace the docked one? */
  seenOnMount: [] as Array<{
    workspaceId: string;
    docked: boolean;
    marker: Record<string, unknown>;
  }>,
}));

vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, init?: unknown) => apiFetchImpl(path, init),
  apiDownloadDocument: vi.fn(),
  apiGetSimpleDoc: vi.fn(),
  getActiveClerkToken: async () => "test-token",
  ApiUnreachableError: class extends Error {},
}));

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true }),
}));

// The docked chat stands in for the app's: on mount it reads the dock, as the real chat's first request would.
vi.mock("@/components/workspace/moe-prompt-lazy", async () => {
  const dock = await import("@/lib/moe-bench-dock");
  return {
    MoePrompt: ({ workspaceId }: { workspaceId: string }) => {
      useEffect(() => {
        seenOnMount.push({
          workspaceId,
          docked: dock.isBenchDockWorkspace(workspaceId),
          marker: dock.benchMarker(),
        });
      }, [workspaceId]);
      return <div data-testid="real-chat" />;
    },
  };
});

vi.mock("@xyflow/react", async (importActual) =>
  (await import("../../bench-next/__tests__/xyflow-mock")).xyflowStandIn(await importActual())
);

import MoeBenchPage from "../page";

afterEach(() => {
  cleanup();
  seenOnMount.length = 0;
});

describe("the bench dock", () => {
  it("has docked the chat's workspace by the time the chat's own mount effect runs", async () => {
    apiFetchImpl.mockImplementation((path: string, init?: { method?: string }) => {
      if (path === "/workspaces" && init?.method === "POST") return Promise.resolve({ id: "ws-1" });
      if (path.startsWith("/admin/moe/bench/runs?")) {
        return Promise.resolve({ traceOn: true, runs: [] });
      }
      return Promise.reject(new Error(`unexpected ${path}`));
    });
    render(<MoeBenchPage />);
    fireEvent.click(await screen.findByTestId("bench-dock-start"));
    await screen.findByTestId("real-chat");
    // The chat's mount effect is passive: it can run a moment after the chat's markup appears, so wait for it (a run
    // under load read the list before the effect had run: expected [] to equal the one entry).
    await waitFor(() =>
      expect(seenOnMount).toEqual([{ workspaceId: "ws-1", docked: true, marker: { bench: true } }])
    );
  });
});
