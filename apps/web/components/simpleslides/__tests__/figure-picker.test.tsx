// @vitest-environment jsdom

/**
 * 3.5.13: a figure is changed by hand only by picking another sourced figure. Clicking a figure while editing (on the
 * slide, or its chip in the list) opens the picker with the slide's own sources' figures; picking one sends the swap
 * (PATCH op "figure": the figure's ref and place, the chosen ref, the version) and the deck the reply holds is shown,
 * with code's line. Esc closes it with nothing sent; a refusal is said in the picker; a worked-out figure lists none.
 */

import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  SLIDES_CHANGE_LINES_DEFAULT,
  type SimpleSlide,
  type SlideBoxes,
  type SlideRunBox,
} from "@simplesurface/shared";

const api = vi.hoisted(() => ({
  words: vi.fn(),
  boxes: vi.fn(),
  figures: vi.fn(),
  figure: vi.fn(),
}));
vi.mock("@/lib/api-simpleslides", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api-simpleslides")>()),
  apiSlideWords: api.words,
  apiSlideBoxes: api.boxes,
  apiSlideFigureChoices: api.figures,
  apiSlideFigure: api.figure,
}));

import { SlideWords, type WordsMode } from "../slide-words";
import { figurePlaces } from "../words";

const L = SLIDES_CHANGE_LINES_DEFAULT;
const t = (id: keyof typeof L, vars: Record<string, string | number> = {}) =>
  L[id].replace(/\{\{(\w+)\}\}/g, (m, n: string) => (n in vars ? String(vars[n]) : m));

// The same figure twice in the body, then another: the second 12% is the one clicked.
const page = (a: string, b: string) =>
  `<section class="ss-slide"><header><h1 class="ss-title">Costs keep falling</h1></header><main class="ss-body"><p>Costs fell <span class="fig" data-fig="A1:n2" data-src="A1">12%</span> a year.</p><p>Again <span class="fig" data-fig="A1:n2" data-src="A1">${a}</span> then <span class="fig" data-fig="${b}" data-src="A1">5%</span>.</p></main></section>`;
const SLIDE: SimpleSlide = {
  id: "s_aaaa",
  html: page("12%", "A1:n4"),
  refs: ["A1:n2", "A1:n4"],
  charts: [],
  env: {
    title: "Costs keep falling",
    html: "<p>Costs fell {A1:n2} a year.</p><p>Again {A1:n2} then {A1:n4}.</p>",
  },
  row: { title: "Costs", settled: "Costs", sources: ["A1"] },
};

const font: SlideRunBox["font"] = {
  size: 20,
  lineHeight: 24,
  align: "left",
  color: "rgb(11, 22, 33)",
  bg: null,
  family: '"Geist", Arial, sans-serif',
  weight: 400,
  italic: false,
  letterSpacing: 0,
  transform: "none",
};
const run = (k: number, segs: string[], figs: string[], y: number) => ({
  k,
  title: k === 0,
  segs,
  figs,
  box: { x: 64, y, w: 400, h: 24 },
  lines: [{ x: 64, y, w: 400, h: 24 }],
  segLines: segs.map(() => [{ x: 64, y, w: 80, h: 24 }]),
  font,
});
const BOXES: SlideBoxes = {
  runs: [
    run(0, ["Costs keep falling"], [], 80),
    run(1, ["Costs fell ", " a year."], ["12%"], 200),
    run(2, ["Again ", " then ", "."], ["12%", "5%"], 240),
  ],
  figs: [
    { k: 1, i: 0, text: "12%", box: { x: 164, y: 200, w: 40, h: 24 }, lines: [] },
    { k: 2, i: 0, text: "12%", box: { x: 130, y: 240, w: 40, h: 24 }, lines: [] },
    { k: 2, i: 1, text: "5%", box: { x: 230, y: 240, w: 40, h: 24 }, lines: [] },
  ].map((f) => ({ ...f, lines: [f.box] })),
  charts: [],
};

function Harness({ start = SLIDE }: { start?: SimpleSlide }) {
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  const [slide, setSlide] = useState(start);
  const [mode, setMode] = useState<WordsMode>("slide");
  return (
    <div>
      <div ref={setLayer} data-testid="layer" style={{ position: "relative" }} />
      <SlideWords
        documentId="d1"
        slide={slide}
        version={() => 7}
        t={t}
        onSaved={(reply) => setSlide(reply.deck!.slides[0]!)}
        refusalText={(err) => ({ text: (err as Error).message, stale: false })}
        onOpenLatest={vi.fn()}
        layer={layer}
        width={1280}
        mode={mode}
        onMode={setMode}
      />
    </div>
  );
}

const CHOICES = [
  {
    ref: "A1:n7",
    written: "15%",
    what: "Costs fell 15% in 2024",
    period: "2024",
    source: "IEA Battery Report",
    same: true,
  },
  {
    ref: "A1:n9",
    written: "USD 52",
    what: "Pack cost reached USD 52/kWh",
    period: null,
    source: "IEA Battery Report",
    same: false,
  },
];

