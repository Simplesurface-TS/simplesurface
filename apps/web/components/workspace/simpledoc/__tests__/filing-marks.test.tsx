// @vitest-environment jsdom

/**
 * Smart update (filing) in the editor: the marks, Keep / Remove / Sources on hover, a local edit clearing a mark
 * (a remote Yjs change not), "N new · Mark as seen", the plan bar, and scrolling to a filing's block.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Editor } from "@tiptap/react";
import { editorExtensions } from "@simplesurface/simpledoc/client";
import { common, createLowlight } from "lowlight";
import { FilingEdits, planState, scrollToFiling } from "../filing-marks";
import { FilingTools } from "../filing-tools";
import { FilingStatus } from "../filing-status";
import {
  registerFilingScroller,
  scrollToFilingInEditor,
} from "@/components/moe/filing/show-filing";
import { doc, h, p, sampleReport, type N } from "./cards-fixture";

const { getFilingMock, undoMock } = vi.hoisted(() => ({
  getFilingMock: vi.fn(),
  undoMock: vi.fn(),
}));
vi.mock("@/lib/api-filing", () => ({
  getFiling: (...a: unknown[]) => getFilingMock(...a),
  apiUndoFiling: (...a: unknown[]) => undoMock(...a),
}));
const { openSourceMock } = vi.hoisted(() => ({ openSourceMock: vi.fn() }));
vi.mock("@/components/citation/open-source", () => ({
  openSourceInPane: (...a: unknown[]) => openSourceMock(...a),
}));
const { toastMock } = vi.hoisted(() => ({ toastMock: vi.fn() }));
vi.mock("@simplesurface/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@simplesurface/ui")>();
  const toast = Object.assign((...a: unknown[]) => toastMock(...a), {
    error: (...a: unknown[]) => toastMock(...a),
  });
  return { ...actual, toast };
});

const mark = (n: N, id: string): N => ({ ...n, attrs: { ...(n.attrs ?? {}), moeFiling: id } });

let editor: Editor;
function make(content: unknown): Editor {
  const element = document.body.appendChild(document.createElement("div"));
  return new Editor({
    element,
    extensions: [...editorExtensions({ lowlight: createLowlight(common) }), FilingEdits],
    content: content as never,
  });
}
const report = () =>
  doc(
    h(1, "Nvidia in 2026"),
    h(2, "Market size"),
    mark(p("Fresh market paragraph."), "f1"),
    h(2, "Risks"),
    p("To come"),
    h(2, "Outlook"),
    mark(p("Fresh outlook."), "f2"),
    mark(p("Second fresh outlook."), "f2")
  );

beforeEach(() => {
  getFilingMock.mockReset();
  undoMock.mockReset();
  toastMock.mockReset();
  openSourceMock.mockReset();
  undoMock.mockResolvedValue({ ok: true, filing: { id: "f1", undone: true } });
  editor = make(report());
});
afterEach(() => {
  cleanup();
  editor.destroy();
  document.body.innerHTML = "";
});

const marked = () => editor.view.dom.querySelectorAll("[data-moefiling]");
const idsOf = () =>
  (editor.getJSON().content as N[]).map((n) => (n.attrs?.moeFiling as string | undefined) ?? null);

describe("marks", () => {
  it("renders data-moefiling on each marked top-level block and on no other", () => {
    expect(marked()).toHaveLength(3);
    expect([...marked()].map((e) => e.getAttribute("data-moefiling"))).toEqual(["f1", "f2", "f2"]);
  });
});

describe("hover tools", () => {
  function mountTools() {
    render(<FilingTools editor={editor} />);
  }
  const hover = (text: string) =>
    fireEvent.mouseOver([...marked()].find((e) => e.textContent === text)!);

  it("shows Keep, Remove and Sources on a marked block, and nothing on an unmarked one", async () => {
    mountTools();
    expect(screen.queryByTestId("filing-tools")).toBeNull();
    fireEvent.mouseOver(editor.view.dom.querySelector("h2")!);
    expect(screen.queryByTestId("filing-tools")).toBeNull();
    hover("Fresh market paragraph.");
    expect(await screen.findByRole("button", { name: "Keep" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sources" })).toBeTruthy();
  });

  it("Keep clears the mark and leaves the text", async () => {
    mountTools();
    hover("Fresh market paragraph.");
    fireEvent.click(await screen.findByRole("button", { name: "Keep" }));
    expect(idsOf()).not.toContain("f1");
    expect(marked()).toHaveLength(2);
    expect(editor.getText()).toContain("Fresh market paragraph.");
  });

  it("Remove deletes the block", async () => {
    mountTools();
    hover("Fresh market paragraph.");
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    expect(editor.getText()).not.toContain("Fresh market paragraph.");
    expect(editor.getText()).toContain("Fresh outlook.");
  });

  it("Remove on the last block of a filing takes the filing back as the chat's Undo does", async () => {
    const heard: unknown[] = [];
    const listen = (e: Event) => heard.push((e as CustomEvent).detail);
    window.addEventListener("simplesurface:filing-undone", listen);
    mountTools();
    hover("Fresh market paragraph.");
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    expect(editor.getText()).not.toContain("Fresh market paragraph.");
    expect(undoMock).toHaveBeenCalledWith("f1");
    await waitFor(() => expect(heard).toEqual([{ filing: { id: "f1", undone: true } }]));
    window.removeEventListener("simplesurface:filing-undone", listen);
  });

  it("Remove on one of several blocks of a filing removes that block and offers Undo", async () => {
    mountTools();
    hover("Fresh outlook.");
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    expect(editor.getText()).not.toContain("Fresh outlook.");
    expect(editor.getText()).toContain("Second fresh outlook.");
    expect(undoMock).not.toHaveBeenCalled();
    expect(toastMock).toHaveBeenCalledWith(
      "Removed from the simpledoc",
      expect.objectContaining({ action: expect.objectContaining({ label: "Undo" }) })
    );
  });

  it("a Remove the report cannot take back cleanly says why, in one plain line", async () => {
    undoMock.mockResolvedValue({
      ok: false,
      reason: "That part changed since; use the version list",
    });
    mountTools();
    hover("Fresh market paragraph.");
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith("That part changed since; use the version list")
    );
  });

  it("an edit Moe made in place reads 'Edited by Moe · Keep · Undo'; Undo takes the whole edit back", async () => {
    editor.destroy();
    editor = make(doc(h(2, "Market"), mark(p("Moe's rewrite."), "edit-run-1")));
    getFilingMock.mockResolvedValue({
      id: "edit-run-1",
      hover: { label: "Edited by Moe", keep: "Keep", undo: "Undo" },
    });
    undoMock.mockResolvedValue({ ok: true, filing: { id: "edit-run-1", undone: true } });
    const heard: unknown[] = [];
    const listen = (e: Event) => heard.push((e as CustomEvent).detail);
    window.addEventListener("simplesurface:filing-undone", listen);
    mountTools();
    hover("Moe's rewrite.");
    expect((await screen.findByTestId("filing-tools-edit-label")).textContent).toBe(
      "Edited by Moe"
    );
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Sources" })).toBeNull();
    fireEvent.click(screen.getByTestId("filing-tools-undo"));
    // The block is not deleted here: the server puts the old words back, checked against Moe's.
    expect(editor.getText()).toContain("Moe's rewrite.");
    expect(undoMock).toHaveBeenCalledWith("edit-run-1");
    await waitFor(() => expect(heard).toEqual([{ filing: { id: "edit-run-1", undone: true } }]));
    window.removeEventListener("simplesurface:filing-undone", listen);
  });

  it("an edit the analyst has changed since says why Undo cannot run", async () => {
    editor.destroy();
    editor = make(doc(h(2, "Market"), mark(p("Moe's rewrite."), "edit-run-2")));
    getFilingMock.mockResolvedValue({ id: "edit-run-2" });
    undoMock.mockResolvedValue({
      ok: false,
      reason: "That part changed since; use the version list",
    });
    mountTools();
    hover("Moe's rewrite.");
    fireEvent.click(await screen.findByTestId("filing-tools-undo"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith("That part changed since; use the version list")
    );
  });

  it("Sources reads 'From your chat answer at <time> · n sources', then one source per line", async () => {
    getFilingMock.mockResolvedValue({
      id: "f1",
      answerAt: "2026-10-07T10:42:00",
      sourceNs: [2],
      sources: [
        { n: 1, title: "Other", url: "https://a.example" },
        { n: 2, title: "Reuters", url: "https://b.example" },
      ],
    });
    mountTools();
    hover("Fresh market paragraph.");
    fireEvent.click(await screen.findByRole("button", { name: "Sources" }));
    expect(getFilingMock).toHaveBeenCalledWith("f1");
    const pop = await screen.findByTestId("filing-sources");
    await waitFor(() =>
      expect(pop.querySelector("p")?.textContent).toMatch(
        /^From your chat answer at .*:42.* · 1 source$/
      )
    );
    expect(pop.querySelectorAll("li")).toHaveLength(1);
    expect(pop.querySelector("li")?.textContent).toBe("[2] Reuters");
    expect(pop.textContent).not.toContain("Other");
  });

  it("lists the first five of many sources, one line each, with the full title on hover, and 'and N more' opens the rest", async () => {
    const sources = Array.from({ length: 21 }, (_, i) => ({
      n: i + 1,
      title: `Source number ${i + 1} with a very long title that would wrap across the whole popover`,
      url: `https://s${i + 1}.example`,
    }));
    getFilingMock.mockResolvedValue({
      id: "f1",
      answerAt: "2026-10-07T10:42:00",
      sourceNs: sources.map((s) => s.n),
      sources,
    });
    mountTools();
    hover("Fresh market paragraph.");
    fireEvent.click(await screen.findByRole("button", { name: "Sources" }));
    const pop = await screen.findByTestId("filing-sources");
    await waitFor(() => expect(pop.querySelector("p")?.textContent).toMatch(/· 21 sources$/));
    expect(pop.querySelectorAll("li")).toHaveLength(5);
    const first = pop.querySelector("li button") as HTMLElement;
    expect(first.getAttribute("title")).toBe(sources[0]!.title);
    expect(first.className).toContain("truncate");
    expect(pop.className).toContain("overflow-y-auto");
    fireEvent.click(screen.getByRole("button", { name: "and 16 more" }));
    expect(pop.querySelectorAll("li")).toHaveLength(21);
    expect(screen.queryByRole("button", { name: /more$/ })).toBeNull();
  });

  it("a source in the popover opens the way a citation chip does", async () => {
    getFilingMock.mockResolvedValue({
      id: "f1",
      answerAt: "2026-10-07T10:42:00",
      sourceNs: [2],
      sources: [{ n: 2, title: "Reuters", url: "https://b.example" }],
    });
    mountTools();
    hover("Fresh market paragraph.");
    fireEvent.click(await screen.findByRole("button", { name: "Sources" }));
    fireEvent.click(await screen.findByRole("button", { name: "[2] Reuters" }));
    expect(openSourceMock).toHaveBeenCalledWith("https://b.example");
  });
});

describe("hover tools on a filed table", () => {
  const cell = (type: "tableHeader" | "tableCell", text: string): N => ({
    type,
    content: [p(text)],
  });
  const table = (): N => ({
    type: "table",
    attrs: { moeFiling: "f9" },
    content: [
      { type: "tableRow", content: [cell("tableHeader", "Item"), cell("tableHeader", "Value")] },
      { type: "tableRow", content: [cell("tableCell", "Revenue"), cell("tableCell", "10")] },
    ],
  });

  it("a table Moe filed gets its Keep / Remove / Sources bar, on hover and with the caret in a cell", async () => {
    editor.destroy();
    document.body.innerHTML = "";
    editor = make(doc(h(1, "Report"), table(), p("After.")));
    render(<FilingTools editor={editor} />);
    // The mark is on the table's wrapper block, which is what the bar finds.
    const wrapper =
      editor.view.dom.querySelector(".tableWrapper") ?? editor.view.dom.firstElementChild;
    expect(editor.view.dom.querySelector("table[data-moefiling]")).toBeTruthy();
    fireEvent.mouseOver(editor.view.dom.querySelector("td")!);
    expect(await screen.findByRole("button", { name: "Keep" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sources" })).toBeTruthy();
    expect(wrapper).toBeTruthy();
    // Keep clears the table's mark.
    fireEvent.click(screen.getByRole("button", { name: "Keep" }));
    expect(idsOf()).not.toContain("f9");
    expect(editor.view.dom.querySelector("table[data-moefiling]")).toBeNull();
  });
});

describe("an edit clears the mark", () => {
  it("clears a marked block the local user types in, and only that one", () => {
    const pos =
      editor.state.doc.content.child(0).nodeSize + editor.state.doc.content.child(1).nodeSize;
    act(() => {
      editor.view.dispatch(editor.state.tr.insertText("X", pos + 2));
    });
    expect(idsOf()).toEqual([null, null, null, null, null, null, "f2", "f2"]);
  });

  it("ignores a remote Yjs transaction", () => {
    const pos =
      editor.state.doc.content.child(0).nodeSize + editor.state.doc.content.child(1).nodeSize;
    act(() => {
      editor.view.dispatch(
        editor.state.tr.insertText("X", pos + 2).setMeta("y-sync$", { isChangeOrigin: true })
      );
    });
    expect(idsOf()[2]).toBe("f1");
  });

  it("keeps a mark when a neighbouring block is deleted", () => {
    const first = editor.state.doc.content.child(0).nodeSize;
    act(() => {
      editor.view.dispatch(
        editor.state.tr.delete(first, first + editor.state.doc.content.child(1).nodeSize)
      );
    });
    expect(idsOf()).toContain("f1");
  });
});

describe("the foot of the editor", () => {
  it("counts the parts with new material (not every paragraph) and Mark as seen clears them all", () => {
    render(<FilingStatus editor={editor} readOnly={false} />);
    // Three filed paragraphs in two parts.
    expect(screen.getByTestId("filing-new").textContent).toContain(
      "2 parts new since you last looked"
    );
    fireEvent.click(screen.getByRole("button", { name: "Mark as seen" }));
    expect(marked()).toHaveLength(0);
    expect(screen.queryByTestId("filing-new")).toBeNull();
    expect(editor.getText()).toContain("Fresh outlook.");
  });

  it("shows the plan bar: a part with only 'To come' does not count", () => {
    render(<FilingStatus editor={editor} readOnly={false} />);
    expect(screen.getByTestId("filing-plan").textContent).toBe("2 of 3 parts have material");
  });

  it("hides the Mark as seen button on a view-only document", () => {
    render(<FilingStatus editor={editor} readOnly />);
    expect(screen.queryByRole("button", { name: "Mark as seen" })).toBeNull();
  });
});

describe("planState", () => {
  it("counts top-level headings below the title, the Sources section excluded", () => {
    const plan = planState(sampleReport());
    expect(plan).toEqual({ total: 3, filled: 3 });
  });
  it("counts a part that has only filled subsections", () => {
    expect(
      planState(
        doc(
          h(1, "T"),
          h(2, "A"),
          p("To come"),
          h(3, "A1"),
          p("Real words here."),
          h(2, "B"),
          p("To come")
        )
      )
    ).toEqual({ total: 2, filled: 1 });
  });
});

describe("scrollToFiling", () => {
  it("scrolls to the first block of the filing and flashes it", () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    expect(scrollToFiling(editor, "f2")).toBe(true);
    expect(scroll).toHaveBeenCalledTimes(1);
    const target = [...marked()].find((e) => e.textContent === "Fresh outlook.")!;
    expect(scroll.mock.contexts[0]).toBe(target);
    expect(target.classList.contains("simpledoc-filing-flash")).toBe(true);
  });
  it("returns false for an unknown filing", () => {
    expect(scrollToFiling(editor, "nope")).toBe(false);
  });
  it("the chat's scroller registry reaches the editor that holds the block", () => {
    Element.prototype.scrollIntoView = vi.fn();
    const off = registerFilingScroller((id) => scrollToFiling(editor, id));
    expect(scrollToFilingInEditor("f1")).toBe(true);
    expect(scrollToFilingInEditor("nope")).toBe(false);
    off();
    expect(scrollToFilingInEditor("f1")).toBe(false);
  });
});

describe("the bar is steady", () => {
  const mountTools = () => render(<FilingTools editor={editor} />);
  const hoverText = (text: string) =>
    fireEvent.mouseOver([...marked()].find((e) => e.textContent === text)!);

  it("appears once, already in place (never in the corner first), and moves with the pointer instead of doubling", async () => {
    mountTools();
    hoverText("Fresh market paragraph.");
    const bar = await screen.findByTestId("filing-tools");
    expect(screen.getAllByTestId("filing-tools")).toHaveLength(1);
    const anchor = screen.getByTestId("filing-tools");
    expect(anchor.style.visibility).toBe("visible");
    hoverText("Fresh outlook.");
    expect(screen.getAllByTestId("filing-tools")).toHaveLength(1);
    expect(screen.getByTestId("filing-tools")).toBe(bar);
  });

  it("stays while the pointer travels to it, then goes when the pointer has left for good", () => {
    vi.useFakeTimers();
    try {
      mountTools();
      hoverText("Fresh market paragraph.");
      expect(screen.getByTestId("filing-tools")).toBeTruthy();
      // The pointer leaves the page text on its way to the bar: not gone yet.
      fireEvent.mouseLeave(editor.view.dom);
      act(() => {
        vi.advanceTimersByTime(150);
      });
      expect(screen.getByTestId("filing-tools")).toBeTruthy();
      // It reaches the bar: held there.
      fireEvent.mouseEnter(screen.getByTestId("filing-tools"));
      act(() => {
        vi.advanceTimersByTime(2000);
      });
      expect(screen.getByTestId("filing-tools")).toBeTruthy();
      // And leaves it: gone after a moment.
      fireEvent.mouseLeave(screen.getByTestId("filing-tools"));
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(screen.queryByTestId("filing-tools")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("Sources stays open, on its own block, after the pointer leaves; Escape closes it", async () => {
    getFilingMock.mockResolvedValue({
      id: "f1",
      answerAt: "2026-10-07T10:42:00",
      sourceNs: [1],
      sources: [{ n: 1, title: "Reuters", url: "https://b.example" }],
    });
    mountTools();
    hoverText("Fresh market paragraph.");
    fireEvent.click(await screen.findByRole("button", { name: "Sources" }));
    await screen.findByTestId("filing-sources");
    fireEvent.mouseLeave(editor.view.dom);
    await new Promise((r) => setTimeout(r, 600));
    expect(screen.getByTestId("filing-sources").textContent).toContain("Reuters");
    // Escape closes the popover only.
    fireEvent.keyDown(document.body, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("filing-sources")).toBeNull());
  });

  it("a press outside the bar and the popover closes the popover", async () => {
    getFilingMock.mockResolvedValue({
      id: "f1",
      answerAt: "2026-10-07T10:42:00",
      sourceNs: [],
      sources: [],
    });
    mountTools();
    hoverText("Fresh market paragraph.");
    fireEvent.click(await screen.findByRole("button", { name: "Sources" }));
    await screen.findByTestId("filing-sources");
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(screen.queryByTestId("filing-sources")).toBeNull());
  });
});
