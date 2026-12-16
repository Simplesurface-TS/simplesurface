// @vitest-environment jsdom

/**
 * The foot of the editor's whole-document values (words, "N parts new", the plan bar) are worked out off the keystroke:
 * typing waits for a pause, a click that only sets attributes (Mark as seen) shows at once, and one JSON copy of the
 * document serves all three (18 Nov curation: three copies on every key slowed typing in a long simpledoc).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { Editor } from "@tiptap/react";
import { editorExtensions } from "@simplesurface/simpledoc/client";
import { common, createLowlight } from "lowlight";
import { FilingEdits, markAllSeen } from "../filing-marks";
import { FilingStatus } from "../filing-status";
import { MAX_WAIT_MS, SETTLE_MS, docStatsOf, useDocStats } from "../doc-stats";
import { doc, h, p, type N } from "./cards-fixture";

const mark = (n: N, id: string): N => ({ ...n, attrs: { ...(n.attrs ?? {}), moeFiling: id } });

let editor: Editor;
beforeEach(() => {
  vi.useFakeTimers();
  const element = document.body.appendChild(document.createElement("div"));
  editor = new Editor({
    element,
    extensions: [...editorExtensions({ lowlight: createLowlight(common) }), FilingEdits],
    content: doc(
      h(1, "Heat pumps"),
      h(2, "Market"),
      mark(p("Sales fell in 2024."), "f1"),
      h(2, "Risks"),
      p("To come")
    ) as never,
  });
});
afterEach(() => {
  cleanup();
  editor.destroy();
  vi.useRealTimers();
  document.body.innerHTML = "";
});

function Words({ e }: { e: Editor }) {
  return <span data-testid="words">{useDocStats(e)?.words}</span>;
}
const words = () => Number(screen.getByTestId("words").textContent);
const typeAtEnd = (text: string) =>
  act(() => {
    editor.commands.insertContentAt(editor.state.doc.content.size - 1, text);
  });

describe("useDocStats", () => {
  it("counts once typing pauses, not on every key", () => {
    render(<Words e={editor} />);
    const before = words();
    const getJSON = vi.spyOn(editor, "getJSON");
    for (const w of [" one", " two", " three"]) typeAtEnd(w);
    expect(words()).toBe(before);
    expect(getJSON).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(SETTLE_MS + 50);
    });
    expect(words()).toBe(before + 3);
    expect(getJSON).toHaveBeenCalledTimes(1);
  });

  it("still counts every couple of seconds while typing goes on", () => {
    render(<Words e={editor} />);
    const before = words();
    for (let t = 0; t < MAX_WAIT_MS + SETTLE_MS; t += SETTLE_MS / 2) {
      typeAtEnd(" w");
      act(() => {
        vi.advanceTimersByTime(SETTLE_MS / 2);
      });
    }
    expect(words()).toBeGreaterThan(before);
  });

  it("shows Mark as seen at once: a change of attributes is not typing", () => {
    render(<FilingStatus editor={editor} readOnly={false} />);
    expect(screen.getByTestId("filing-new").textContent).toContain("1 part new");
    act(() => {
      markAllSeen(editor);
    });
    expect(screen.queryByTestId("filing-new")).toBeNull();
    expect(screen.getByTestId("filing-plan").textContent).toBe("1 of 2 parts has material");
  });

  it("makes one JSON copy of a document state for all three values", () => {
    const getJSON = vi.spyOn(editor, "getJSON");
    const a = docStatsOf(editor);
    expect(docStatsOf(editor)).toBe(a);
    expect(getJSON).toHaveBeenCalledTimes(1);
    expect(a).toMatchObject({ fresh: 1, plan: { total: 2, filled: 1 } });
  });
});