beforeEach(() => {
  api.boxes.mockResolvedValue({ slide: SLIDE.id, boxes: BOXES });
  api.figures.mockResolvedValue({ slide: SLIDE.id, ref: "A1:n2", choices: CHOICES });
  api.figure.mockResolvedValue({
    version: 8,
    n: 4,
    line: "Slide 2: figure changed to 15% (IEA Battery Report).",
    slide: SLIDE.id,
    deck: {
      kind: "simpleslides",
      v: 2,
      theme: "classic",
      title: "Deck",
      css: "",
      slides: [{ ...SLIDE, html: page("15%", "A1:n4") }],
    },
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("figurePlaces", () => {
  it("names each drawn figure by its ref and its place among that ref's figures", () => {
    expect(figurePlaces(SLIDE.html)).toEqual([
      { k: 1, i: 0, ref: "A1:n2", nth: 0 },
      { k: 2, i: 0, ref: "A1:n2", nth: 1 },
      { k: 2, i: 1, ref: "A1:n4", nth: 0 },
    ]);
  });
});

describe("pick another sourced figure (3.5.13)", () => {
  it("a figure on the slide opens the slide's sourced figures; picking one sends the swap and shows the new deck", async () => {
    render(<Harness />);
    const locks = await screen.findAllByTestId("simpleslides-fig-lock");
    expect(locks).toHaveLength(3);
    expect(locks[1]!.tagName).toBe("BUTTON");
    expect(locks[1]!.getAttribute("aria-label")).toBe(`12%: ${L.figure_hint}`);
    fireEvent.click(locks[1]!);

    const picker = await screen.findByTestId("simpleslides-figure-picker");
    expect(picker.getAttribute("role")).toBe("dialog");
    expect(api.figures).toHaveBeenCalledWith("d1", SLIDE.id, "A1:n2");
    const choices = await screen.findAllByTestId("simpleslides-figure-choice");
    expect(choices.map((c) => c.getAttribute("data-ref"))).toEqual(["A1:n7", "A1:n9"]);
    expect(choices[0]!.textContent).toContain("IEA Battery Report");
    expect(choices[0]!.textContent).toContain("Costs fell 15% in 2024");

    fireEvent.click(choices[0]!);
    await waitFor(() =>
      expect(api.figure).toHaveBeenCalledWith("d1", {
        slide: SLIDE.id,
        from: "A1:n2",
        nth: 1,
        to: "A1:n7",
        version: 7,
      })
    );
    // Nothing was typed, so no words were saved first.
    expect(api.words).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByTestId("simpleslides-figure-picker")).toBeNull());
    expect(screen.getByTestId("simpleslides-figure-line").textContent).toBe(
      "Slide 2: figure changed to 15% (IEA Battery Report)."
    );
  });

  it("Esc closes the picker with nothing sent", async () => {
    render(<Harness />);
    fireEvent.click((await screen.findAllByTestId("simpleslides-fig-lock"))[0]!);
    const picker = await screen.findByTestId("simpleslides-figure-picker");
    await screen.findAllByTestId("simpleslides-figure-choice");
    fireEvent.keyDown(picker, { key: "Escape" });
    expect(screen.queryByTestId("simpleslides-figure-picker")).toBeNull();
    expect(api.figure).not.toHaveBeenCalled();
  });

  it("a refusal is said in the picker, the slide unchanged", async () => {
    api.figure.mockRejectedValueOnce(new Error(L.figure_unsourced));
    render(<Harness />);
    fireEvent.click((await screen.findAllByTestId("simpleslides-fig-lock"))[2]!);
    fireEvent.click((await screen.findAllByTestId("simpleslides-figure-choice"))[1]!);
    expect((await screen.findByTestId("simpleslides-figure-refused")).textContent).toBe(
      L.figure_unsourced
    );
    expect(api.figure).toHaveBeenCalledWith(
      "d1",
      expect.objectContaining({ from: "A1:n4", nth: 0 })
    );
    expect(screen.getByTestId("simpleslides-figure-picker")).toBeTruthy();
  });

  it("the list's figure chip opens the same picker", async () => {
    api.boxes.mockResolvedValue({ slide: SLIDE.id, boxes: null });
    render(<Harness />);
    const chips = await screen.findAllByTestId("simpleslides-figure-chip");
    expect(chips[0]!.tagName).toBe("BUTTON");
    fireEvent.click(chips[2]!);
    await screen.findByTestId("simpleslides-figure-picker");
    expect(api.figures).toHaveBeenCalledWith("d1", SLIDE.id, "A1:n4");
  });

  it("a worked-out figure lists nothing and says it is Moe's to change", async () => {
    render(<Harness start={{ ...SLIDE, html: page("12%", "cagr A1:n2 A1:n4") }} />);
    fireEvent.click((await screen.findAllByTestId("simpleslides-fig-lock"))[2]!);
    expect((await screen.findByTestId("simpleslides-figure-worked")).textContent).toBe(
      L.figure_worked
    );
    expect(api.figures).not.toHaveBeenCalled();
  });
});
