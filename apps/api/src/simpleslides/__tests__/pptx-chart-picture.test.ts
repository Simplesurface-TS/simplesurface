/**
 * A chart the file carries as a picture (no kit, so no values for a native chart: a Library copy made without one) sits
 * where the page draws it, at the size the page draws it (27 Nov walk, Open as PPTX: each chart's picture sat at the
 * slide's top-left corner, its page ground hiding the headline's start on slide 2 and leaving the tail of a title word,
 * "es", beside the figure on slide 3). The fixture decks as stored, with the layout the renderer's browser gave their
 * pages, exported through deckPptx with a stub renderer that answers each page's picture.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import type { DrawnPage, LayoutText, SimpleDeck } from "@simplesurface/shared";
import { readDrawnPage } from "../../lib/slide-layout.js";
import { deckPptx, type DeckPptxOptions } from "../export-pptx.js";

const DIR = path.join(__dirname, "fixtures", "layouts");
const EMU_PER_PX = 9525;
// A 1 x 1 PNG: the stub renderer's picture of every page (its bytes are never read for placement).
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);

type Rect = { x: number; y: number; w: number; h: number };
const picsOf = (xml: string): Rect[] =>
  [...xml.matchAll(/<p:pic>[\s\S]*?<\/p:pic>/g)].map((m) => {
    const off = /<a:off x="(-?\d+)" y="(-?\d+)"\/>/.exec(m[0])!;
    const ext = /<a:ext cx="(\d+)" cy="(\d+)"\/>/.exec(m[0])!;
    return {
      x: Number(off[1]) / EMU_PER_PX,
      y: Number(off[2]) / EMU_PER_PX,
      w: Number(ext[1]) / EMU_PER_PX,
      h: Number(ext[2]) / EMU_PER_PX,
    };
  });
const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

describe("Open as PPTX: a chart's picture sits at the chart's place on the slide", () => {
  for (const name of ["battery", "heatpump-b", "grocery"]) {
    it(`${name}: each picture at its chart's box, over no title`, async () => {
      const raw = JSON.parse(fs.readFileSync(path.join(DIR, `${name}.json`), "utf8")) as {
        deck: SimpleDeck;
        layouts: unknown[];
      };
      const layouts = raw.layouts.map(readDrawnPage) as DrawnPage[];
      const layout = (async () => layouts) as unknown as DeckPptxOptions["layout"];
      const render = (async (pages: { slides: unknown[] }) =>
        pages.slides.map(() => ({ png: PNG }))) as unknown as DeckPptxOptions["render"];
      // No kit: every chart is the page's picture of it (as on a copy that carries none).
      const parts = unzipSync(
        new Uint8Array(await deckPptx(raw.deck, { layout, render, kit: null }))
      );
      let checked = 0;
      layouts.forEach((page, i) => {
        const charts = page.items.filter(
          (x): x is Extract<DrawnPage["items"][number], { k: "chart" }> =>
            x.k === "chart" && x.box.w >= 4 && x.box.h >= 4
        );
        if (!charts.length || /<img\b/.test(raw.deck.slides[i]!.html)) return;
        const xml = strFromU8(parts[`ppt/slides/slide${i + 1}.xml`]!);
        const pics = picsOf(xml);
        expect(pics.length, `slide ${i + 1}`).toBe(charts.length);
        charts.forEach((c, k) => {
          const p = pics[k]!;
          for (const key of ["x", "y", "w", "h"] as const)
            expect(
              Math.abs(p[key] - c.box[key]),
              `slide ${i + 1} chart ${k + 1} ${key}`
            ).toBeLessThan(1);
          checked++;
        });
        // No picture lies over the page's title: the headline is whole.
        const title = page.items.find((x): x is LayoutText => x.k === "text" && x.role === "title");
        if (title)
          for (const p of pics) expect(overlaps(p, title.box), `slide ${i + 1}`).toBe(false);
      });
      expect(checked).toBeGreaterThan(0);
    });
  }
});
