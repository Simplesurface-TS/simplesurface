// @vitest-environment jsdom

/**
 * "Watch a turn flow on the bench": for platform admins only, the chat posts every stream frame and the file events
 * it sees to BroadcastChannel("moe-bench") and closes the channel when it unmounts. Its header's "Watch on bench"
 * link opens the chat on the new Bench's Check a run (`?run=<chatId>`). Anyone else gets no channel and no link. The
 * admin check is the app's own `GET /admin/me`.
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
const admin = vi.hoisted(() => ({ isAdmin: false }));
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    apiFetch: vi.fn(async (path: string) => {
      if (path === "/admin/me") {
        if (admin.isAdmin) return { isAdmin: true };
        throw Object.assign(new Error("admin_required"), { status: 403 });
      }
      return {};
    }),
  };
});

import { MoePrompt } from "../moe-prompt";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useSessionsStore } from "@/lib/sessions-store";
import { useFileJobsStore } from "@/lib/file-jobs-store";
import { resetPlatformAdminForTests } from "@/lib/use-is-platform-admin";
import { MOE_BENCH_CHANNEL } from "@/lib/moe-bench-relay";

class FakeChannel {
  static made: FakeChannel[] = [];
  posted: unknown[] = [];
  closed = false;
  constructor(public name: string) {
    FakeChannel.made.push(this);
  }
  postMessage(m: unknown) {
    this.posted.push(m);
  }
  close() {
    this.closed = true;
  }
}

beforeEach(() => {
  FakeChannel.made = [];
  vi.stubGlobal("BroadcastChannel", FakeChannel);
  resetPlatformAdminForTests();
  useWorkspaceStore.setState({ moePanelOpen: true, docPanelOpen: false, openTabs: [] });
  Element.prototype.scrollIntoView = vi.fn();
  runMoeMock.mockClear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useWorkspaceStore.setState({ moePanelOpen: false });
  useSessionsStore.setState({ currentRunId: null });
  useFileJobsStore.setState({ offers: {}, jobs: {} });
});

async function settle() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function ask(text: string) {
  fireEvent.change(screen.getByTestId("moe-prompt-input"), { target: { value: text } });
  fireEvent.click(screen.getByTestId("moe-prompt-submit"));
}

describe("the Moe bench relay", () => {
  it("posts every frame and the file events to the bench channel for an admin, and closes it on unmount", async () => {
    admin.isAdmin = true;
    const view = render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    await settle();
    await vi.waitFor(() => expect(FakeChannel.made).toHaveLength(1));
    const ch = FakeChannel.made[0]!;
    expect(ch.name).toBe(MOE_BENCH_CHANNEL);

    ask("How big is the market?");
    const opts = runMoeMock.mock.calls.at(-1)![0];
    useSessionsStore.setState({ currentRunId: "run-1" });
    opts.onFrame?.({ type: "run:started", runId: "run-1", roundId: "round-1" });
    expect(ch.posted).toContainEqual({
      frame: { type: "run:started", runId: "run-1", roundId: "round-1" },
      workspaceId: "ws-1",
    });
    // A frame without its own round id is tagged with the round the stream named.
    opts.onFrame?.({ type: "text", text: "The market" });
    expect(ch.posted).toContainEqual({
      frame: { type: "text", text: "The market", roundId: "round-1" },
      workspaceId: "ws-1",
    });
    // A run:started without a run id gets the open chat's.
    opts.onFrame?.({ type: "run:started", roundId: "round-2" });
    expect(ch.posted).toContainEqual({
      frame: { type: "run:started", runId: "run-1", roundId: "round-2" },
      workspaceId: "ws-1",
    });

    // An offer shown, then started (its job id), then the job's status.
    act(() => {
      useFileJobsStore.setState({
        offers: {
          "offer-1": {
            answers: {},
            offer: {
              offerId: "offer-1",
              threadId: "run-1",
              format: "pptx",
              status: "open",
              jobId: null,
            },
          },
        },
      } as never);
    });
    act(() => {
      useFileJobsStore.setState({
        offers: {
          "offer-1": {
            answers: {},
            offer: {
              offerId: "offer-1",
              threadId: "run-1",
              format: "pptx",
              status: "started",
              jobId: "job-1",
            },
          },
        },
        jobs: { "job-1": { job: { status: "running" } } },
      } as never);
    });
    const events = ch.posted.flatMap((m) =>
      (m as { event?: unknown }).event ? [(m as { event: unknown }).event] : []
    );
    expect(events).toContainEqual({
      kind: "offer_shown",
      offerId: "offer-1",
      format: "pptx",
      status: "open",
    });
    expect(events).toContainEqual({ kind: "file_started", offerId: "offer-1", jobId: "job-1" });
    expect(events).toContainEqual({ kind: "job_status", jobId: "job-1", status: "running" });
    // Each file event names the chat its offer belongs to, whatever chat is open.
    useSessionsStore.setState({ currentRunId: "run-other" });
    act(() => {
      useFileJobsStore.setState({
        offers: {
          "offer-2": {
            answers: {},
            offer: {
              offerId: "offer-2",
              threadId: "run-1",
              format: "docx",
              status: "open",
              jobId: null,
            },
          },
        },
      } as never);
    });
    expect(ch.posted).toContainEqual({
      chatId: "run-1",
      runId: "run-1",
      workspaceId: "ws-1",
      event: { kind: "offer_shown", offerId: "offer-2", format: "docx", status: "open" },
    });

    view.unmount();
    expect(ch.closed).toBe(true);
  });

  it("opens no channel for anyone else, and relays nothing", async () => {
    admin.isAdmin = false;
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    await settle();
    ask("How big is the market?");
    runMoeMock.mock.calls.at(-1)![0].onFrame?.({ type: "run:started", runId: "run-1" });
    await settle();
    expect(FakeChannel.made).toHaveLength(0);
  });
});

// "Watch on bench" moved to the Moe panel's chat tabs (moe-chat-tabs.test.tsx): the chat itself has no header row.
describe("Watch on bench", () => {
  it("the chat draws no header of its own: no bench link, no new chat", async () => {
    admin.isAdmin = true;
    useSessionsStore.setState({ currentRunId: "run-7", currentRunWorkspaceId: "ws-1" });
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    await settle();
    expect(screen.getByTestId("moe-prompt-input")).toBeTruthy();
    expect(screen.queryByTestId("moe-header-watch-bench")).toBeNull();
    expect(screen.queryByTestId("moe-header-new-conversation")).toBeNull();
  });

  it("is not shown where the bench itself mounts the chat", async () => {
    admin.isAdmin = true;
    useSessionsStore.setState({ currentRunId: "run-7" });
    useWorkspaceStore.setState({ moePanelOpen: false });
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" docked bench />);
    await settle();
    // Mounted though the app's panel is closed, with no app chrome.
    expect(screen.getByTestId("moe-prompt-input")).toBeTruthy();
    expect(screen.queryByTestId("moe-header-watch-bench")).toBeNull();
    expect(screen.queryByTestId("moe-header-new-conversation")).toBeNull();
  });
});

describe("docked in another page", () => {
  const offsetParent = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetParent");
  beforeEach(() => {
    // jsdom lays nothing out; the trap skips elements with no offsetParent, so give every element one.
    Object.defineProperty(HTMLElement.prototype, "offsetParent", {
      configurable: true,
      get: () => document.body,
    });
  });
  afterEach(() => {
    if (offsetParent) Object.defineProperty(HTMLElement.prototype, "offsetParent", offsetParent);
  });

  function tabFromOutside(): boolean {
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    outside.focus();
    // false = the keydown was taken (preventDefault) by a focus trap.
    const passed = fireEvent.keyDown(window, { key: "Tab" });
    outside.remove();
    return passed;
  }

  it("the app's panel traps Tab and closes on Escape", async () => {
    useWorkspaceStore.setState({ moePanelOpen: true });
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    await settle();
    expect(tabFromOutside()).toBe(false);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(useWorkspaceStore.getState().moePanelOpen).toBe(false);
  });

  it("docked, takes no window-wide keys: no Tab trap, no Escape-to-close", async () => {
    useWorkspaceStore.setState({ moePanelOpen: true });
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" docked />);
    await settle();
    expect(tabFromOutside()).toBe(true);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(useWorkspaceStore.getState().moePanelOpen).toBe(true);
  });

  it("docked, relays frames as { frame, workspaceId } for the docked workspace", async () => {
    admin.isAdmin = true;
    render(<MoePrompt workspaceName="bench ws" workspaceId="ws-bench" docked bench />);
    await settle();
    await vi.waitFor(() => expect(FakeChannel.made).toHaveLength(1));
    ask("How big is the market?");
    const opts = runMoeMock.mock.calls.at(-1)![0];
    expect(opts.bench).toBe(true);
    opts.onFrame?.({ type: "run:started", runId: "run-9", roundId: "round-9" });
    expect(FakeChannel.made[0]!.posted).toContainEqual({
      frame: { type: "run:started", runId: "run-9", roundId: "round-9" },
      workspaceId: "ws-bench",
    });
  });
});
