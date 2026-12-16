// @vitest-environment jsdom

/**
 * Walk bug 11 — refreshing the prompts must never turn a second click into a pick: the refresh button keeps its
 * place (it sits before the prompt chips) and a pick within PICK_GUARD_MS of a refresh or a change of chips is
 * ignored. Also: the same chips serve a workspace. A chip about a recent workspace (CEO, 22 Oct) shows its action as
 * written, with no kind word in front.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { HomeChips, PICK_GUARD_MS } from "../home-chips";
import { HOME_COPY, PROMPT_SETS } from "@/lib/home/home-copy";

const SET_A = PROMPT_SETS[0]!;
const SET_B = PROMPT_SETS[1]!;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-21T12:00:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function order(container: HTMLElement) {
  return Array.from(container.querySelectorAll("a, button")).map(
    (el) => el.getAttribute("data-testid") ?? ""
  );
}

describe("HomeChips", () => {
  it("shows no Recent chips: the refresh button, then the prompt chips", () => {
    const { container } = render(
      <HomeChips promptChips={SET_A.slice(0, 2)} onPick={vi.fn()} onMore={vi.fn()} />
    );
    expect(order(container)).toEqual(["home-more-prompts", "home-prompt-chip", "home-prompt-chip"]);
    expect(container.querySelector('[data-testid="home-state-chip"]')).toBeNull();
  });

  it("shows a workspace chip's action as written, with no kind word, and hands the whole chip to onPick", () => {
    vi.setSystemTime(Date.now() + PICK_GUARD_MS + 1);
    const onPick = vi.fn();
    const chip = {
      kind: "slides" as const,
      text: "Create a PPTX from your Atlas Copco research",
      fill: "Make a 10-slide PPTX from the Atlas Copco and Siemens Energy research.",
      workspaceId: "7d8c9f40-1b2a-4c3d-8e9f-0a1b2c3d4e5f",
    };
    render(<HomeChips promptChips={[chip, SET_A[1]!]} onPick={onPick} onMore={vi.fn()} />);
    const [ws, fresh] = screen.getAllByTestId("home-prompt-chip");
    expect(ws!.textContent).toBe(chip.text);
    expect(ws!.getAttribute("data-opens-workspace")).toBe("true");
    expect(fresh!.textContent).toContain("·");
    expect(fresh!.hasAttribute("data-opens-workspace")).toBe(false);
    vi.setSystemTime(Date.now() + PICK_GUARD_MS + 1);
    fireEvent.click(ws!);
    expect(onPick).toHaveBeenCalledWith(chip);
  });

  it("keeps the refresh button in the same place when the chips change", () => {
    const props = { onPick: vi.fn(), onMore: vi.fn() };
    const { container, rerender } = render(<HomeChips promptChips={SET_A} {...props} />);
    const before = order(container).indexOf("home-more-prompts");
    rerender(<HomeChips promptChips={SET_B} {...props} />);
    expect(order(container).indexOf("home-more-prompts")).toBe(before);
    expect(before).toBe(0);
  });

  it("ignores a pick right after a refresh, and takes one after the guard window", () => {
    const onPick = vi.fn();
    const onMore = vi.fn();
    render(<HomeChips promptChips={SET_A} onPick={onPick} onMore={onMore} />);
    fireEvent.click(screen.getByRole("button", { name: HOME_COPY.morePrompts }));
    expect(onMore).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getAllByTestId("home-prompt-chip")[0]!);
    expect(onPick).not.toHaveBeenCalled();
    vi.setSystemTime(Date.now() + PICK_GUARD_MS + 1);
    fireEvent.click(screen.getAllByTestId("home-prompt-chip")[0]!);
    expect(onPick).toHaveBeenCalledWith(SET_A[0]);
  });

  it("ignores a pick right after the chips change under the cursor (a refresh answered later)", () => {
    const onPick = vi.fn();
    const { rerender } = render(<HomeChips promptChips={SET_A} onPick={onPick} onMore={vi.fn()} />);
    fireEvent.click(screen.getAllByTestId("home-prompt-chip")[1]!);
    expect(onPick).toHaveBeenCalledTimes(1);
    rerender(<HomeChips promptChips={SET_B} onPick={onPick} onMore={vi.fn()} />);
    fireEvent.click(screen.getAllByTestId("home-prompt-chip")[1]!);
    expect(onPick).toHaveBeenCalledTimes(1);
  });

  it("while a refresh is on its way the button spins and a second press does nothing", () => {
    const onMore = vi.fn();
    render(<HomeChips promptChips={SET_A} onPick={vi.fn()} onMore={onMore} refreshing />);
    const button = screen.getByRole("button", { name: HOME_COPY.morePrompts });
    expect(button.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(button);
    expect(onMore).not.toHaveBeenCalled();
  });

  it("with no prompt chips the refresh button still shows", () => {
    render(<HomeChips promptChips={[]} onPick={vi.fn()} onMore={vi.fn()} />);
    expect(screen.getByRole("button", { name: HOME_COPY.morePrompts })).toBeDefined();
  });

  it("while loading: placeholder chips after the refresh button, which waits", () => {
    const onMore = vi.fn();
    const { container } = render(
      <HomeChips promptChips={SET_A} loadingCount={3} onPick={vi.fn()} onMore={onMore} />
    );
    expect(order(container)[0]).toBe("home-more-prompts");
    expect(screen.getAllByTestId("home-prompt-chip-placeholder")).toHaveLength(3);
    expect(screen.queryAllByTestId("home-prompt-chip")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: HOME_COPY.morePrompts }));
    expect(onMore).not.toHaveBeenCalled();
  });

  it("shows a quiet notice line after the chips when given one", () => {
    render(
      <HomeChips
        promptChips={SET_A}
        onPick={vi.fn()}
        onMore={vi.fn()}
        notice="No new ideas right now"
      />
    );
    expect(screen.getByTestId("home-chips-notice").textContent).toBe("No new ideas right now");
    expect(screen.getAllByTestId("home-prompt-chip")).toHaveLength(3);
  });

  it('review M3: a continue chip shows its words alone, never "Continue · Continue …"', () => {
    const chip = {
      kind: "continue" as const,
      text: "Continue the pod price research",
      fill: "Go on.",
    };
    render(<HomeChips promptChips={[chip]} onPick={vi.fn()} onMore={vi.fn()} />);
    const el = screen.getByTestId("home-prompt-chip");
    expect(el.textContent).toBe(chip.text);
    expect(el.hasAttribute("data-opens-workspace")).toBe(false);
  });

  it("review L6: while the workspace list loads, a chip that opens a workspace shows but cannot be picked", () => {
    vi.setSystemTime(Date.now() + PICK_GUARD_MS + 1);
    const onPick = vi.fn();
    const opens = {
      kind: "continue" as const,
      text: "Continue research on pods",
      fill: "Go on with pods.",
      workspaceId: "w1",
    };
    const { rerender } = render(
      <HomeChips
        promptChips={[opens, SET_A[0]!]}
        onPick={onPick}
        onMore={vi.fn()}
        holdWorkspaceChips
      />
    );
    const [ws, fresh] = screen.getAllByTestId("home-prompt-chip");
    expect((ws as HTMLButtonElement).disabled).toBe(true);
    expect((fresh as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(ws!);
    expect(onPick).not.toHaveBeenCalled();
    rerender(<HomeChips promptChips={[opens, SET_A[0]!]} onPick={onPick} onMore={vi.fn()} />);
    expect((screen.getAllByTestId("home-prompt-chip")[0] as HTMLButtonElement).disabled).toBe(
      false
    );
  });
});
