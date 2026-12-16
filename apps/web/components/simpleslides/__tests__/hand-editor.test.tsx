// @vitest-environment jsdom

/**
 * Words typed by hand (hand-editor.tsx, fallback (b)): one plain box per stretch of words in reading order, figures as
 * locked chips between them, never typeable. A pause saves the runs typed into as {k, was, now} at the version read;
 * a check-in saves first; a refusal keeps the typed words and says why (stale: "Open the latest"); a figure typed by
 * hand is marked "typed by hand, no source" here only; a slide drawn smaller says so.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SLIDES_CHANGE_LINES_DEFAULT, type SimpleSlide } from "@simplesurface/shared";

const words = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api-simpleslides", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api-simpleslides")>()),
  apiSlideWords: words,
}));

import { HandEditor, SAVE_PAUSE_MS } from "../hand-editor";
import { runBeforeCheckIn } from "@/lib/collab/checkout-kind";

const L = SLIDES_CHANGE_LINES_DEFAULT;
const t = (id: keyof typeof L, vars: Record<string, string | number> = {}) =>
  L[id].replace(/\{\{(\w+)\}\}/g, (m, n: string) => (n in vars ? String(vars[n]) : m));

const SLIDE: SimpleSlide = {
  id: "s_aaaa",
  html: '<section class="ss-slide"><header><h1 class="ss-title">Costs keep falling</h1></header><main class="ss-body"><p data-part="b1">Costs fell <span class="fig" data-fig="A1:n2">12%</span> a year.</p><div data-chart="c1"><svg></svg></div></main></section>',
  refs: ["A1:n2"],
  charts: ["c1"],
  env: { title: "Costs keep falling", html: "<p>Costs fell {A1:n2} a year.</p>" },
  row: { title: "Costs", settled: "Costs", sources: ["A1"] },
};

const mount = (slide: SimpleSlide = SLIDE, onSaved = vi.fn()) => {
  render(
    <HandEditor
      documentId="d1"
      slide={slide}
      version={() => 7}
      t={t}
      onSaved={onSaved}
      refusalText={(err) => {
        const b = (err as { body?: { line?: string; message?: string } }).body;
        return { text: b?.message ?? "failed", stale: b?.line === "stale" };
      }}
      onOpenLatest={vi.fn()}
    />
  );
  return onSaved;
};

beforeEach(() => words.mockReset());
afterEach(cleanup);

describe("HandEditor", () => {
  it("one box per stretch of words; the figure a locked chip between them; the chart a locked row", () => {
    mount();
    const runs = screen.getAllByTestId("simpleslides-run");
    expect(runs).toHaveLength(2);
    const boxes = runs[1]!.querySelectorAll("input");
    expect([...boxes].map((b) => b.value)).toEqual(["Costs fell ", " a year."]);
    const chip = screen.getByTestId("simpleslides-figure-chip");
    expect(chip.textContent).toBe("12%");
    expect(chip.querySelector("input")).toBeNull();
    expect(chip.getAttribute("title")).toBe(L.figure_locked);
    expect(screen.getByTestId("simpleslides-chart-locked").textContent).toContain(L.chart_locked);
  });

  it("a pause saves the run typed into, as drawn and as typed, at the version read", async () => {
    const onSaved = mount();
    words.mockResolvedValue({
      version: 8,
      n: null,
      line: "Saved",
      deck: null,
      typed: [],
      long: true,
    });
    const [first] = screen.getAllByTestId("simpleslides-run")[1]!.querySelectorAll("input");
    fireEvent.change(first!, { target: { value: "Unit costs fell " } });
    expect(words).not.toHaveBeenCalled();
    await waitFor(() => expect(words).toHaveBeenCalledTimes(1), { timeout: SAVE_PAUSE_MS + 2000 });
    expect(words).toHaveBeenCalledWith("d1", {
      slide: "s_aaaa",
      pieces: [{ k: 1, was: ["Costs fell ", " a year."], now: ["Unit costs fell ", " a year."] }],
      version: 7,
    });
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(screen.getByTestId("simpleslides-save-status").textContent).toBe(L.saved);
    expect(screen.getByTestId("simpleslides-long").textContent).toBe(L.long);
  });

  it("a check-in saves what waits first (the bar runs it), without waiting for the pause", async () => {
    mount();
    words.mockResolvedValue({ version: 8, n: null, line: "Saved", deck: null });
    fireEvent.change(screen.getAllByTestId("simpleslides-run")[0]!.querySelector("input")!, {
      target: { value: "Costs keep falling fast" },
    });
    await act(() => runBeforeCheckIn("d1"));
    expect(words).toHaveBeenCalledTimes(1);
    expect(words.mock.calls[0]![1].pieces).toEqual([
      { k: 0, was: ["Costs keep falling"], now: ["Costs keep falling fast"] },
    ]);
  });

  it("refused as stale: the calm line, Open the latest, and the typed words stay in their box", async () => {
    mount();
    words
      .mockRejectedValueOnce({ status: 409, body: { line: "stale", message: L.stale } })
      .mockResolvedValue({ version: 8, n: null, line: "Saved", deck: null });
    const box = screen.getAllByTestId("simpleslides-run")[0]!.querySelector("input")!;
    fireEvent.change(box, { target: { value: "My new title" } });
    await act(() => runBeforeCheckIn("d1"));
    expect(screen.getByTestId("simpleslides-save-refused").textContent).toContain(L.stale);
    expect(screen.getByText(L.open_latest)).toBeTruthy();
    expect(box.value).toBe("My new title");
  });

  it("a line typed empty is refused with its line (Try again), the words kept", async () => {
    mount();
    words
      .mockRejectedValueOnce({ status: 409, body: { line: "words_empty", message: L.words_empty } })
      .mockResolvedValue({ version: 8, n: null, line: "Saved", deck: null });
    const box = screen.getAllByTestId("simpleslides-run")[0]!.querySelector("input")!;
    fireEvent.change(box, { target: { value: "" } });
    await act(() => runBeforeCheckIn("d1"));
    expect(screen.getByTestId("simpleslides-save-refused").textContent).toContain(L.words_empty);
    expect(screen.getByText(L.try_again)).toBeTruthy();
  });

  it("a figure typed by hand is marked here, typed by hand, no source", () => {
    mount({ ...SLIDE, typed: ["40%", "12 GW"] });
    expect(screen.getByTestId("simpleslides-typed").textContent).toBe(
      "Typed by hand, no source: 40%, 12 GW"
    );
  });

  it("a pasted line break never reaches the server: one box holds one run of words", async () => {
    mount();
    words.mockResolvedValue({ version: 8, n: null, line: "Saved", deck: null });
    fireEvent.change(screen.getAllByTestId("simpleslides-run")[0]!.querySelector("input")!, {
      target: { value: "Two\nlines" },
    });
    await act(() => runBeforeCheckIn("d1"));
    expect(words.mock.calls[0]![1].pieces[0].now[0]).not.toContain("\n");
  });
});
