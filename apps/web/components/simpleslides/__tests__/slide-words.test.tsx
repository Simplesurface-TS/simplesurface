// @vitest-environment jsdom

/**
 * Editing on the slide (slide-words.tsx): with the slide's boxes measured, a target over each line of words and an
 * editor opened over the words clicked; typing saves through phase 1's words op after a pause, the slide is drawn
 * again and its boxes asked for again; figures are locked chips in place, charts locked outlines; Tab, Shift+Tab, Enter
 * and Esc; on the slide by default, "Edit as a list" switches to the list on the same words and saves; with no boxes
 * (renderer down), the list.
 */

import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  SLIDES_CHANGE_LINES_DEFAULT,
  type SimpleSlide,
  type SlideBoxes,
  type SlideRunBox,
} from "@simplesurface/shared";

const api = vi.hoisted(() => ({ words: vi.fn(), boxes: vi.fn() }));
vi.mock("@/lib/api-simpleslides", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api-simpleslides")>()),
  apiSlideWords: api.words,
  apiSlideBoxes: api.boxes,
}));

import { SAVE_PAUSE_MS } from "../hand-editor";
import { SlideWords, type WordsMode } from "../slide-words";

const L = SLIDES_CHANGE_LINES_DEFAULT;
const t = (id: keyof typeof L, vars: Record<string, string | number> = {}) =>
  L[id].replace(/\{\{(\w+)\}\}/g, (m, n: string) => (n in vars ? String(vars[n]) : m));

const html = (title: string) =>
  `<section class="ss-slide"><header><h1 class="ss-title">${title}</h1></header><main class="ss-body"><p>Costs fell <span class="fig" data-fig="A1:n2">12%</span> a year.</p><div data-chart="c1"><svg></svg></div></main></section>`;
const SLIDE: SimpleSlide = {
  id: "s_aaaa",
  html: html("Costs keep falling"),
  refs: ["A1:n2"],
  charts: ["c1"],
  env: { title: "Costs keep falling", html: "<p>Costs fell {A1:n2} a year.</p>" },
  row: { title: "Costs", settled: "Costs", sources: ["A1"] },
};

const font: SlideRunBox["font"] = {
  size: 40,
  lineHeight: 48,
  align: "left",
  color: "rgb(11, 22, 33)",
  bg: "rgb(250, 250, 250)",
  family: '"Geist", Arial, sans-serif',
  weight: 600,
  italic: false,
  letterSpacing: 0,
  transform: "none",
};
const boxesFor = (title: string): SlideBoxes => ({
  runs: [
    {
      k: 0,
      title: true,
      segs: [title],
      figs: [],
      box: { x: 64, y: 80, w: 640, h: 48 },
      lines: [{ x: 64, y: 80, w: 640, h: 48 }],
      segLines: [[{ x: 64, y: 80, w: 640, h: 48 }]],
      font,
    },
    {
      k: 1,
      title: false,
      segs: ["Costs fell ", " a year."],
      figs: ["12%"],
      box: { x: 64, y: 200, w: 400, h: 24 },
      lines: [{ x: 64, y: 200, w: 400, h: 24 }],
      segLines: [[{ x: 64, y: 200, w: 100, h: 24 }], [{ x: 220, y: 200, w: 120, h: 24 }]],
      font: { ...font, size: 20, lineHeight: 24, weight: 400, bg: null },
    },
  ],
  figs: [
    {
      k: 1,
      i: 0,
      text: "12%",
      box: { x: 164, y: 200, w: 56, h: 24 },
      lines: [{ x: 164, y: 200, w: 56, h: 24 }],
    },
  ],
  charts: [{ box: { x: 64, y: 300, w: 600, h: 300 } }],
});

/** The viewer's part: the layer over the picture, the slide as the last save drew it, the mode. */
function Harness({ onSaved, start }: { onSaved?: (title: string) => void; start?: SimpleSlide }) {
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  const [slide, setSlide] = useState(start ?? SLIDE);
  const [mode, setMode] = useState<WordsMode>("slide");
  return (
    <div>
      <div ref={setLayer} data-testid="layer" style={{ position: "relative" }} />
      <SlideWords
        documentId="d1"
        slide={slide}
        version={() => 7}
        t={t}
        onSaved={(reply) => {
          const s = reply.deck!.slides[0]!;
          setSlide(s);
          onSaved?.(s.env!.title);
        }}
        refusalText={() => ({ text: "failed", stale: false })}
        onOpenLatest={vi.fn()}
        layer={layer}
        width={1280}
        mode={mode}
        onMode={setMode}
      />
    </div>
  );
}

