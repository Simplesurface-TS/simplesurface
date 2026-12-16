/**
 * 3.5.12 (23 Nov graded walk): hide a slide, and switch the deck's look. Both are code-only changes on a v2 deck, drawn
 * again by rebuildDeck with no model call, on the first real deck's pages (fixtures/battery-2026-11-15.ts).
 *   - A hidden slide stays in the deck, drawn, and reads back from its bytes; the deck as shown (shared shownDeck) is
 *     exactly the deck with that slide removed: page marks, the cover's counts and the Sources list are the shown
 *     pages'. Showing it again gives back the deck as it was.
 *   - Present (web), the PDF, the PPTX and a share link (its pages and its copy) leave a hidden slide out.
 *   - A new look is a new kit under its own name; every page is drawn again from what was written, so its words, figures
 *     and sources are the same.
 */
import { describe, expect, it, vi } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { PDFDocument } from "pdf-lib";
import {
  readSimpleDeck,
  shownDeck,
  simpleDeckEditable,
  simpleDeckPages,
  type SimpleDeck,
} from "@simplesurface/shared";
import { applyHide, applyLook, applySlideOp, kitBytes, readKit, rebuildDeck } from "../deck.js";
import { deckPdf, type DeckPdfOptions } from "../export-pdf.js";
import { deckPptx, type DeckPptxOptions } from "../export-pptx.js";
import { deckForCopy, publicDeck } from "../../lib/document-shares/deck-share.js";
import { kitForCopy } from "../share-kit.js";
import { DEFAULT_LOOK, slideLooks } from "../../slide-maker/theme.js";
import { batteryWritten, KIT } from "./fixtures/deck-v2.js";

/** What a stored deck is: its bytes, read back as any reader reads them. */
const stored = (d: SimpleDeck) => readSimpleDeck(JSON.parse(JSON.stringify(d)))!;

/** The battery deck ending on a Sources slide, as the maker now keeps it, drawn. */
function drawnDeck(): SimpleDeck {
  const w = batteryWritten();
  return rebuildDeck(
    {
      ...w,
      slides: [...w.slides, { id: "s_sources0", html: "", refs: [], charts: [], end: "sources" }],
    },
    KIT
  ).deck;
}

/** The deck with `id` hidden, drawn. */
function hiding(deck: SimpleDeck, id: string): SimpleDeck {
  const h = applyHide(deck, id, true);
  if ("refused" in h) throw new Error(h.refused);
  return rebuildDeck(h.deck, KIT).deck;
}

const pad = (n: number) => String(n).padStart(2, "0");

