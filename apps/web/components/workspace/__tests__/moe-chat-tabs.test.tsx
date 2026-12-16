// @vitest-environment jsdom

/**
 * Moe's one header row of chat tabs (moe-chat-tabs.tsx): a tab per open chat, "+" for a new chat, the History button,
 * the admin's "Watch on bench" and the panel's close. Real stores, seeded with setState.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const admin = vi.hoisted(() => ({ isAdmin: false }));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ userId: "u-1" }) }));
vi.mock("@/lib/use-is-platform-admin", () => ({ useIsPlatformAdmin: () => admin.isAdmin }));
vi.mock("@/components/collab/team", () => ({ useCollabViewOnly: () => false }));

import { MoeChatTabs } from "../moe-chat-tabs";
import { MAX_TABS, useMoeChatTabs } from "@/lib/moe-chat-tabs";
import { useSessionsStore } from "@/lib/sessions-store";
import { useWorkspaceStore } from "@/lib/workspace-store";
import type { SessionSummary } from "@/lib/sessions-api";

const KEY = "blitz:moe-chat-tabs-v1:u-1:ws-1";

const run = (id: string, title: string) => ({ id, title, message_count: 2 }) as SessionSummary;

function seedRuns(runs: SessionSummary[]) {
  useSessionsStore.setState({
    sessionsByWorkspace: {
      "ws-1": {
        runs,
        sideThreadsByParent: {},
        exhausted: true,
        loading: false,
        loadedAt: 1,
        error: null,
      },
    },
  });
}

const show = (id: string | null) =>
  act(() => {
    useSessionsStore.setState({ currentRunId: id, currentRunWorkspaceId: "ws-1" });
  });

const tabIds = () =>
  [...screen.getByTestId("moe-chat-tabs-list").querySelectorAll("[role='tab']")].map((t) =>
    t.getAttribute("data-testid")
  );

beforeEach(() => {
  localStorage.clear();
  admin.isAdmin = false;
  useMoeChatTabs.setState({ scope: null, tabs: [], streaming: false });
  useSessionsStore.setState({ currentRunId: null, currentRunWorkspaceId: null, threadOpenSeq: 0 });
  useWorkspaceStore.setState({ moePanelTab: "chat" });
  seedRuns([run("a", "Cloud database market"), run("b", "Nike SWOT in India")]);
});

afterEach(() => cleanup());

describe("MoeChatTabs", () => {
  it("with no chat open: one New chat tab, active, with no close", () => {
    render(<MoeChatTabs workspaceId="ws-1" closeLabel="Close Moe" />);
    expect(tabIds()).toEqual(["moe-chat-tab-new"]);
    const tab = screen.getByTestId("moe-chat-tab-new");
    expect(tab.textContent).toBe("New chat");
    expect(tab.getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByTestId("moe-chat-tab-close-new")).toBeNull();
  });

  it("each open chat gets a tab named by its title, the whole title on hover; the one on screen is active", () => {
    render(<MoeChatTabs workspaceId="ws-1" closeLabel="Close Moe" />);
    show("a");
    show("b");
    expect(tabIds()).toEqual(["moe-chat-tab-a", "moe-chat-tab-b"]);
    expect(screen.getByTestId("moe-chat-tab-a").getAttribute("title")).toBe(
      "Cloud database market"
    );
    expect(screen.getByTestId("moe-chat-tab-b").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("moe-chat-tab-a").getAttribute("aria-selected")).toBe("false");
  });

  it("clicking a tab opens its chat", () => {
    render(<MoeChatTabs workspaceId="ws-1" closeLabel="Close Moe" />);
    show("a");
    show("b");
    fireEvent.click(screen.getByTestId("moe-chat-tab-a"));
    expect(useSessionsStore.getState().currentRunId).toBe("a");
    expect(useSessionsStore.getState().threadOpenSeq).toBe(1);
    expect(screen.getByTestId("moe-chat-tab-a").getAttribute("aria-selected")).toBe("true");
  });

  it("+ starts a new chat in a new tab; its first send turns it into that chat's tab", () => {
    render(<MoeChatTabs workspaceId="ws-1" closeLabel="Close Moe" />);
    show("a");
    fireEvent.click(screen.getByTestId("moe-chat-tabs-new"));
    expect(useSessionsStore.getState().currentRunId).toBeNull();
    expect(tabIds()).toEqual(["moe-chat-tab-a", "moe-chat-tab-new"]);
    expect(screen.getByTestId("moe-chat-tab-new").getAttribute("aria-selected")).toBe("true");
    // The run starts: the new tab becomes the chat's.
    show("c");
    expect(tabIds()).toEqual(["moe-chat-tab-a", "moe-chat-tab-c"]);
  });

  it("+ waits while Moe is answering, and the answering chat's tab cannot close", () => {
    render(<MoeChatTabs workspaceId="ws-1" closeLabel="Close Moe" />);
    show("a");
    show("b");
    act(() => useMoeChatTabs.getState().setStreaming(true));
    expect((screen.getByTestId("moe-chat-tabs-new") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByTestId("moe-chat-tab-close-b")).toBeNull();
    expect(screen.getByTestId("moe-chat-tab-close-a")).toBeTruthy();
  });

  it("closing the active tab shows the most recently used other one, and deletes nothing", () => {
    const del = vi.spyOn(useSessionsStore.getState(), "deleteSession");
    render(<MoeChatTabs workspaceId="ws-1" closeLabel="Close Moe" />);
    show("a");
    show("b");
    fireEvent.click(screen.getByTestId("moe-chat-tab-close-b"));
    expect(tabIds()).toEqual(["moe-chat-tab-a"]);
    expect(useSessionsStore.getState().currentRunId).toBe("a");
    expect(del).not.toHaveBeenCalled();
  });

  it("closing the last tab leaves a new chat", () => {
    render(<MoeChatTabs workspaceId="ws-1" closeLabel="Close Moe" />);
    show("a");
    fireEvent.click(screen.getByTestId("moe-chat-tab-close-a"));
    expect(useSessionsStore.getState().currentRunId).toBeNull();
    expect(tabIds()).toEqual(["moe-chat-tab-new"]);
  });

  it("closing a tab that is not on screen keeps the chat on screen", () => {
    render(<MoeChatTabs workspaceId="ws-1" closeLabel="Close Moe" />);
    show("a");
    show("b");
    fireEvent.click(screen.getByTestId("moe-chat-tab-close-a"));
    expect(tabIds()).toEqual(["moe-chat-tab-b"]);
    expect(useSessionsStore.getState().currentRunId).toBe("b");
  });

  it("a chat picked again (from History) switches to its tab instead of opening a second", () => {
    render(<MoeChatTabs workspaceId="ws-1" closeLabel="Close Moe" />);
    show("a");
    show("b");
    act(() => useSessionsStore.getState().openThread("a", "ws-1"));
    expect(tabIds()).toEqual(["moe-chat-tab-a", "moe-chat-tab-b"]);
    expect(screen.getByTestId("moe-chat-tab-a").getAttribute("aria-selected")).toBe("true");
  });

  it(`keeps at most ${MAX_TABS} tabs, dropping the least recently used`, () => {
    render(<MoeChatTabs workspaceId="ws-1" closeLabel="Close Moe" />);
    const now = vi.spyOn(Date, "now");
    for (let i = 1; i <= MAX_TABS; i++) {
      now.mockReturnValue(i);
      show(`r${i}`);
    }
    // r1 used again, so r2 is now the least recent.
    now.mockReturnValue(100);
    show("r1");
    now.mockReturnValue(101);
    show("r9");
    now.mockRestore();
    const ids = tabIds();
    expect(ids).toHaveLength(MAX_TABS);
    expect(ids).toContain("moe-chat-tab-r1");
    expect(ids).toContain("moe-chat-tab-r9");
    expect(ids).not.toContain("moe-chat-tab-r2");
  });

  it("the History button opens History and back; no tab reads as active meanwhile", () => {
    render(<MoeChatTabs workspaceId="ws-1" closeLabel="Close Moe" />);
    show("a");
    const history = screen.getByTestId("moe-chat-tabs-history");
    fireEvent.click(history);
    expect(useWorkspaceStore.getState().moePanelTab).toBe("history");
    expect(history.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("moe-chat-tab-a").getAttribute("aria-selected")).toBe("false");
    fireEvent.click(history);
    expect(useWorkspaceStore.getState().moePanelTab).toBe("chat");
  });

  it("picking a tab while History shows returns to the chat", () => {
    useWorkspaceStore.setState({ moePanelTab: "history" });
    render(<MoeChatTabs workspaceId="ws-1" closeLabel="Close Moe" />);
    show("a");
    fireEvent.click(screen.getByTestId("moe-chat-tab-a"));
    expect(useWorkspaceStore.getState().moePanelTab).toBe("chat");
  });

  it("the panel's close stays at the far right and closes the panel", () => {
    const onClose = vi.fn();
    render(<MoeChatTabs workspaceId="ws-1" closeLabel="Close Moe" onClose={onClose} />);
    fireEvent.click(screen.getByLabelText("Close Moe"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  describe("kept per person per workspace", () => {
    it("writes the open tabs and reads them back on the next visit", () => {
      const first = render(<MoeChatTabs workspaceId="ws-1" closeLabel="Close Moe" />);
      show("a");
      show("b");
      expect(JSON.parse(localStorage.getItem(KEY)!).map((t: { id: string }) => t.id)).toEqual([
        "a",
        "b",
      ]);
      first.unmount();
      useMoeChatTabs.setState({ scope: null, tabs: [] });
      useSessionsStore.setState({ currentRunId: null, currentRunWorkspaceId: null });
      render(<MoeChatTabs workspaceId="ws-1" closeLabel="Close Moe" />);
      expect(tabIds()).toEqual(["moe-chat-tab-a", "moe-chat-tab-b", "moe-chat-tab-new"]);
    });

    it("names a stored tab by its stored title before History has loaded", () => {
      localStorage.setItem(KEY, JSON.stringify([{ id: "z", title: "Coffee retail", usedAt: 1 }]));
      seedRuns([]);
      render(<MoeChatTabs workspaceId="ws-1" closeLabel="Close Moe" />);
      expect(screen.getByTestId("moe-chat-tab-z").textContent).toBe("Coffee retail");
    });

    it("another workspace has its own tabs", () => {
      localStorage.setItem(KEY, JSON.stringify([{ id: "a", title: "A", usedAt: 1 }]));
      render(<MoeChatTabs workspaceId="ws-2" closeLabel="Close Moe" />);
      expect(tabIds()).toEqual(["moe-chat-tab-new"]);
    });

    it("unreadable storage falls back to just the chat on screen", () => {
      localStorage.setItem(KEY, "not json");
      useSessionsStore.setState({ currentRunId: "b", currentRunWorkspaceId: "ws-1" });
      render(<MoeChatTabs workspaceId="ws-1" closeLabel="Close Moe" />);
      expect(tabIds()).toEqual(["moe-chat-tab-b"]);
    });

    it("blocked storage still works for this visit", () => {
      const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
        throw new Error("blocked");
      });
      const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new Error("blocked");
      });
      try {
        render(<MoeChatTabs workspaceId="ws-1" closeLabel="Close Moe" />);
        show("a");
        expect(tabIds()).toEqual(["moe-chat-tab-a"]);
      } finally {
        get.mockRestore();
        set.mockRestore();
      }
    });
  });

  describe("Watch on bench", () => {
    it("an admin gets it in the More menu, opening this chat's run on the new Bench", async () => {
      admin.isAdmin = true;
      render(<MoeChatTabs workspaceId="ws-1" closeLabel="Close Moe" />);
      show("run-7");
      const more = screen.getByTestId("moe-chat-tabs-more");
      fireEvent.keyDown(more, { key: "Enter" });
      const link = await screen.findByTestId("moe-header-watch-bench");
      expect(link.getAttribute("href")).toBe("/admin/moe/bench-next?run=run-7");
      expect(link.getAttribute("target")).toBe("_blank");
    });

    it("is not shown to anyone else, nor before a chat exists", () => {
      render(<MoeChatTabs workspaceId="ws-1" closeLabel="Close Moe" />);
      show("run-7");
      expect(screen.queryByTestId("moe-chat-tabs-more")).toBeNull();
      cleanup();
      admin.isAdmin = true;
      useSessionsStore.setState({ currentRunId: null, currentRunWorkspaceId: null });
      render(<MoeChatTabs workspaceId="ws-1" closeLabel="Close Moe" />);
      expect(screen.queryByTestId("moe-chat-tabs-more")).toBeNull();
    });
  });
});
