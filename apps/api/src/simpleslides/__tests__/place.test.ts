/**
 * 3.5.13: move and resize what is on a slide. A part of a page (its title, a top-level body block) placed by hand is
 * stored on the slide and drawn by code (deck.ts framedPage): a style code writes on the part's own tag, never HTML
 * from the caller. Code only, on the first real deck's pages (fixtures/battery-2026-11-15.ts).
 */
import { describe, expect, it } from "vitest";
import {
  readSimpleDeck,
  simpleDeckPages,
  readPartPlace,
  type SimpleDeck,
} from "@simplesurface/shared";
import {
  applyPlace,
  applySlideOp,
  partSig,
  placeStyle,
  rebuildDeck,
  withPartKeys,
} from "../deck.js";
import { batteryWritten, KIT } from "./fixtures/deck-v2.js";

const stored = (d: SimpleDeck) => readSimpleDeck(JSON.parse(JSON.stringify(d)))!;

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

/** The deck with one part of `id` placed, drawn. */
function placing(
  deck: SimpleDeck,
  id: string,
  part: string,
  place: { dx: number; dy: number; w?: number } | null
) {
  const page = rebuildDeck(deck, KIT).pages.get(id);
  const p = applyPlace(deck, id, part, place, page);
  if ("refused" in p) throw new Error(p.refused);
  return { deck: rebuildDeck(p.deck, KIT).deck, kind: p.kind };
}

/** The opening tag of a part on a drawn page. */
const tagOf = (html: string, part: string) =>
  new RegExp(`<[a-z0-9]+ data-part="${part}"[^>]*>`).exec(html)?.[0] ?? "";

describe("move and resize a part (3.5.13)", () => {
  it("a body block moved and resized is drawn where it was put, and only it; it reads back from its bytes", () => {
    const first = drawnDeck();
    const target = simpleDeckPages(first)[1]!;
    const { deck, kind } = placing(first, target.id, "b1", { dx: 24, dy: -16, w: 480 });
    expect(kind).toBe("resized");
    const s = deck.slides.find((x) => x.id === target.id)!;
    const tag = tagOf(s.html, "b1");
    expect(tag).toContain("translate:24px -16px");
    expect(tag).toContain("width:480px");
    // One style attribute on the tag, whatever it held before.
    expect(tag.match(/\sstyle=/g)).toHaveLength(1);
    expect(s.place?.parts.b1).toEqual({ dx: 24, dy: -16, w: 480 });
    // Its words and figures are the page's as ever; every other slide is drawn exactly as before.
    expect(s.env).toEqual(target.env);
    expect(s.refs).toEqual(target.refs);
    for (const o of deck.slides.filter((x) => x.id !== target.id))
      expect(o.html, o.id).toBe(first.slides.find((x) => x.id === o.id)!.html);
    // Stored and drawn again, it is the same deck.
    const back = stored(deck);
    expect(back.slides.find((x) => x.id === target.id)!.place).toEqual(s.place);
    expect(rebuildDeck(back, KIT).deck.slides.map((x) => x.html)).toEqual(
      deck.slides.map((x) => x.html)
    );
  });

  it("the title moves too; a move without a width says moved, and Put back draws the slide as it was", () => {
    const first = drawnDeck();
    const target = simpleDeckPages(first)[0]!;
    const moved = placing(first, target.id, "t", { dx: 0, dy: 12 });
    expect(moved.kind).toBe("moved");
    const html = moved.deck.slides.find((x) => x.id === target.id)!.html;
    expect(html).toMatch(/<h1 class="ss-title" style="translate:0px 12px">/);
    const back = placing(moved.deck, target.id, "t", null);
    expect(back.kind).toBe("reset");
    const s = back.deck.slides.find((x) => x.id === target.id)!;
    expect(s.place).toBeUndefined();
    expect(s.html).toBe(target.html);
  });

  it("a copy keeps its placements; a page written again into other parts drops them", () => {
    const first = drawnDeck();
    const target = simpleDeckPages(first)[1]!;
    const { deck } = placing(first, target.id, "b1", { dx: 8, dy: 8 });
    const copied = applySlideOp(deck, { op: "duplicate", slide: target.id });
    if ("refused" in copied) throw new Error(copied.refused);
    const drawn = rebuildDeck(copied.deck, KIT).deck;
    const copy = drawn.slides.find((x) => x.id === copied.slide)!;
    expect(copy.place?.parts.b1).toEqual({ dx: 8, dy: 8 });
    expect(tagOf(copy.html, "b1")).toContain("translate:8px 8px");

    // Written again with one block more (as Moe's change may): the placement is not carried onto another block.
    const s = deck.slides.find((x) => x.id === target.id)!;
    const rewritten = {
      ...deck,
      slides: deck.slides.map((x) =>
        x.id === target.id
          ? { ...x, env: { ...x.env!, html: `<p>A new lead line.</p>${x.env!.html}` } }
          : x
      ),
    };
    const again = rebuildDeck(rewritten, KIT).deck.slides.find((x) => x.id === target.id)!;
    expect(s.place).toBeDefined();
    expect(again.place).toBeUndefined();
    expect(again.html).not.toContain("translate:");
  });

  it("refuses the cover, the Sources slide, a part the page does not have, and a placement already as asked", () => {
    const first = drawnDeck();
    const page = simpleDeckPages(first)[1]!;
    const pages = rebuildDeck(first, KIT).pages;
    const ask = (id: string, part: string, place: { dx: number; dy: number } | null) =>
      applyPlace(first, id, part, place, pages.get(id));
    expect(ask(first.slides[0]!.id, "t", { dx: 1, dy: 1 })).toEqual({ refused: "cover" });
    expect(ask("s_sources0", "t", { dx: 1, dy: 1 })).toEqual({ refused: "sources_slide" });
    expect(ask("s_nope0000", "t", { dx: 1, dy: 1 })).toEqual({ refused: "not_found" });
    expect(ask(page.id, "b99", { dx: 1, dy: 1 })).toEqual({ refused: "place_part" });
    expect(ask(page.id, "b1", null)).toEqual({ refused: "stale" });
    const { deck } = placing(first, page.id, "b1", { dx: 4, dy: 4 });
    const now = rebuildDeck(deck, KIT).pages.get(page.id);
    expect(applyPlace(deck, page.id, "b1", { dx: 4, dy: 4 }, now)).toEqual({ refused: "stale" });
  });
});