describe("hide a slide (3.5.12)", () => {
  it("the deck as shown is exactly the deck with the slide removed; the hidden slide stays, drawn, and reads back", () => {
    const first = drawnDeck();
    const target = simpleDeckPages(first)[1]!.id;
    const hidden = hiding(first, target);
    const removed = applySlideOp(first, { op: "delete", slide: target });
    if ("refused" in removed) throw new Error(removed.refused);
    const without = rebuildDeck(removed.deck, KIT).deck;

    // Every slide shown is drawn as in the deck without it: page marks, the cover's count, the Sources list.
    const shown = shownDeck(hidden);
    expect(shown.slides.map((s) => s.id)).toEqual(without.slides.map((s) => s.id));
    for (const [k, s] of shown.slides.entries()) expect(s.html, s.id).toBe(without.slides[k]!.html);
    // The cover says the Sources page apart (staging, 23 Nov: "10 slides + 1 source page"), as deck.test.ts does.
    expect(shown.slides[0]!.html).toContain(
      `${without.slides.length - 1} slides + 1 source page, every figure traced to its source`
    );

    // The hidden slide is still in the deck, still drawn from its written form, with the place it would take.
    const h = hidden.slides.find((s) => s.id === target)!;
    expect(h.hidden).toBe(true);
    expect(h.env).toEqual(first.slides.find((s) => s.id === target)!.env);
    expect(h.html).toContain(`<span class="ss-n">${pad(3)}</span>`);
    expect(hidden.slides).toHaveLength(first.slides.length);
    expect(simpleDeckEditable(hidden)).toBe(true);

    // It reads back from its bytes, and a stored deck draws again exactly as stored.
    const back = stored(hidden);
    expect(back.slides.find((s) => s.id === target)!.hidden).toBe(true);
    expect(JSON.stringify(rebuildDeck(back, KIT).deck)).toBe(JSON.stringify(hidden));
  });

  it("showing it again gives back the deck as it was, every page", () => {
    const first = drawnDeck();
    const target = simpleDeckPages(first)[2]!.id;
    const shownAgain = applyHide(hiding(first, target), target, false);
    if ("refused" in shownAgain) throw new Error(shownAgain.refused);
    expect(JSON.stringify(rebuildDeck(shownAgain.deck, KIT).deck)).toBe(JSON.stringify(first));
  });

  it("page marks count the shown pages only; a hidden slide's sources leave the Sources list", () => {
    const first = drawnDeck();
    const pages = simpleDeckPages(first);
    const hidden = hiding(first, pages[0]!.id);
    const shown = shownDeck(hidden);
    const total = pad(shown.slides.length);
    for (const [k, s] of shown.slides.slice(1).entries())
      expect(s.html).toContain(`<div class="ss-page">${pad(k + 2)} / ${total}</div>`);
    // The Sources page lists no more sources than before, and never one only the hidden page cited.
    const count = (d: SimpleDeck) =>
      (d.slides.at(-1)!.html.match(/<li class="ss-ref">/g) ?? []).length;
    expect(count(hidden)).toBeLessThanOrEqual(count(first));
  });

  it("refuses the cover, a Sources page, a slide it does not have, the last page shown, and a slide already so", () => {
    const first = drawnDeck();
    const pages = simpleDeckPages(first);
    expect(applyHide(first, first.slides[0]!.id, true)).toEqual({ refused: "cover" });
    expect(applyHide(first, "s_sources0", true)).toEqual({ refused: "sources_slide" });
    expect(applyHide(first, "s_nope", true)).toEqual({ refused: "not_found" });
    expect(applyHide(first, pages[0]!.id, false)).toEqual({ refused: "stale" });
    let d = first;
    for (const p of pages.slice(0, -1)) d = hiding(d, p.id);
    expect(applyHide(d, pages.at(-1)!.id, true)).toEqual({ refused: "last_shown" });
    expect(applyHide(d, pages[0]!.id, true)).toEqual({ refused: "stale" });
  });

  it("a copy of a hidden slide stays hidden; moving it keeps it hidden", () => {
    const first = drawnDeck();
    const target = simpleDeckPages(first)[1]!.id;
    const hidden = hiding(first, target);
    const copied = applySlideOp(hidden, { op: "duplicate", slide: target });
    if ("refused" in copied) throw new Error(copied.refused);
    const drawn = rebuildDeck(copied.deck, KIT).deck;
    expect(drawn.slides.find((s) => s.id === copied.slide)!.hidden).toBe(true);
    const moved = applySlideOp(drawn, { op: "move", slide: target, to: 2 });
    if ("refused" in moved) throw new Error(moved.refused);
    expect(rebuildDeck(moved.deck, KIT).deck.slides[1]!.hidden).toBe(true);
  });
});

describe("a hidden slide is skipped in the PDF, the PPTX and a share link", () => {
  const deck = () => {
    const first = drawnDeck();
    const target = simpleDeckPages(first)[1]!;
    return { deck: hiding(first, target.id), target };
  };

  it("PDF: only the slides shown are printed", async () => {
    const { deck: d, target } = deck();
    const sent: { slides: { html: string }[] }[] = [];
    const print = vi.fn(async (x: { css: string; slides: { html: string }[] }) => {
      sent.push(x);
      return Promise.all(
        x.slides.map(async () => {
          const one = await PDFDocument.create();
          one.addPage([960, 540]);
          return Buffer.from(await one.save());
        })
      );
    }) as unknown as NonNullable<DeckPdfOptions["print"]>;
    const pdf = await deckPdf(d, { print });
    expect(pdf).not.toBeNull();
    expect((await PDFDocument.load(pdf!)).getPageCount()).toBe(d.slides.length - 1);
    const hiddenHtml = d.slides.find((s) => s.id === target.id)!.html;
    expect(sent[0]!.slides.map((s) => s.html)).not.toContain(hiddenHtml);
  });

  it("PPTX: one slide per slide shown", async () => {
    const { deck: d } = deck();
    const bytes = await deckPptx(d, {
      render: (async () => null) as unknown as DeckPptxOptions["render"],
      measure: (async () => null) as unknown as DeckPptxOptions["measure"],
    });
    const files = unzipSync(new Uint8Array(bytes));
    const slides = Object.keys(files).filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k));
    expect(slides).toHaveLength(d.slides.length - 1);
    expect(strFromU8(files["ppt/presentation.xml"]!)).toBeTruthy();
  });

  it("share link: the reader's pages and a stranger's copy leave it out; the copy's kit still cuts", () => {
    const { deck: d, target } = deck();
    const pub = publicDeck("t", d);
    expect(pub.slides.map((s) => s.id)).not.toContain(target.id);
    expect(pub.slides).toHaveLength(d.slides.length - 1);
    const copy = deckForCopy(d);
    expect(copy.slides.map((s) => s.id)).not.toContain(target.id);
    expect(copy.slides.some((s) => s.hidden)).toBe(false);
    // The copy without the hidden slide draws every page as stored, so it still carries a cut kit.
    expect(kitForCopy(copy, KIT)).not.toBeNull();
  });
});

