// @vitest-environment jsdom

/**
 * A page drawn again keeps its picture until the new one has loaded (staging walk, 26 Nov: slides stood blank for
 * 20–60 s after every edit and look switch): the new page loads in a hidden frame over the old one and takes its place
 * on its own `load`, or after FRAME_SWAP_MS; each frame swaps on its own; a double-click never selects the app's page.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { FRAME_SWAP_MS, SlideFrame } from "../slide-frame";

const deck = { css: "body{}" };
const page = (words: string) => ({ html: `<p>${words}</p>` });
const frames = (el: ParentNode) => [...el.querySelectorAll("iframe")];
const shown = (el: ParentNode) => frames(el).filter((f) => f.style.visibility !== "hidden");

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("SlideFrame: a page drawn again keeps its picture until the new one is ready", () => {
  it("shows the old page while the new one loads, hidden over it, then only the new one", () => {
    const { container, rerender } = render(
      <SlideFrame deck={deck} slide={page("Before")} width={640} title="Slide 2" />
    );
    rerender(<SlideFrame deck={deck} slide={page("After")} width={640} title="Slide 2" />);
    const [old, next] = frames(container);
    expect(frames(container)).toHaveLength(2);
    expect(old!.getAttribute("srcdoc")).toContain("Before");
    expect(old!.style.visibility).not.toBe("hidden");
    expect(next!.getAttribute("srcdoc")).toContain("After");
    expect(next!.style.visibility).toBe("hidden");
    expect(next!.getAttribute("data-frame-loading")).toBe("true");
    // Both stay sandboxed with no permissions.
    for (const f of frames(container)) expect(f.getAttribute("sandbox")).toBe("");

    fireEvent.load(next!);
    expect(frames(container)).toHaveLength(1);
    // The same frame that loaded is shown: nothing loads again.
    expect(frames(container)[0]).toBe(next);
    expect(next!.style.visibility).not.toBe("hidden");
    expect(next!.getAttribute("title")).toBe("Slide 2");
  });

  // Staging walk, 26 Nov: after a hand edit the frames went blank for 15–40 s: the new frame was shown at 4 s, before its
  // page had loaded on a busy page.
  it("a page slow to load (a busy page, 40 s) leaves the old picture shown until its load", () => {
    vi.useFakeTimers();
    const { container, rerender } = render(
      <SlideFrame deck={deck} slide={page("Before")} width={640} title="s" />
    );
    rerender(<SlideFrame deck={deck} slide={page("After")} width={640} title="s" />);
    act(() => vi.advanceTimersByTime(40_000));
    expect(frames(container)).toHaveLength(2);
    expect(shown(container)[0]!.getAttribute("srcdoc")).toContain("Before");
    fireEvent.load(frames(container)[1]!);
    expect(shown(container)[0]!.getAttribute("srcdoc")).toContain("After");
  });

  it("a newer page replaces the one still loading; the shown page stays", () => {
    const { container, rerender } = render(
      <SlideFrame deck={deck} slide={page("One")} width={640} title="s" />
    );
    rerender(<SlideFrame deck={deck} slide={page("Two")} width={640} title="s" />);
    rerender(<SlideFrame deck={deck} slide={page("Three")} width={640} title="s" />);
    const docs = frames(container).map((f) => f.getAttribute("srcdoc") ?? "");
    expect(docs).toHaveLength(2);
    expect(docs[0]).toContain("One");
    expect(docs[1]).toContain("Three");
    // Back to the page shown: nothing to load.
    rerender(<SlideFrame deck={deck} slide={page("One")} width={640} title="s" />);
    expect(frames(container)).toHaveLength(1);
    expect(shown(container)[0]!.getAttribute("srcdoc")).toContain("One");
  });

  it("a frame that never says it loaded is shown after FRAME_SWAP_MS", () => {
    vi.useFakeTimers();
    const { container, rerender } = render(
      <SlideFrame deck={deck} slide={page("Before")} width={640} title="s" />
    );
    rerender(<SlideFrame deck={deck} slide={page("After")} width={640} title="s" />);
    act(() => vi.advanceTimersByTime(FRAME_SWAP_MS - 1));
    expect(frames(container)).toHaveLength(2);
    act(() => vi.advanceTimersByTime(1));
    expect(frames(container)).toHaveLength(1);
    expect(frames(container)[0]!.getAttribute("srcdoc")).toContain("After");
  });

  it("each frame swaps on its own: one page loaded never waits for another", () => {
    const { container, rerender } = render(
      <div>
        <div data-n="1">
          <SlideFrame deck={deck} slide={page("A1")} width={200} title="1" />
        </div>
        <div data-n="2">
          <SlideFrame deck={deck} slide={page("B1")} width={200} title="2" />
        </div>
      </div>
    );
    rerender(
      <div>
        <div data-n="1">
          <SlideFrame deck={deck} slide={page("A2")} width={200} title="1" />
        </div>
        <div data-n="2">
          <SlideFrame deck={deck} slide={page("B2")} width={200} title="2" />
        </div>
      </div>
    );
    const one = container.querySelector('[data-n="1"]')!;
    const two = container.querySelector('[data-n="2"]')!;
    fireEvent.load(frames(two)[1]!);
    expect(frames(two)).toHaveLength(1);
    expect(frames(two)[0]!.getAttribute("srcdoc")).toContain("B2");
    expect(frames(one)).toHaveLength(2);
    expect(shown(one)[0]!.getAttribute("srcdoc")).toContain("A1");
  });

  it("the picture's box selects nothing on a double-click (the cover's title selected the whole page)", () => {
    const { container } = render(
      <SlideFrame deck={deck} slide={page("Cover")} width={640} title="Slide 1" />
    );
    expect(frames(container)[0]!.parentElement!.style.userSelect).toBe("none");
  });
});
