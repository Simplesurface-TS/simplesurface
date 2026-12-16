// @vitest-environment jsdom

/**
 * Reply to passages, the parts with no React in them: where the comment box goes (under the selection, on screen at
 * any width), and how a pending card's words are found again on the answer to stay marked after a re-render.
 */

import { afterEach, describe, expect, it } from "vitest";
import { commentBoxPlace, markOf, passageRanges } from "../quotes";

describe("commentBoxPlace", () => {
  const box = { width: 320, height: 120 };

  it("sits under the selection, centred on it", () => {
    expect(
      commentBoxPlace({ left: 400, top: 200, bottom: 220, width: 100 }, box, {
        width: 1200,
        height: 800,
      })
    ).toEqual({ left: 290, top: 228 });
  });

  it("on a phone, stays under the selection and inside a 16px gutter, never off-screen", () => {
    const view = { width: 375, height: 812 };
    const p = commentBoxPlace({ left: 300, top: 300, bottom: 320, width: 70 }, box, view);
    expect(p.top).toBe(328);
    expect(p.left).toBeGreaterThanOrEqual(16);
    expect(p.left + Math.min(box.width, view.width - 32)).toBeLessThanOrEqual(view.width - 16);
    // A box wider than the screen keeps the left gutter.
    expect(
      commentBoxPlace(
        { left: 0, top: 300, bottom: 320, width: 10 },
        { width: 600, height: 120 },
        view
      ).left
    ).toBe(16);
  });

  it("goes above only when there is no room under the selection", () => {
    const p = commentBoxPlace({ left: 400, top: 700, bottom: 720, width: 100 }, box, {
      width: 1200,
      height: 800,
    });
    expect(p.top).toBe(700 - 8 - 120);
  });
});

describe("marks on the answer", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  function chat(): HTMLElement {
    document.body.innerHTML = `
      <div id="thread">
        <div data-message-id="m1"><div data-testid="moe-answer"><p>The EV market <b>grew 14%</b> last year.</p></div></div>
        <div data-message-id="m2"><div data-testid="moe-answer"><p>Prices fell and charging spread.</p></div></div>
      </div>`;
    return document.getElementById("thread")!;
  }

  it("finds a passage across inline markup again after the answer is drawn anew", () => {
    let thread = chat();
    const answer = thread.querySelector('[data-message-id="m1"] [data-testid="moe-answer"]')!;
    const p = answer.querySelector("p")!;
    const range = document.createRange();
    range.setStart(p.firstChild!, 4); // "EV market "
    range.setEnd(p.querySelector("b")!.firstChild!, 5); // "grew "
    const mark = markOf(thread, range)!;
    expect(mark).toMatchObject({ messageId: "m1", answerIndex: 0 });
    expect(range.toString()).toBe("EV market grew ");
    // The chat re-renders: new nodes, same words.
    thread = chat();
    const [again] = passageRanges(thread, [mark]);
    expect(again!.toString()).toBe("EV market grew ");
  });

  it("skips a mark whose answer is not in this chat", () => {
    const thread = chat();
    expect(
      passageRanges(thread, [{ messageId: "gone", answerIndex: 0, start: 0, end: 3 }])
    ).toEqual([]);
  });
});
