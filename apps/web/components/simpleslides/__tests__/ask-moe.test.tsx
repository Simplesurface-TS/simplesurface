// @vitest-environment jsdom

/**
 * 3.5.12, select a slide (or something on it) and ask Moe: "Ask Moe" under the deck puts the slide shown into Moe's
 * message box as a card whose place is that slide (its number as the deck shows it, its id, the part clicked); a click
 * on a slide points Moe at it (the chip above the message box), and the pointer follows the slide shown.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { SimpleDeck, SlideBoxes, SlideRunBox } from "@simplesurface/shared";
import { SlideOverlay } from "../slide-overlay";
import { useWorkspaceStore } from "@/lib/workspace-store";
import {
  askMoeAboutSlide,
  pointMoeAtSlide,
  slideQuote,
  slideSelectionToSend,
  slideWords,
} from "../ask-moe";
import { slidePlaceLabel } from "../slide-place";

const api = vi.hoisted(() => ({
  apiReadDeck: vi.fn(),
  apiEndSpell: vi.fn(),
  apiSlideBoxes: vi.fn(
    (_d: string, _s: string): Promise<unknown> => Promise.resolve({ slide: "", boxes: null })
  ),
}));
vi.mock("@/lib/api-simpleslides", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api-simpleslides")>()),
  ...api,
}));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  apiFetch: vi.fn(() => Promise.reject(new Error("offline"))),
}));
vi.mock("@/lib/collab/use-collab", () => ({
  useCollabEnabled: () => false,
  useCollab: () => null,
}));
vi.mock("@/lib/collab/people", () => ({
  useMyCollab: () => ({ workspaceId: "ws-1", team: false, role: "owner", wsPays: true }),
}));
vi.mock("@/lib/collab/leases", () => ({
  useWorkspaceLeases: () => null,
  leaseOf: () => null,
  useLeaseStore: () => ({ checkOut: vi.fn() }),
  clockOf: () => "10:00",
}));

import { SimpleSlidesViewer } from "../simpleslides-viewer";

const DECK_ID = "00000000-0000-4000-8000-00000000d0c1";

const page = (id: string, words: string) => ({
  id,
  html: `<section class="ss-slide"><header><h1 class="ss-title">${words}</h1></header><main class="ss-body"><p data-part="b1">Costs fell <span class="fig" data-fig="A1:n2">12%</span> a year.</p></main></section>`,
  refs: ["A1:n2"],
  charts: [],
  env: { title: words, html: "<p>Costs fell {A1:n2} a year.</p>" },
  row: { title: words, settled: words, sources: ["A1"] },
});

const DECK: SimpleDeck = {
  kind: "simpleslides",
  v: 2,
  theme: "classic",
  title: "Pods",
  css: "",
  kit: { sha: "a".repeat(64) },
  slides: [
    {
      id: "s_cover",
      html: '<section class="ss-slide"><h1 class="ss-title">Pods</h1></section>',
      refs: [],
      charts: [],
      cover: { sentence: null, date: "17 November 2026" },
    },
    page("s_aaaa", "Market grows"),
    page("s_bbbb", "Prices fall"),
  ],
};

const store = () => useWorkspaceStore.getState();

beforeEach(() => {
  for (const f of Object.values(api)) f.mockReset();
  api.apiEndSpell.mockResolvedValue({ n: null });
  api.apiSlideBoxes.mockResolvedValue({ slide: "", boxes: null });
});
afterEach(() => {
  cleanup();
  store().setPendingMoeQuote(null);
  store().setMoeDocSelection(null);
});

describe("a slide as a quote for Moe", () => {
  it("takes the slide's title as its words and names the deck, the slide's number and id", () => {
    const q = slideQuote({ documentId: DECK_ID, deckName: "Pods", slide: DECK.slides[1]!, n: 2 });
    expect(q).toEqual({
      text: "Market grows",
      place: {
        documentId: DECK_ID,
        kind: "simpleslides",
        name: "Pods",
        paragraphs: [],
        slide: { n: 2, id: "s_aaaa" },
      },
    });
    expect(slideWords("<p>No   title here</p>")).toBe("No title here");
    // A figure's source number is not part of its words: "USD 207", never "USD 2072".
    expect(
      slideWords(
        '<h1 class="ss-title">Costs fall to <span class="fig">USD 207<sup class="ss-cite">2</sup></span>/kWh</h1>'
      )
    ).toBe("Costs fall to USD 207/kWh");
    expect(slideWords('<p><span class="fig">150<sup class="ss-cite">1</sup></span> GW</p>')).toBe(
      "150 GW"
    );
  });

  it("names the part clicked with its own words", () => {
    const q = slideQuote({
      documentId: DECK_ID,
      deckName: "Pods",
      slide: DECK.slides[1]!,
      n: 2,
      part: { kind: "figure", ref: "12%" },
      text: "12%",
    });
    expect(q.text).toBe("12%");
    expect(q.place.slide).toEqual({ n: 2, id: "s_aaaa", part: { kind: "figure", ref: "12%" } });
    expect(slidePlaceLabel(q.place)).toBe("Pods, slide 2 (figure)");
  });

  it("Ask Moe puts the card in Moe's message box and drops the deck's chip", () => {
    pointMoeAtSlide({ documentId: DECK_ID, deckName: "Pods", slide: DECK.slides[1]!, n: 2 });
    askMoeAboutSlide({ documentId: DECK_ID, deckName: "Pods", slide: DECK.slides[2]!, n: 3 });
    expect(store().pendingMoeQuote?.place?.slide).toEqual({ n: 3, id: "s_bbbb" });
    expect(store().moeDocSelection).toBeNull();
  });

  it("goes with the next message only from the deck open beside the chat, once a turn", () => {
    const selection = slideQuote({
      documentId: DECK_ID,
      deckName: "Pods",
      slide: DECK.slides[1]!,
      n: 2,
    });
    const base = { selection, activeDocumentId: DECK_ID, docPanelOpen: true, quotes: [] };
    expect(slideSelectionToSend(base)).toBe(selection);
    expect(slideSelectionToSend({ ...base, docPanelOpen: false })).toBeNull();
    expect(slideSelectionToSend({ ...base, activeDocumentId: "other" })).toBeNull();
    expect(
      slideSelectionToSend({ ...base, quotes: [{ place: { kind: "simpleslides" } }] })
    ).toBeNull();
  });
});

describe("a part of the slide clicked (the overlay)", () => {
  const font: SlideRunBox["font"] = {
    size: 40,
    lineHeight: 48,
    align: "left",
    color: "rgb(11, 22, 33)",
    bg: null,
    family: "Arial, sans-serif",
    weight: 600,
    italic: false,
    letterSpacing: 0,
    transform: "none",
  };
  const rect = (y: number) => ({ x: 64, y, w: 400, h: 40 });
  const boxes: SlideBoxes = {
    runs: [
      {
        k: 0,
        title: true,
        segs: ["Market grows"],
        figs: [],
        box: rect(80),
        lines: [rect(80)],
        segLines: [[rect(80)]],
        font,
      },
      {
        k: 1,
        title: false,
        segs: ["Costs fell ", " a year."],
        figs: ["12%"],
        box: rect(200),
        lines: [rect(200)],
        segLines: [[rect(200)], [rect(200)]],
        font,
      },
    ],
    figs: [{ k: 1, i: 0, text: "12%", box: rect(200), lines: [rect(200)] }],
    charts: [{ box: rect(300) }],
  };
  const words = {
    wordsOf: (k: number) => boxes.runs[k]?.segs,
    type: vi.fn(),
    setRun: vi.fn(),
  };

  it("names the title, the words, a figure as drawn, a chart", () => {
    const onPart = vi.fn();
    render(
      <SlideOverlay
        boxes={boxes}
        words={words as never}
        typed={[]}
        width={1280}
        t={(id: string) => id}
        onPart={onPart}
      />
    );
    const target = (k: string) =>
      screen.getAllByTestId("simpleslides-target").find((b) => b.dataset.targetRun === k)!;
    fireEvent.click(target("0"));
    expect(onPart).toHaveBeenLastCalledWith({ part: { kind: "title" }, text: "Market grows" });
    fireEvent.click(target("1"));
    expect(onPart).toHaveBeenLastCalledWith({
      part: { kind: "words" },
      text: "Costs fell 12% a year.",
    });
    fireEvent.click(screen.getByTestId("simpleslides-fig-lock"));
    expect(onPart).toHaveBeenLastCalledWith({ part: { kind: "figure", ref: "12%" }, text: "12%" });
    fireEvent.click(screen.getByTestId("simpleslides-chart-lock"));
    expect(onPart).toHaveBeenLastCalledWith({ part: { kind: "chart" } });
  });
});

describe("the deck viewer", () => {
  const open = async () => {
    api.apiReadDeck.mockResolvedValue({ version: 7, deck: DECK, max: 12, pictures: false });
    render(<SimpleSlidesViewer fileId={DECK_ID} fileName="Pods" workspaceId="ws-1" />);
    return screen.findByTestId("simpleslides-viewer");
  };

  it("Ask Moe under the deck quotes the slide shown, by its number as the deck shows it", async () => {
    await open();
    fireEvent.click(screen.getAllByTestId("simpleslides-thumb")[2]!);
    fireEvent.click(screen.getByTestId("simpleslides-ask-moe"));
    const q = store().pendingMoeQuote!;
    expect(q.text).toBe("Prices fall");
    expect(q.place).toMatchObject({
      kind: "simpleslides",
      documentId: DECK_ID,
      name: "Pods",
      slide: { n: 3, id: "s_bbbb" },
    });
  });

  it("a slide clicked points Moe at it, and the pointer follows the slide shown", async () => {
    const viewer = await open();
    expect(store().moeDocSelection).toBeNull();
    fireEvent.click(screen.getAllByTestId("simpleslides-thumb")[1]!);
    expect(store().moeDocSelection?.place?.slide).toEqual({ n: 2, id: "s_aaaa" });
    fireEvent.keyDown(viewer, { key: "ArrowRight" });
    await waitFor(() =>
      expect(store().moeDocSelection?.place?.slide).toEqual({ n: 3, id: "s_bbbb" })
    );
    // The chip's ×: the deck points at nothing until the next click.
    act(() => store().setMoeDocSelection(null));
    fireEvent.keyDown(viewer, { key: "ArrowLeft" });
    expect(store().moeDocSelection).toBeNull();
  });

  it("points at nothing once the deck is closed", async () => {
    await open();
    fireEvent.click(screen.getAllByTestId("simpleslides-thumb")[1]!);
    expect(store().moeDocSelection).not.toBeNull();
    cleanup();
    expect(store().moeDocSelection).toBeNull();
  });
});