describe("switch the deck's look (3.5.12)", () => {
  const LOOKS = ["classic", "contrast"] as const;

  it("lists the looks a deck can be drawn in, the default first", () => {
    expect(slideLooks()[0]).toBe(DEFAULT_LOOK);
    expect(new Set(slideLooks()).size).toBe(slideLooks().length);
  });

  it("a new look is a new kit under its own name; the deck names it; the words, figures and sources are the same", () => {
    const first = drawnDeck();
    const out = applyLook(first, KIT, "contrast", LOOKS);
    if ("refused" in out) throw new Error(out.refused);
    expect(out.kit).toEqual({ ...KIT, look: "contrast" });
    expect(out.sha).toBe(kitBytes(out.kit).sha);
    expect(out.sha).not.toBe(first.kit!.sha);
    expect(readKit(out.bytes, out.sha)).toEqual(out.kit);
    expect(out.deck.kit).toEqual({ sha: out.sha });
    expect(out.deck.theme).toBe("contrast");
    const drawn = rebuildDeck(out.deck, out.kit).deck;
    // Nothing written changes: every slide's written form, row, figures and charts are the same.
    expect(drawn.slides.map((s) => s.id)).toEqual(first.slides.map((s) => s.id));
    for (const [k, s] of drawn.slides.entries()) {
      const was = first.slides[k]!;
      expect(s.env, s.id).toEqual(was.env);
      expect(s.row, s.id).toEqual(was.row);
      expect(s.refs, s.id).toEqual(was.refs);
      expect(s.charts, s.id).toEqual(was.charts);
    }
    // Back to the first look: the deck as it was.
    const back = applyLook(drawn, out.kit, "classic", LOOKS);
    if ("refused" in back) throw new Error(back.refused);
    expect(back.sha).toBe(first.kit!.sha);
    expect(JSON.stringify(rebuildDeck(back.deck, back.kit).deck)).toBe(JSON.stringify(first));
  });

  it("27 Nov walk: the PPTX and the PDF made after a look change are drawn in the new look, never the one before", async () => {
    const first = drawnDeck();
    const out = applyLook(first, KIT, "editorial", ["classic", "editorial"]);
    if ("refused" in out) throw new Error(out.refused);
    const after = stored(rebuildDeck(out.deck, out.kit).deck);
    expect(after.css).not.toBe(first.css);
    expect(after.css).toContain("--ground:#F3EFE6");
    const opts = {
      render: (async () => null) as unknown as DeckPptxOptions["render"],
      measure: (async () => null) as unknown as DeckPptxOptions["measure"],
      layout: (async () => null) as unknown as DeckPptxOptions["layout"],
    };
    const xml = async (d: SimpleDeck, kit: typeof KIT) => {
      const files = unzipSync(new Uint8Array(await deckPptx(d, { ...opts, kit })));
      return Object.keys(files)
        .filter((k) => /^ppt\/(slides\/slide\d+|theme\/theme\d+)\.xml$/.test(k))
        .sort()
        .map((k) => strFromU8(files[k]!))
        .join("\n");
    };
    expect(await xml(after, out.kit)).not.toBe(await xml(first, KIT));
    // The PDF is printed from the deck's own stylesheet: the new look's.
    const printed: string[] = [];
    const print = vi.fn(async (x: { css: string; slides: { html: string }[] }) => {
      printed.push(x.css);
      return Promise.all(
        x.slides.map(async () => {
          const one = await PDFDocument.create();
          one.addPage([960, 540]);
          return Buffer.from(await one.save());
        })
      );
    }) as unknown as NonNullable<DeckPdfOptions["print"]>;
    await deckPdf(first, { print });
    await deckPdf(after, { print });
    expect(printed).toHaveLength(2);
    expect(printed[1]).not.toBe(printed[0]);
  });

  it("refuses a look it does not have, and the look the deck is in (a kit with none is in the default)", () => {
    const first = drawnDeck();
    expect(applyLook(first, KIT, "neon", LOOKS)).toEqual({ refused: "look_unknown" });
    expect(applyLook(first, { ...KIT, look: "classic" }, "classic", LOOKS)).toEqual({
      refused: "look_same",
    });
    expect(applyLook(first, { ...KIT, look: null }, "classic", LOOKS)).toEqual({
      refused: "look_same",
    });
  });
});
