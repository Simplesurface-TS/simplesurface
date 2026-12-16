// @vitest-environment jsdom

/**
 * MoePanel render contract.
 *
 * Sprint 36 — strip narrowed from 6 tabs to 3 (Chat | Studio | History).
 * Settings / Skills / Spend folded into the Studio tab as inner sections;
 * those branches no longer mount here. The MoePanelStudioTab handles its
 * own section nav internally.
 *
 * What this file locks down:
 *   - When `moePanelOpen=false`, the panel renders nothing (zero
 *     footprint — no flex slot occupied, no chrome shadow).
 *   - When `moePanelOpen=true`, MoePromptLazy mounts and the panel
 *     reads its width from `moePanelWidth` (falls back to 380 when
 *     null).
 *   - The ResizeHandle is mounted (locatable via aria-label so a
 *     future markup change won't silently break it).
 *   - One header row of chat tabs (moe-chat-tabs.tsx, its own tests in
 *     moe-chat-tabs.test.tsx): the chat shows by default, the History
 *     button switches to the list and back, and the chat stays mounted.
 *
 * Mocking strategy mirrors doc-tabs.test.tsx: real Zustand stores,
 * seeded via setState so the action contract stays exercised. The
 * MoePromptLazy + SessionsPanel + Studio sub-panel imports are
 * mocked to marker components so we don't pull the entire SSE /
 * sessions / experts stack into every render.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { vi } from "vitest";

// Mock the lazy MoePrompt wrapper so we don't pull react-markdown,
// the SSE client, the sessions store, and ~20 other modules into
// every render. The marker text + data-testid let assertions pin
// down whether the lazy mount fired.
const promptThrows = vi.hoisted(() => ({ current: false }));
vi.mock("../moe-prompt-lazy", () => ({
  MoePrompt: (props: { workspaceId: string; workspaceName: string }) => {
    if (promptThrows.current) throw new Error("boom in the chat");
    return (
      <div data-testid="moe-prompt-stub">
        MoePrompt[{props.workspaceId}|{props.workspaceName}]
      </div>
    );
  },
}));

// Sprint 35 Phase B — the History tab branch mounts sub-panels that
// have their own heavy data dependencies. Stub them so we can assert
// "this tab's content rendered" without hauling sessions / runs stores
// into the test.
vi.mock("../sessions-panel", () => ({
  SessionsPanel: (props: {
    workspaceId: string;
    onSelectSession?: (runId: string) => void;
    onNewConversation?: () => void;
  }) => (
    <div data-testid="sessions-panel-stub" data-has-new={String(!!props.onNewConversation)}>
      SessionsPanel[{props.workspaceId}]
      <button
        data-testid="sessions-panel-stub-pick"
        onClick={() => props.onSelectSession?.("run-a")}
      >
        pick run-a
      </button>
    </div>
  ),
}));
// PR-DEL — the History tab's "Skill runs" sub-view (SkillsLLMOpsPanel) was
// removed with the skills system; History is now just the chats list
// (SessionsPanel), so there's no skill-runs stub to mock here.

vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ userId: "u-1" }) }));
vi.mock("@/lib/use-is-platform-admin", () => ({ useIsPlatformAdmin: () => false }));

import { MoePanel } from "../moe-panel";
import { migrateLegacyMoePanelTab, useWorkspaceStore } from "@/lib/workspace-store";
import { useSessionsStore } from "@/lib/sessions-store";
import { useMoeChatTabs } from "@/lib/moe-chat-tabs";

beforeEach(() => {
  // Wipe relevant store fields so each test starts from a known
  // baseline. Other slices (canvas-store, etc.) are untouched.
  useWorkspaceStore.setState({
    moePanelOpen: false,
    moePanelWidth: null,
    moePanelTab: "chat",
    fullScreenEditor: false,
  });
  useSessionsStore.setState({ currentRunId: null, currentRunWorkspaceId: null });
  useMoeChatTabs.setState({ scope: null, tabs: [], streaming: false });
  localStorage.clear();
});

afterEach(() => {
  cleanup();
});

describe("MoePanel", () => {
  it("renders nothing when moePanelOpen is false", () => {
    const { container } = render(<MoePanel workspaceId="ws-1" workspaceName="Test WS" />);
    // The panel root has data-testid="moe-panel"; absence proves the
    // closed-panel zero-footprint contract from the spec.
    expect(container.querySelector("[data-testid='moe-panel']")).toBeNull();
    // Belt-and-braces: the lazy mount marker should also be absent.
    expect(screen.queryByTestId("moe-prompt-stub")).toBeNull();
  });

  // S4 (D16) — full-screen on the active tab is document-only: Moe
  // steps out of the row, and it does so WITHOUT the store forgetting
  // that Moe was open, which is what lets leaving full-screen put the
  // same row back.
  it("renders nothing while fullScreenEditor is on, leaving moePanelOpen alone", () => {
    useWorkspaceStore.setState({ moePanelOpen: true, fullScreenEditor: true });
    const { container } = render(<MoePanel workspaceId="ws-1" workspaceName="Test WS" />);
    expect(container.querySelector("[data-testid='moe-panel']")).toBeNull();
    expect(useWorkspaceStore.getState().moePanelOpen).toBe(true);
  });

  it("renders MoePromptLazy when moePanelOpen is true", () => {
    useWorkspaceStore.setState({ moePanelOpen: true });
    render(<MoePanel workspaceId="ws-1" workspaceName="Test WS" />);
    expect(screen.getByTestId("moe-panel")).toBeTruthy();
    const stub = screen.getByTestId("moe-prompt-stub");
    expect(stub).toBeTruthy();
    // Confirm the workspace identity props threaded through to the
    // lazy mount intact — a typo in MoePanel's prop forwarding would
    // surface here.
    expect(stub.textContent).toBe("MoePrompt[ws-1|Test WS]");
  });

  it("Home v3 walk B1: a fault in the chat stays in the panel; the page around it survives", () => {
    useWorkspaceStore.setState({ moePanelOpen: true });
    promptThrows.current = true;
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      render(<MoePanel workspaceId="ws-1" workspaceName="Test WS" />);
      expect(screen.getByText("Something broke in Moe's panel")).toBeTruthy();
    } finally {
      promptThrows.current = false;
      spy.mockRestore();
    }
  });

  it("falls back to a 380px width when moePanelWidth is null", () => {
    useWorkspaceStore.setState({ moePanelOpen: true, moePanelWidth: null });
    render(<MoePanel workspaceId="ws-1" workspaceName="Test WS" />);
    const panel = screen.getByTestId("moe-panel") as HTMLElement;
    // Inline style exposes the width directly; jsdom returns the raw
    // pixel value as set on style.width.
    expect(panel.style.width).toBe("380px");
  });

  it("reads width from moePanelWidth when set", () => {
    useWorkspaceStore.setState({ moePanelOpen: true, moePanelWidth: 460 });
    render(<MoePanel workspaceId="ws-1" workspaceName="Test WS" />);
    const panel = screen.getByTestId("moe-panel") as HTMLElement;
    expect(panel.style.width).toBe("460px");
  });

  it("renders the ResizeHandle (aria-label='Resize Moe panel')", () => {
    useWorkspaceStore.setState({ moePanelOpen: true });
    render(<MoePanel workspaceId="ws-1" workspaceName="Test WS" />);
    const handle = screen.getByLabelText("Resize Moe panel");
    expect(handle).toBeTruthy();
    // ResizeHandle renders as a separator role with vertical orientation.
    expect(handle.getAttribute("role")).toBe("separator");
    expect(handle.getAttribute("aria-orientation")).toBe("vertical");
  });
});

describe("MoePanel — co-presence width clamp cue (Sprint M3-D / G-6)", () => {
  const originalInnerWidth = window.innerWidth;

  afterEach(() => {
    Object.defineProperty(window, "innerWidth", {
      value: originalInnerWidth,
      configurable: true,
      writable: true,
    });
  });

  it("shows the clamp cue + explanatory aria-label when the 420px ceiling is actively biting", () => {
    Object.defineProperty(window, "innerWidth", {
      value: 1600,
      configurable: true,
      writable: true,
    });
    useWorkspaceStore.setState({
      moePanelOpen: true,
      moePanelWidth: 460,
      docPanelOpen: true,
      canvasVisible: true,
    });
    render(<MoePanel workspaceId="ws-1" workspaceName="Test WS" />);
    expect(screen.getByTestId("moe-panel-width-clamp-cue")).toBeTruthy();
    expect(
      screen.getByLabelText(
        "Resize Moe panel (capped at 420px while Documents and Canvas are both open)"
      )
    ).toBeTruthy();
    const panel = screen.getByTestId("moe-panel") as HTMLElement;
    expect(panel.style.width).toBe("420px");
  });

  it("does NOT show the clamp cue when the configured width is already under the cap", () => {
    Object.defineProperty(window, "innerWidth", {
      value: 1600,
      configurable: true,
      writable: true,
    });
    useWorkspaceStore.setState({
      moePanelOpen: true,
      moePanelWidth: 380,
      docPanelOpen: true,
      canvasVisible: true,
    });
    render(<MoePanel workspaceId="ws-1" workspaceName="Test WS" />);
    expect(screen.queryByTestId("moe-panel-width-clamp-cue")).toBeNull();
    expect(screen.getByLabelText("Resize Moe panel")).toBeTruthy();
  });

  it("does NOT show the clamp cue when only two of the three panes are open", () => {
    Object.defineProperty(window, "innerWidth", {
      value: 1600,
      configurable: true,
      writable: true,
    });
    useWorkspaceStore.setState({
      moePanelOpen: true,
      moePanelWidth: 460,
      docPanelOpen: true,
      canvasVisible: false,
    });
    render(<MoePanel workspaceId="ws-1" workspaceName="Test WS" />);
    expect(screen.queryByTestId("moe-panel-width-clamp-cue")).toBeNull();
  });
});

describe("MoePanel — one row of chat tabs", () => {
  it("has one header row (chat tabs, History, close) and no Chat | History strip", () => {
    useWorkspaceStore.setState({ moePanelOpen: true });
    render(<MoePanel workspaceId="ws-1" workspaceName="Test WS" />);
    expect(screen.getByTestId("moe-chat-tabs")).toBeTruthy();
    expect(screen.queryByTestId("moe-panel-tabs")).toBeNull();
    expect(screen.queryByTestId("moe-panel-tab-chat")).toBeNull();
    expect(screen.getByTestId("moe-chat-tabs-history")).toBeTruthy();
    expect(screen.getByTestId("moe-chat-tabs-new")).toBeTruthy();
  });

  it("opens on the chat, with no chat yet a New chat tab", () => {
    useWorkspaceStore.setState({ moePanelOpen: true });
    render(<MoePanel workspaceId="ws-1" workspaceName="Test WS" />);
    expect(screen.getByTestId("moe-chat-tab-new").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("moe-prompt-stub").closest("div.hidden")).toBeNull();
    expect(screen.queryByTestId("sessions-panel-stub")).toBeNull();
  });

  it("the History button shows History and back; the chat stays mounted (#2/#3)", () => {
    useWorkspaceStore.setState({ moePanelOpen: true, moePanelTab: "chat" });
    render(<MoePanel workspaceId="ws-1" workspaceName="Test WS" />);
    fireEvent.click(screen.getByTestId("moe-chat-tabs-history"));
    expect(useWorkspaceStore.getState().moePanelTab).toBe("history");
    expect(screen.getByTestId("sessions-panel-stub")).toBeTruthy();
    expect(screen.getByTestId("moe-prompt-stub").closest("div.hidden")).not.toBeNull();
    fireEvent.click(screen.getByTestId("moe-chat-tabs-history"));
    expect(useWorkspaceStore.getState().moePanelTab).toBe("chat");
    expect(screen.getByTestId("moe-prompt-stub").closest("div.hidden")).toBeNull();
  });

  it("a History pick of the thread already on screen asks the chat to re-read it, then shows Chat", () => {
    useSessionsStore.setState({
      currentRunId: "run-a",
      currentRunWorkspaceId: "ws-1",
      threadOpenSeq: 4,
    });
    useWorkspaceStore.setState({ moePanelOpen: true, moePanelTab: "history" });
    render(<MoePanel workspaceId="ws-1" workspaceName="Test WS" />);
    fireEvent.click(screen.getByTestId("sessions-panel-stub-pick"));
    expect(useSessionsStore.getState().currentRunId).toBe("run-a");
    // Same id, so only the open counter tells MoePrompt to re-read it.
    expect(useSessionsStore.getState().threadOpenSeq).toBe(5);
    expect(useWorkspaceStore.getState().moePanelTab).toBe("chat");
    // Its tab, once, and active.
    expect(screen.getAllByTestId("moe-chat-tab-run-a")).toHaveLength(1);
    expect(screen.getByTestId("moe-chat-tab-run-a").getAttribute("aria-selected")).toBe("true");
    useSessionsStore.setState({ currentRunId: null, currentRunWorkspaceId: null });
  });

  it("History has no New conversation row of its own (the tabs' + starts one)", () => {
    useWorkspaceStore.setState({ moePanelOpen: true, moePanelTab: "history" });
    render(<MoePanel workspaceId="ws-1" workspaceName="Test WS" />);
    expect(screen.getByTestId("sessions-panel-stub").getAttribute("data-has-new")).toBe("false");
  });

  it("shows Chat, never Studio, when something still asks for the Studio tab (launch B-1)", () => {
    // An old ?moe=studio link, a palette entry or a saved tab: Studio is paused, so the chat shows.
    useWorkspaceStore.setState({ moePanelOpen: true, moePanelTab: "studio" });
    render(<MoePanel workspaceId="ws-1" workspaceName="Test WS" />);
    expect(screen.getByTestId("moe-prompt-stub").closest("div.hidden")).toBeNull();
    expect(screen.getByTestId("moe-chat-tab-new").getAttribute("aria-selected")).toBe("true");
  });
});

describe("MoePanel — Sprint 38.1 panel-level close button", () => {
  // Pre-fix, the close X lived only inside MoeRibbon (which mounts in
  // MoePrompt under the Chat tab). Switching to Studio or History hid
  // the close affordance, leaving "AppSidebar Moe toggle" as the user's
  // only escape hatch. Lifting close to the panel chrome gives every
  // tab the same wayfinding contract.

  it("renders the close X on the Chat view", () => {
    useWorkspaceStore.setState({ moePanelOpen: true, moePanelTab: "chat" });
    render(<MoePanel workspaceId="ws-1" workspaceName="Test WS" />);
    expect(screen.getByTestId("moe-panel-close-wrapper")).toBeTruthy();
    expect(screen.getByLabelText("Close Moe")).toBeTruthy();
  });

  it("renders the close X when the Studio tab is asked for", () => {
    useWorkspaceStore.setState({ moePanelOpen: true, moePanelTab: "studio" });
    render(<MoePanel workspaceId="ws-1" workspaceName="Test WS" />);
    expect(screen.getByTestId("moe-panel-close-wrapper")).toBeTruthy();
    expect(screen.getByLabelText("Close Moe")).toBeTruthy();
  });

  it("renders the close X on the History view", () => {
    useWorkspaceStore.setState({ moePanelOpen: true, moePanelTab: "history" });
    render(<MoePanel workspaceId="ws-1" workspaceName="Test WS" />);
    expect(screen.getByTestId("moe-panel-close-wrapper")).toBeTruthy();
    expect(screen.getByLabelText("Close Moe")).toBeTruthy();
  });

  it("clicking the close X flips moePanelOpen to false", () => {
    useWorkspaceStore.setState({ moePanelOpen: true, moePanelTab: "chat" });
    render(<MoePanel workspaceId="ws-1" workspaceName="Test WS" />);
    expect(useWorkspaceStore.getState().moePanelOpen).toBe(true);
    fireEvent.click(screen.getByLabelText("Close Moe"));
    expect(useWorkspaceStore.getState().moePanelOpen).toBe(false);
  });
});

// Money batch C (Studio stays a plain hide, no flag): every way back into Studio lands on Chat. The old links
// (/studio and /settings/api-keys redirect to ?moe=studio; ?moe=settings, ?moe=skills and ?moe=spend were its sections)
// go through migrateLegacyMoePanelTab, and the panel then shows Chat, with no Studio anywhere in its row.
describe("MoePanel — Studio guard", () => {
  it.each(["studio", "settings", "skills", "spend"])("?moe=%s lands on Chat", (param) => {
    const { tab } = migrateLegacyMoePanelTab(param);
    useWorkspaceStore.setState({ moePanelOpen: true, moePanelTab: tab });
    render(<MoePanel workspaceId="ws-1" workspaceName="Test WS" />);
    expect(screen.getByTestId("moe-chat-tabs").textContent).not.toMatch(/Studio/);
    expect(screen.getByTestId("moe-chat-tabs-history").getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByTestId("moe-prompt-stub").closest("div.hidden")).toBeNull();
  });
});