beforeEach(() => {
  api.words.mockReset();
  api.boxes.mockReset();
  api.boxes.mockImplementation(async () => ({
    slide: "s_aaaa",
    boxes: boxesFor("Costs keep falling"),
  }));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const overlay = () => screen.findByTestId("simpleslides-overlay");

describe("SlideWords: editing on the slide", () => {
  it("lays a target over each line of words, figures locked in place and charts outlined, inside the layer", async () => {
    render(<Harness />);
    const o = await overlay();
    expect(screen.getByTestId("layer").contains(o)).toBe(true);
    const targets = screen.getAllByTestId("simpleslides-target");
    expect(targets.map((b) => b.getAttribute("data-target-run"))).toEqual(["0", "1", "1"]);
    expect(targets[0]!.style.left).toBe("62px");
    expect(targets[0]!.style.width).toBe("644px");
    const fig = screen.getByTestId("simpleslides-fig-lock");
    expect(fig.getAttribute("aria-label")).toBe(`12%: ${L.figure_hint}`);
    expect(fig.textContent).toContain(L.figure_hint);
    expect(fig.querySelector("input, textarea, button")).toBeNull();
    expect(screen.getByTestId("simpleslides-chart-lock").getAttribute("title")).toBe(
      L.chart_locked
    );
    expect(screen.getByTestId("simpleslides-words-bar").textContent).toContain(L.editing_on_slide);
    // The list is not shown while editing on the slide.
    expect(screen.queryByTestId("simpleslides-run")).toBeNull();
  });

  it("clicking words opens a plain-text editor over them in their font and colour; a pause saves, the slide is drawn again and measured again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.words.mockImplementation(async (_id: string, input: { pieces: { now: string[] }[] }) => {
      const title = input.pieces[0]!.now[0]!;
      return {
        version: 8,
        n: null,
        line: "Saved",
        deck: { slides: [{ ...SLIDE, html: html(title), env: { ...SLIDE.env!, title } }] },
      };
    });
    api.boxes
      .mockImplementationOnce(async () => ({
        slide: "s_aaaa",
        boxes: boxesFor("Costs keep falling"),
      }))
      .mockImplementationOnce(async () => ({
        slide: "s_aaaa",
        boxes: boxesFor("Costs fell again"),
      }));
    const saved = vi.fn();
    render(<Harness onSaved={saved} />);
    await overlay();
    fireEvent.click(screen.getAllByTestId("simpleslides-target")[0]!);
    const editor = screen.getByTestId("simpleslides-run-editor");
    expect(editor.style.left).toBe("64px");
    expect(editor.style.top).toBe("80px");
    expect(editor.style.width).toBe("640px");
    expect(editor.style.background).toBe("rgb(250, 250, 250)");
    const box = editor.querySelector("textarea")!;
    expect(document.activeElement).toBe(box);
    expect(box.style.fontSize).toBe("40px");
    expect(box.style.color).toBe("rgb(11, 22, 33)");
    expect(box.style.fontFamily).toContain("var(--ff-display)");
    // Plain text only: markup typed is words, and a line break is a space.
    fireEvent.change(box, { target: { value: "Costs fell\nagain" } });
    expect(api.words).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(SAVE_PAUSE_MS + 10);
    });
    await waitFor(() => expect(saved).toHaveBeenCalledWith("Costs fell again"));
    expect(api.words).toHaveBeenCalledWith("d1", {
      slide: "s_aaaa",
      pieces: [{ k: 0, was: ["Costs keep falling"], now: ["Costs fell again"] }],
      version: 7,
    });
    // Drawn again: its boxes are asked for again, and the editor stays open on the same words.
    await waitFor(() => expect(api.boxes).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId("simpleslides-run-editor").querySelector("textarea")!.value).toBe(
      "Costs fell again"
    );
  });

  it("a run with a figure: a box per stretch of words, the figure a locked chip between them", async () => {
    render(<Harness />);
    await overlay();
    fireEvent.click(screen.getAllByTestId("simpleslides-target")[2]!);
    const editor = screen.getByTestId("simpleslides-run-editor");
    const inputs = editor.querySelectorAll("textarea");
    expect([...inputs].map((i) => i.value)).toEqual(["Costs fell ", " a year."]);
    // The stretch clicked is the one focused.
    expect(document.activeElement).toBe(inputs[1]);
    const chip = editor.querySelector('[data-testid="simpleslides-figure-chip"]')!;
    expect(chip.textContent).toBe("12%");
    expect(chip.getAttribute("title")).toBe(L.figure_ask);
    expect(chip.closest("input")).toBeNull();
  });

  it("Tab goes to the next run, Shift+Tab back; Enter closes; Esc puts the words back", async () => {
    render(<Harness />);
    await overlay();
    fireEvent.click(screen.getAllByTestId("simpleslides-target")[0]!);
    const title = screen.getByTestId("simpleslides-run-editor").querySelector("textarea")!;
    fireEvent.keyDown(title, { key: "Tab" });
    let editor = screen.getByTestId("simpleslides-run-editor");
    expect(editor.getAttribute("data-run")).toBe("1");
    expect(document.activeElement).toBe(editor.querySelectorAll("textarea")[0]);
    // Inside a run, Tab moves between its stretches as usual; from its first, Shift+Tab goes back a run.
    fireEvent.keyDown(editor.querySelectorAll("textarea")[0]!, { key: "Tab", shiftKey: true });
    editor = screen.getByTestId("simpleslides-run-editor");
    expect(editor.getAttribute("data-run")).toBe("0");
    // Esc: typed words go back to what the editor opened on.
    const box = editor.querySelector("textarea")!;
    fireEvent.change(box, { target: { value: "Something else" } });
    fireEvent.keyDown(box, { key: "Escape" });
    expect(screen.queryByTestId("simpleslides-run-editor")).toBeNull();
    fireEvent.click(screen.getAllByTestId("simpleslides-target")[0]!);
    expect(screen.getByTestId("simpleslides-run-editor").querySelector("textarea")!.value).toBe(
      "Costs keep falling"
    );
    fireEvent.keyDown(screen.getByTestId("simpleslides-run-editor").querySelector("textarea")!, {
      key: "Enter",
    });
    expect(screen.queryByTestId("simpleslides-run-editor")).toBeNull();
    // The targets are in the tab order, one stop per run.
    expect(screen.getAllByTestId("simpleslides-target").map((b) => b.tabIndex)).toEqual([0, 0, -1]);
  });

  it("'Edit as list' shows the list on the same words, and back", async () => {
    render(<Harness />);
    await overlay();
    fireEvent.click(screen.getAllByTestId("simpleslides-target")[0]!);
    fireEvent.change(screen.getByTestId("simpleslides-run-editor").querySelector("textarea")!, {
      target: { value: "Typed on the slide" },
    });
    const toggle = screen.getByTestId("simpleslides-words-mode");
    expect(toggle.textContent).toBe(L.edit_as_list);
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle);
    expect(screen.queryByTestId("simpleslides-overlay")).toBeNull();
    const list = screen.getByTestId("simpleslides-hand-editor");
    expect(list.querySelectorAll("input")[0]!.value).toBe("Typed on the slide");
    expect(screen.getByTestId("simpleslides-words-mode").textContent).toBe(L.edit_on_slide);
    fireEvent.click(screen.getByTestId("simpleslides-words-mode"));
    expect(await overlay()).toBeTruthy();
  });

  it("opens on the slide by default: no list, only a small 'Edit as a list' link", async () => {
    render(<Harness />);
    await overlay();
    expect(screen.queryByTestId("simpleslides-hand-editor")).toBeNull();
    expect(screen.queryByTestId("simpleslides-run")).toBeNull();
    const link = screen.getByTestId("simpleslides-words-mode");
    expect(link.textContent).toBe("Edit as a list");
    expect(link.tagName).toBe("BUTTON");
    // Reachable by keyboard, and named by its words for a screen reader.
    expect(link.tabIndex).toBe(0);
  });

  it("words typed on the slide and in the list go in one save", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.words.mockImplementation(async () => ({
      version: 8,
      n: null,
      line: "Saved",
      deck: { slides: [SLIDE] },
    }));
    render(<Harness />);
    await overlay();
    fireEvent.click(screen.getAllByTestId("simpleslides-target")[0]!);
    fireEvent.change(screen.getByTestId("simpleslides-run-editor").querySelector("textarea")!, {
      target: { value: "Typed on the slide" },
    });
    fireEvent.click(screen.getByTestId("simpleslides-words-mode"));
    const inputs = screen.getByTestId("simpleslides-hand-editor").querySelectorAll("input");
    fireEvent.change(inputs[1]!, { target: { value: "Costs dropped " } });
    expect(api.words).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(SAVE_PAUSE_MS + 10);
    });
    await waitFor(() => expect(api.words).toHaveBeenCalledTimes(1));
    expect(api.words).toHaveBeenCalledWith("d1", {
      slide: "s_aaaa",
      pieces: [
        { k: 0, was: ["Costs keep falling"], now: ["Typed on the slide"] },
        { k: 1, was: ["Costs fell ", " a year."], now: ["Costs dropped ", " a year."] },
      ],
      version: 7,
    });
  });

  it("falls back to the list when the slide can't be measured (renderer down), or its boxes don't match the page", async () => {
    api.boxes.mockImplementation(async () => ({ slide: "s_aaaa", boxes: null }));
    render(<Harness />);
    await screen.findByTestId("simpleslides-hand-editor");
    expect(screen.getAllByTestId("simpleslides-run")).toHaveLength(2);
    expect(screen.queryByTestId("simpleslides-overlay")).toBeNull();
    expect(screen.queryByTestId("simpleslides-words-mode")).toBeNull();
    cleanup();
    api.boxes.mockImplementation(async () => ({ slide: "s_aaaa", boxes: boxesFor("Other words") }));
    render(<Harness />);
    await screen.findByTestId("simpleslides-hand-editor");
    expect(screen.queryByTestId("simpleslides-overlay")).toBeNull();
    cleanup();
    api.boxes.mockRejectedValue(new Error("500"));
    render(<Harness />);
    await screen.findByTestId("simpleslides-hand-editor");
  });
});

