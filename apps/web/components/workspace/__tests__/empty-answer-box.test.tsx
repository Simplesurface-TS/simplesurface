// @vitest-environment jsdom

/**
 * Item 2 (honest failure lines): no empty message box, ever. An answer segment with no words in it is not drawn,
 * and a run that ended with no answer text and nothing else to show gets the error line in its place.
 */

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { MessageSegments, type ChatMessage, type MessageSegment } from "../moe-prompt";
import { endedWithoutAnswer, isEmptyAssistantTurn } from "../empty-turn";
import { humanizeMoeError } from "@/lib/moe-error-messages";

afterEach(() => cleanup());

describe("a blank answer segment is not drawn", () => {
  it("paints nothing for a segment of only whitespace", () => {
    const segments: MessageSegment[] = [{ type: "text", text: "  \n " }];
    const { container } = render(<MessageSegments segments={segments} />);
    expect(container.querySelector("p")).toBeNull();
    expect(container.querySelector("span.md-inline")).toBeNull();
    expect(container.textContent?.trim()).toBe("");
  });

  it("keeps the real text around a blank one", () => {
    const segments: MessageSegment[] = [
      { type: "text", text: "" },
      { type: "text", text: "The market is $4bn." },
      { type: "text", text: "   " },
    ];
    const { container } = render(<MessageSegments segments={segments} />);
    expect(container.textContent).toContain("The market is $4bn.");
    expect(container.querySelectorAll("p")).toHaveLength(1);
  });
});

describe("a run that ends with no text", () => {
  // A run that ran (its working strip is on it) and ended with no words.
  const work = {
    startedAt: 0,
    steps: [],
    phrased: {},
    sources: 0,
    folded: true,
    heldHeight: false,
  } as unknown as NonNullable<ChatMessage["work"]>;
  const base: ChatMessage = { role: "assistant", content: "", work };

  it("is an ended-without-answer turn, so the error line stands in its place", () => {
    expect(endedWithoutAnswer(base, false)).toBe(true);
    expect(endedWithoutAnswer({ ...base, segments: [{ type: "text", text: " " }] }, false)).toBe(
      true
    );
    // Its stand-in line is the plain "try again" one, never a balance message.
    expect(humanizeMoeError("run_errored")).toMatch(/try again/i);
    expect(humanizeMoeError("run_errored")).not.toMatch(/add funds|top up|credit|balance/i);
  });

  it("is not one while it is still streaming, once it has words, a file or a stop marker", () => {
    expect(endedWithoutAnswer(base, true)).toBe(false);
    expect(endedWithoutAnswer({ ...base, content: "Yes." }, false)).toBe(false);
    expect(
      endedWithoutAnswer({ ...base, segments: [{ type: "text", text: "It is 4%." }] }, false)
    ).toBe(false);
    expect(endedWithoutAnswer({ ...base, fileJobId: "job-1" }, false)).toBe(false);
    expect(endedWithoutAnswer({ ...base, cancelled: true }, false)).toBe(false);
    expect(endedWithoutAnswer({ ...base, isError: true, content: "run_errored" }, false)).toBe(
      false
    );
    expect(endedWithoutAnswer({ role: "user", content: "" }, false)).toBe(false);
  });

  it("a turn with nothing at all in it is left out of the chat, not given an error line", () => {
    const bare: ChatMessage = { role: "assistant", content: "" };
    expect(endedWithoutAnswer(bare, false)).toBe(false);
    expect(isEmptyAssistantTurn(bare, false)).toBe(true);
    expect(isEmptyAssistantTurn({ ...bare, segments: [{ type: "text", text: "" }] }, false)).toBe(
      true
    );
  });
});
