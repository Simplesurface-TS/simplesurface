// @vitest-environment jsdom

/**
 * The Moe chat only follows the bottom while the reader is at the bottom. Scrolled up, new content and updates never
 * move their view; a "Jump to latest" button offers the way back. A send always brings the view to the bottom.
 *
 * Full MoePrompt mount with `runMoe` mocked (the idiom moe-prompt-cancel-and-scroll.test.tsx explains). jsdom has no
 * layout, so the thread's scrollHeight / clientHeight / scrollTop are stubbed on the element.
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

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiFetch: vi.fn().mockResolvedValue({}) };
});

import { MoePrompt } from "../moe-prompt";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { FOLLOW_BOTTOM_PX } from "../use-follow-bottom";

const CLIENT_HEIGHT = 400;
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

/** Gives the thread a fake layout: a tall scroll height that grows with the content, and a settable scrollTop. */
function stubThreadLayout() {
  const thread = screen.getByTestId("moe-prompt-thread");
  const state = { scrollHeight: 2000, scrollTop: 2000 - CLIENT_HEIGHT };
  Object.defineProperty(thread, "scrollHeight", {
    configurable: true,
    get: () => state.scrollHeight,
  });
  Object.defineProperty(thread, "clientHeight", { configurable: true, get: () => CLIENT_HEIGHT });
  Object.defineProperty(thread, "scrollTop", {
    configurable: true,
    get: () => state.scrollTop,
    set: (v: number) => {
      state.scrollTop = Math.min(v, state.scrollHeight - CLIENT_HEIGHT);
    },
  });
  return {
    thread,
    state,
    /** The reader scrolls to `top`. */
    scrollTo(top: number) {
      state.scrollTop = top;
      fireEvent.scroll(thread);
    },
    /** The content got taller (as new text does). */
    grow(by: number) {
      state.scrollHeight += by;
    },
  };
}

function sendViaButton(text: string) {
  fireEvent.change(screen.getByTestId("moe-prompt-input"), { target: { value: text } });
  fireEvent.click(screen.getByTestId("moe-prompt-submit"));
}

function lastRun(): RunMoeOptions {
  return runMoeMock.mock.calls[runMoeMock.mock.calls.length - 1]![0];
}

function say(text: string) {
  act(() => lastRun().onText?.(text));
}

/** Sends once, so the thread exists, and lays it out at the bottom. */
function startChat() {
  render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
  sendViaButton("First question");
  act(() => lastRun().onRunStarted?.("r1"));
  return stubThreadLayout();
}

describe("MoePrompt — follows the bottom only while the reader is there", () => {
  it("at the bottom, new text keeps the view at the bottom", () => {
    const layout = startChat();

    layout.grow(300);
    say("The market grew **12%** in 2024.");

    expect(layout.state.scrollTop).toBe(layout.state.scrollHeight - CLIENT_HEIGHT);
    expect(screen.queryByTestId("moe-jump-to-latest")).toBeNull();
  });

  it("within 80px of the bottom still counts as at the bottom", () => {
    const layout = startChat();
    layout.scrollTo(layout.state.scrollHeight - CLIENT_HEIGHT - (FOLLOW_BOTTOM_PX - 20));

    layout.grow(300);
    say("More text arrives.");

    expect(layout.state.scrollTop).toBe(layout.state.scrollHeight - CLIENT_HEIGHT);
  });

  it("scrolled up, an update does not move the view and offers Jump to latest", () => {
    const layout = startChat();
    layout.scrollTo(300);

    layout.grow(300);
    say("The market grew **12%** in 2024.");

    expect(layout.state.scrollTop).toBe(300);
    expect(screen.getByTestId("moe-jump-to-latest").textContent).toContain("Jump to latest");
  });

  it("scrolled up, working-strip updates (no new text) never move the view", () => {
    const layout = startChat();
    layout.scrollTo(300);

    act(() =>
      lastRun().onActivity?.({
        type: "activity",
        phase: "run",
        round: 1,
        action: "search",
        kind: "round",
        stepId: "s1",
        label: "Looking at the filing",
        elapsedMs: 100,
        sourcesSoFar: 0,
      } as never)
    );

    expect(layout.state.scrollTop).toBe(300);
  });

  it("Jump to latest goes to the bottom and hides", () => {
    const layout = startChat();
    layout.scrollTo(300);
    layout.grow(300);
    say("New text.");

    fireEvent.click(screen.getByTestId("moe-jump-to-latest"));

    expect(layout.state.scrollTop).toBe(layout.state.scrollHeight - CLIENT_HEIGHT);
    expect(screen.queryByTestId("moe-jump-to-latest")).toBeNull();

    // Following again afterwards.
    layout.grow(200);
    say("Even more.");
    expect(layout.state.scrollTop).toBe(layout.state.scrollHeight - CLIENT_HEIGHT);
  });

  it("the button hides by itself when the reader scrolls back to the bottom", () => {
    const layout = startChat();
    layout.scrollTo(300);
    layout.grow(300);
    say("New text.");
    expect(screen.getByTestId("moe-jump-to-latest")).toBeTruthy();

    layout.scrollTo(layout.state.scrollHeight - CLIENT_HEIGHT);

    expect(screen.queryByTestId("moe-jump-to-latest")).toBeNull();
  });

  it("sending a message brings the view to the bottom even from scrolled up", () => {
    const layout = startChat();
    layout.scrollTo(300);
    layout.grow(300);
    say("An answer.");
    act(() =>
      lastRun().onRunCompleted?.({
        runId: "r1",
        stopReason: null,
        sources: [],
        fallbackUsed: false,
      })
    );
    expect(screen.getByTestId("moe-jump-to-latest")).toBeTruthy();

    layout.grow(200);
    sendViaButton("Second question");

    expect(layout.state.scrollTop).toBe(layout.state.scrollHeight - CLIENT_HEIGHT);
    expect(screen.queryByTestId("moe-jump-to-latest")).toBeNull();
  });

  it("a new chat getting its id mid-answer does not pull back a reader who scrolled up after sending", () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    sendViaButton("First question");
    const layout = stubThreadLayout();
    layout.scrollTo(300);

    // run:started writes the new chat's id into the sessions store while the answer is still streaming.
    act(() => lastRun().onRunStarted?.("r1"));
    layout.grow(300);
    say("The first lines of the answer.");

    expect(layout.state.scrollTop).toBe(300);
    expect(screen.getByTestId("moe-jump-to-latest")).toBeTruthy();
  });

  it("never scrolls the page or panel around the thread (no scrollIntoView on updates)", () => {
    const layout = startChat();
    scrollIntoViewSpy.mockClear();

    layout.grow(300);
    say("Streaming text.");

    expect(scrollIntoViewSpy).not.toHaveBeenCalled();
  });
});