describe("SlideWords: a title's bold and emphasised words stay drawn so while it is typed (staging walk, 26 Nov)", () => {
  const TITLE = "Storage grew fast while prices fell";
  const marked: SimpleSlide = {
    ...SLIDE,
    html: html("Storage <em>grew fast</em> while <b>prices</b> fell"),
    env: { ...SLIDE.env!, title: "Storage <em>grew fast</em> while <b>prices</b> fell" },
  };
  const open = async (boxes: SlideBoxes) => {
    api.boxes.mockImplementation(async () => ({ slide: "s_aaaa", boxes }));
    render(<Harness start={marked} />);
    await overlay();
    fireEvent.click(screen.getAllByTestId("simpleslides-target")[0]!);
    const editor = screen.getByTestId("simpleslides-run-editor");
    return { editor, box: editor.querySelector("textarea")! };
  };
  const pieces = (editor: HTMLElement) =>
    [...editor.querySelectorAll('[data-testid="simpleslides-run-mirror"] [data-mark]')].map(
      (e) => e.textContent
    );

  it("draws the renderer's marks as measured, under a box whose own words are transparent", async () => {
    const b = boxesFor(TITLE);
    b.runs[0]!.marks = [
      [
        { from: 8, to: 17, weight: 700, italic: false, color: "rgb(200, 80, 0)" },
        { from: 24, to: 30, weight: 800, italic: false, color: "rgb(11, 22, 33)" },
      ],
    ];
    const { editor, box } = await open(b);
    expect(pieces(editor)).toEqual(["grew fast", "prices"]);
    const em = editor.querySelector<HTMLElement>("[data-mark]")!;
    expect(em.style.color).toBe("rgb(200, 80, 0)");
    expect(em.style.getPropertyValue("-webkit-text-stroke")).toMatch(/em currentcolor/i);
    expect(box.style.color).toBe("transparent");
    expect(box.style.caretColor).toBe("rgb(11, 22, 33)");
    // The mirror is the box's words: what is typed is what it draws.
    expect(editor.querySelector('[data-testid="simpleslides-run-mirror"]')!.textContent).toBe(
      TITLE
    );
    expect(
      editor.querySelector('[data-testid="simpleslides-run-mirror"]')!.getAttribute("aria-hidden")
    ).toBe("true");
  });

  it("typing over one word keeps the other marks where they are; a word typed over inside a mark keeps it", async () => {
    const b = boxesFor(TITLE);
    b.runs[0]!.marks = [
      [
        { from: 8, to: 17, weight: 700, italic: false, color: "rgb(200, 80, 0)" },
        { from: 24, to: 30, weight: 800, italic: false, color: "rgb(11, 22, 33)" },
      ],
    ];
    const { editor, box } = await open(b);
    fireEvent.change(box, { target: { value: "Capacity grew fast while prices fell" } });
    expect(pieces(editor)).toEqual(["grew fast", "prices"]);
    fireEvent.change(box, { target: { value: "Capacity grew quickly while prices fell" } });
    expect(pieces(editor)).toEqual(["grew quickly", "prices"]);
    expect(editor.querySelector('[data-testid="simpleslides-run-mirror"]')!.textContent).toBe(
      "Capacity grew quickly while prices fell"
    );
  });

  it("with a renderer from before marks, the page's own tags stand in", async () => {
    const { editor } = await open(boxesFor(TITLE));
    expect(pieces(editor)).toEqual(["grew fast", "prices"]);
  });

  it("a title with no marks is a plain box, its words in their own colour", async () => {
    api.boxes.mockImplementation(async () => ({
      slide: "s_aaaa",
      boxes: boxesFor("Costs keep falling"),
    }));
    render(<Harness />);
    await overlay();
    fireEvent.click(screen.getAllByTestId("simpleslides-target")[0]!);
    const editor = screen.getByTestId("simpleslides-run-editor");
    expect(editor.querySelector('[data-testid="simpleslides-run-mirror"]')).toBeNull();
    expect(editor.querySelector("textarea")!.style.color).toBe("rgb(11, 22, 33)");
  });
});
