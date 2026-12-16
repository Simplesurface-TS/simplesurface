// @vitest-environment jsdom

/**
 * Lost-send fix (walk bug 3): the workspace page between a Home send and Moe's first turn.
 *
 * The walk saw a Home send create its workspace and land back on an empty Home with no run and the launch
 * intent still stored. The page used to answer any failed `GET /workspaces/:id` with a silent redirect. These
 * tests pin the race end to end at the page: a passing failure is retried and the question still reaches Moe;
 * a failure that sticks puts the question back in Home's box, consumes the intent and leaves a plain line.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type * as WorkspaceOpen from "@/lib/workspace-open";

const { apiFetchImpl, routerReplace, routerPush, router } = vi.hoisted(() => {
  const routerReplace = vi.fn();
  const routerPush = vi.fn();
  // Next's router is one stable object; a fresh one per render would re-run the page's fetch effect.
  return {
    apiFetchImpl: vi.fn(),
    routerReplace,
    routerPush,
    router: { push: routerPush, replace: routerReplace, back: () => {} },
  };
});

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "ws-new" }),
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/workspace/ws-new",
}));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: true }) }));
vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, init?: RequestInit) => apiFetchImpl(path, init),
  ApiUnreachableError: class extends Error {},
}));
vi.mock("@xyflow/react", () => ({
  ReactFlowProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/workspace/canvas-area", () => ({ CanvasArea: () => null }));
vi.mock("@/components/workspace/doc-panel-lazy", () => ({ DocPanel: () => null }));
vi.mock("@/components/workspace/moe-panel", () => ({ MoePanel: () => null }));
vi.mock("@/components/workspace/full-page-viewer", () => ({ FullPageViewer: () => null }));
vi.mock("@/components/workspace/status-bar", () => ({ StatusBar: () => null }));
vi.mock("@/components/shell/shortcuts-help-modal", () => ({ ShortcutsHelpModal: () => null }));
vi.mock("@/components/citation/SourcePane", () => ({ SourcePane: () => null }));
vi.mock("@/components/data/simple-data-pane", () => ({ SimpleDataPane: () => null }));
vi.mock("@/lib/workspace-open", async () => {
  const actual = await vi.importActual<typeof WorkspaceOpen>("@/lib/workspace-open");
  // No real waits between tries in a test.
  return { ...actual, OPEN_RETRY_DELAYS_MS: [0, 0, 0] };
});

import WorkspacePage from "../page";
import { suspectRemoved, useMembershipStore } from "@/lib/collab/membership";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { consumeHomeNotice, readHomeDraft, writeHomeDraft } from "@/lib/home/home-draft";
import { WORKSPACE_OPEN_COPY } from "@/lib/workspace-open";
import {
  peekWorkspaceLaunchIntent,
  writeWorkspaceLaunchIntent,
} from "@/lib/workspace-launch-intent";

const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });
const QUESTION = "What is 2 + 2? Answer in one word.";

function routeApi(workspace: () => Promise<unknown>) {
  apiFetchImpl.mockImplementation(async (path: string) => {
    if (path === "/workspaces/ws-new") return workspace();
    if (path === "/workspaces/ws-new/canvas")
      return { workspaceId: "ws-new", blocks: [], connections: [], version: 0, updatedAt: null };
    if (path === "/workspaces/ws-new/documents") return [];
    return [];
  });
}

beforeEach(() => {
  apiFetchImpl.mockReset();
  routerReplace.mockReset();
  routerPush.mockReset();
  sessionStorage.clear();
  localStorage.clear();
  useWorkspaceStore.setState({ pendingMoeAutoRun: null, activeWorkspace: null });
  // As Home leaves it after a send: the question in the box's storage and in the launch intent.
  writeHomeDraft(QUESTION);
  writeWorkspaceLaunchIntent("ws-new", { kind: "moe-auto-run", prompt: QUESTION });
});
afterEach(() => {
  cleanup();
});

describe("workspace page: opening after a Home send", () => {
  it("a passing failure is retried and the question still reaches Moe; Home's box lets it go", async () => {
    let calls = 0;
    routeApi(async () => {
      calls++;
      if (calls === 1) throw httpError(401); // a cold load whose session wasn't ready yet
      return { id: "ws-new", name: "What is 2 + 2?" };
    });
    render(<WorkspacePage />);
    await waitFor(() =>
      expect(useWorkspaceStore.getState().pendingMoeAutoRun?.prompt).toBe(QUESTION)
    );
    expect(routerReplace).not.toHaveBeenCalledWith("/dashboard");
    expect(peekWorkspaceLaunchIntent("ws-new")).toBeNull();
    expect(readHomeDraft()).toBe("");
  });

  it("a failure that sticks puts the question back in Home's box with a plain line, and the intent can't fire later", async () => {
    routeApi(async () => {
      throw httpError(503);
    });
    render(<WorkspacePage />);
    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith("/dashboard"));
    expect(peekWorkspaceLaunchIntent("ws-new")).toBeNull();
    expect(readHomeDraft()).toBe(QUESTION);
    expect(consumeHomeNotice()).toBe(WORKSPACE_OPEN_COPY.questionBack);
    expect(useWorkspaceStore.getState().pendingMoeAutoRun).toBeNull();
  });

  it("an ordinary visit that won't load stays on the page with Retry, instead of a silent bounce", async () => {
    sessionStorage.clear();
    let calls = 0;
    let answerRetry: (v: unknown) => void = () => {};
    routeApi(async () => {
      calls++;
      if (calls <= 4) throw httpError(500);
      return new Promise((resolve) => (answerRetry = resolve));
    });
    render(<WorkspacePage />);
    const alert = await screen.findByTestId("workspace-open-failed");
    expect(alert.textContent).toContain(WORKSPACE_OPEN_COPY.failed);
    expect(routerReplace).not.toHaveBeenCalledWith("/dashboard");
    expect(calls).toBe(4); // the first open: one try and three waits
    const retry = screen.getByRole("button", { name: WORKSPACE_OPEN_COPY.retry });
    fireEvent.click(retry);
    // Review N-9 — one request, a spinner on the button, the error still up meanwhile.
    await waitFor(() => expect(calls).toBe(5));
    expect(retry.getAttribute("aria-busy")).toBe("true");
    expect(screen.getByTestId("workspace-open-failed")).toBeDefined();
    answerRetry({ id: "ws-new", name: "Coffee" });
    await waitFor(() => expect(screen.queryByTestId("workspace-open-failed")).toBeNull());
  });

  it("a manual Try again that fails again reports at once, without the automatic waits (review N-9)", async () => {
    sessionStorage.clear();
    let calls = 0;
    routeApi(async () => {
      calls++;
      throw httpError(500);
    });
    render(<WorkspacePage />);
    await screen.findByTestId("workspace-open-failed");
    fireEvent.click(screen.getByRole("button", { name: WORKSPACE_OPEN_COPY.retry }));
    await waitFor(() => expect(calls).toBe(5));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: WORKSPACE_OPEN_COPY.retry }).getAttribute("aria-busy")
      ).toBeNull()
    );
    expect(calls).toBe(5);
  });
});

describe("workspace page: removed while it is open (collaboration S3)", () => {
  it("the live canvas is refused for good and the workspace answers 403: Home, with the line", async () => {
    sessionStorage.clear();
    let opens = 0;
    routeApi(async () => {
      opens++;
      if (opens === 1) return { id: "ws-new", name: "Shared work" };
      throw httpError(403);
    });
    render(<WorkspacePage />);
    await waitFor(() => expect(useWorkspaceStore.getState().activeWorkspace?.id).toBe("ws-new"));
    expect(routerReplace).not.toHaveBeenCalledWith("/dashboard");
    // What lib/collab/live.ts does on a `forbidden`: ask the workspace itself.
    await suspectRemoved("ws-new");
    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith("/dashboard"));
    expect(consumeHomeNotice()).toBe(WORKSPACE_OPEN_COPY.notAvailable);
    expect(useMembershipStore.getState().removed).toBeNull();
  });
});
