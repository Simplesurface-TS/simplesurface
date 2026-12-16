// @vitest-environment jsdom

/**
 * What a bench turn puts on the wire. The real `runMoe` runs (only `fetch` and the API helper are stubbed), so this is
 * the request body the server reads: the live service writes the turn record only for a request that says it is a
 * bench turn (`bench: true`) in a workspace whose name carries the bench prefix.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const { apiFetchImpl } = vi.hoisted(() => ({ apiFetchImpl: vi.fn() }));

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

// The docked chat is the app's; this test drives runMoe itself, as the chat would.
vi.mock("@/components/workspace/moe-prompt-lazy", () => ({
  MoePrompt: () => <div data-testid="real-chat" />,
}));

// The Map tab is the default and its canvas is slow to draw in jsdom; this test is not about it.
vi.mock("@xyflow/react", async (importActual) =>
  (await import("../../bench-next/__tests__/xyflow-mock")).xyflowStandIn(await importActual())
);

import { setBenchDockWorkspace, setContentMode } from "@/lib/moe-bench-dock";
import { runMoe } from "@/lib/moe-run";
import MoeBenchPage from "../page";

const realFetch = globalThis.fetch;

beforeEach(() => {
  apiFetchImpl.mockReset();
});
afterEach(() => {
  globalThis.fetch = realFetch;
  cleanup();
});

describe("a bench turn on the wire", () => {
  it("the dock's chat runs in a workspace named with the bench prefix, and its run request carries bench: true", async () => {
    apiFetchImpl.mockImplementation((path: string, init?: { method?: string; body?: string }) => {
      if (path === "/workspaces" && init?.method === "POST") return Promise.resolve({ id: "ws-1" });
      if (path.startsWith("/admin/moe/bench/runs?")) {
        return Promise.resolve({ traceOn: true, runs: [] });
      }
      return Promise.reject(new Error(`unexpected ${path}`));
    });
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: "stopped_for_test" }), {
          status: 500,
          headers: { "Content-Type": "application/json" },
        })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    render(<MoeBenchPage />);
    fireEvent.click(await screen.findByTestId("bench-dock-start"));
    await screen.findByTestId("real-chat");
    const created = apiFetchImpl.mock.calls.find(([p]) => p === "/workspaces");
    expect((JSON.parse((created![1] as { body: string }).body) as { name: string }).name).toMatch(
      /^bench /
    );

    // A turn the docked chat sends in it.
    await new Promise<void>((resolve) => {
      runMoe({
        workspaceId: "ws-1",
        prompt: "hello",
        token: "t",
        onError: () => resolve(),
        onRunEnded: () => resolve(),
      } as Parameters<typeof runMoe>[0]);
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { body: string }];
    expect(url).toMatch(/\/workspaces\/ws-1\/moe\/run$/);
    expect(JSON.parse(init.body)).toMatchObject({ prompt: "hello", bench: true });
  });

  it("a run the docked chat starts in the docked workspace says bench: true, and no other workspace's does", async () => {
    const bodies: Record<string, unknown>[] = [];
    globalThis.fetch = vi.fn(async (_url: unknown, init?: { body?: string }) => {
      bodies.push(JSON.parse(init?.body ?? "{}") as Record<string, unknown>);
      return new Response(JSON.stringify({ error: "stopped_for_test" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;
    setBenchDockWorkspace("ws-dock");
    try {
      const done = (workspaceId: string) =>
        new Promise<void>((resolve) => {
          runMoe({
            workspaceId,
            prompt: "hi",
            token: "t",
            onError: () => resolve(),
            onRunEnded: () => resolve(),
          } as Parameters<typeof runMoe>[0]);
        });
      await done("ws-dock");
      await done("ws-app");
    } finally {
      setBenchDockWorkspace(null);
    }
    expect(bodies[0]).toMatchObject({ prompt: "hi", bench: true });
    expect(bodies[1]).not.toHaveProperty("bench");
  });

  it("a draft workspace's turn says content: draft; a live workspace's beside it never does", async () => {
    const bodies: Record<string, unknown>[] = [];
    globalThis.fetch = vi.fn(async (_url: unknown, init?: { body?: string }) => {
      bodies.push(JSON.parse(init?.body ?? "{}") as Record<string, unknown>);
      return new Response(JSON.stringify({ error: "stopped_for_test" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;
    setContentMode("ws-draft", "draft");
    setContentMode("ws-live", "live");
    setContentMode("ws-app", "draft");
    try {
      const done = (workspaceId: string, bench: boolean) =>
        new Promise<void>((resolve) => {
          runMoe({
            workspaceId,
            prompt: "hi",
            token: "t",
            ...(bench ? { bench: true } : {}),
            onError: () => resolve(),
            onRunEnded: () => resolve(),
          } as Parameters<typeof runMoe>[0]);
        });
      await done("ws-draft", true);
      await done("ws-live", true);
      // Not a bench run: never drafts, whatever the map says.
      await done("ws-app", false);
    } finally {
      setContentMode("ws-draft", null);
      setContentMode("ws-live", null);
      setContentMode("ws-app", null);
    }
    expect(bodies[0]).toMatchObject({ bench: true, content: "draft", workspaceId: "ws-draft" });
    expect(bodies[1]).toMatchObject({ bench: true });
    expect(bodies[1]).not.toHaveProperty("content");
    expect(bodies[1]).not.toHaveProperty("workspaceId");
    expect(bodies[2]).not.toHaveProperty("bench");
    expect(bodies[2]).not.toHaveProperty("content");
  });
});