describe("the placement's style (3.5.13)", () => {
  it("is written at 1/k inside a body drawn smaller, so the part moves as far as it was put", () => {
    expect(placeStyle({ dx: 10, dy: -20 })).toBe("translate:10px -20px");
    expect(placeStyle({ dx: 10, dy: -20, w: 400 }, 0.5)).toBe(
      "translate:20px -40px;width:800px;max-width:none;flex:0 0 auto;box-sizing:border-box"
    );
  });

  it("joins a block's own style, and the parts' signature is their tags in order", () => {
    const body = `<div class="ss-row" style="gap:12px"><p>a</p></div><p>b</p>`;
    const out = withPartKeys(body, { b1: "translate:1px 2px", b2: "translate:3px 4px" });
    expect(out).toBe(
      `<div data-part="b1" class="ss-row" style="gap:12px;translate:1px 2px"><p>a</p></div><p data-part="b2" style="translate:3px 4px">b</p>`
    );
    expect(withPartKeys(body)).toBe(
      `<div data-part="b1" class="ss-row" style="gap:12px"><p>a</p></div><p data-part="b2">b</p>`
    );
    expect(partSig(body)).toBe("div,p");
  });

  it("reads only placements inside the page's bounds, as whole pixels", () => {
    expect(readPartPlace({ dx: 1.4, dy: -2.6, w: 300.2 })).toEqual({ dx: 1, dy: -3, w: 300 });
    expect(readPartPlace({ dx: 5000, dy: 0 })).toBeNull();
    expect(readPartPlace({ dx: 0, dy: 0, w: 10 })).toBeNull();
    expect(readPartPlace({ dx: Number.NaN, dy: 0 })).toBeNull();
    expect(readPartPlace("x")).toBeNull();
  });
});
