/**
 * Staging walk, 26 Nov (fix 4): a template's logo was on screen and in the PDF but not in the PPTX (export-pptx.ts
 * read past every img, and its foot drew no logo). A deck in a template look with a logo now has it in its PPTX where
 * the page draws it: the cover's top left, and each page's foot before the page number, at the logo's own proportions,
 * laid out from the HTML or from the browser's layout. A deck with no logo draws as before (look-fidelity-golden).
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { strFromU8, unzipSync } from "fflate";
import type { DrawnPage, SimpleDeck, SlideLookRecord } from "@simplesurface/shared";
import { readDrawnPage } from "../../lib/slide-layout.js";
import { rebuildDeck, type SlideKit } from "../deck.js";
import { deckPptx, type DeckPptxOptions } from "../export-pptx.js";
import { templateToLook } from "../../template-reader/template-to-look.js";
import { LIGHT, framedTemplate } from "../../template-reader/__tests__/fixtures/framed-template.js";

const WS = "ws-00000000-0000-4000-8000-000000000002";
const PX_PER_IN = 96;
const EMU_PER_PX = 914400 / PX_PER_IN;

const LAID = JSON.parse(
  fs.readFileSync(path.join(__dirname, "fixtures", "layouts", "battery.json"), "utf8")
) as { deck: SimpleDeck; kit: SlideKit; layouts: unknown[] };
const none = (async () => null) as unknown;
const htmlOnly: DeckPptxOptions = {
  render: none as DeckPptxOptions["render"],
  measure: none as DeckPptxOptions["measure"],
  layout: none as DeckPptxOptions["layout"],
};
const laidOut: DeckPptxOptions = {
  ...htmlOnly,
  layout: (async () =>
    LAID.layouts.map(readDrawnPage) as DrawnPage[]) as unknown as DeckPptxOptions["layout"],
};

/** A 300 × 90 logo, as the template reader encodes one (a PNG data: URI). */
async function logoUri(): Promise<string> {
  const png = await sharp({
    create: { width: 300, height: 90, channels: 4, background: { r: 194, g: 24, b: 91, alpha: 1 } },
  })
    .png()
    .toBuffer();
  return `data:image/png;base64,${png.toString("base64")}`;
}

type Pic = { x: number; y: number; w: number; h: number; media: Uint8Array };

/** Each slide's pictures named "Logo": their place and size in px, and the bytes they show. */
function logosOf(bytes: Buffer): Pic[][] {
  const files = unzipSync(new Uint8Array(bytes));
  const n = (k: string) => Number(/(\d+)\.xml$/.exec(k)![1]);
  return Object.keys(files)
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
    .sort((a, b) => n(a) - n(b))
    .map((k) => {
      const xml = strFromU8(files[k]!);
      const rels = strFromU8(
        files[k.replace("slides/", "slides/_rels/") + ".rels"] ?? new Uint8Array()
      );
      return [...xml.matchAll(/<p:pic>[\s\S]*?<\/p:pic>/g)]
        .filter((m) => /descr="Logo"/.test(m[0]))
        .map((m) => {
          const off = /<a:off x="(\d+)" y="(\d+)"\/>/.exec(m[0])!;
          const ext = /<a:ext cx="(\d+)" cy="(\d+)"\/>/.exec(m[0])!;
          const rid = /r:embed="([^"]+)"/.exec(m[0])![1]!;
          const target = new RegExp(`Id="${rid}"[^>]*Target="\\.\\./media/([^"]+)"`).exec(
            rels
          )?.[1];
          return {
            x: Number(off[1]) / EMU_PER_PX,
            y: Number(off[2]) / EMU_PER_PX,
            w: Number(ext[1]) / EMU_PER_PX,
            h: Number(ext[2]) / EMU_PER_PX,
            media: files[`ppt/media/${target}`]!,
          };
        });
    });
}

async function deckIn(base: SimpleDeck, kitBase: SlideKit, logo: string | null) {
  const rec: SlideLookRecord = templateToLook(framedTemplate(LIGHT), "Acme.pptx").record;
  const kit: SlideKit = {
    ...kitBase,
    look: WS,
    lookRecord: rec,
    ...(logo ? { lookLogo: logo } : {}),
  };
  return { deck: rebuildDeck({ ...base, theme: WS }, kit).deck, kit };
}

describe("a template's logo in the PPTX", () => {
  for (const [name, opts] of [
    ["laid out from the HTML", htmlOnly],
    ["placed from the browser's layout", laidOut],
  ] as const)
    it(`${name}: on the cover and every page that draws it, where the page draws it, at its proportions`, async () => {
      const logo = await logoUri();
      const { deck, kit } = await deckIn(LAID.deck, LAID.kit, logo);
      const drawn = deck.slides.map((s) => s.html.includes("ss-look-logo"));
      expect(drawn[0]).toBe(true);
      expect(drawn.filter(Boolean).length).toBeGreaterThan(1);
      const logos = logosOf(await deckPptx(deck, { ...opts, kit }));
      expect(logos.length).toBe(deck.slides.length);
      const png = Buffer.from(logo.slice("data:image/png;base64,".length), "base64");
      logos.forEach((pics, i) => {
        // One logo on each slide whose page draws it, none on the others.
        expect(pics.length, `slide ${i + 1}`).toBe(drawn[i] ? 1 : 0);
        for (const p of pics) {
          expect(Buffer.from(p.media).equals(png)).toBe(true);
          expect(p.w / p.h).toBeCloseTo(300 / 90, 1);
        }
      });
      // The cover: its top left, inside 200 × 56.
      const cover = logos[0]![0]!;
      expect(cover.x).toBeCloseTo(64, 0);
      expect(cover.y).toBeCloseTo(40, 0);
      expect(cover.w).toBeLessThanOrEqual(200.5);
      expect(cover.h).toBeLessThanOrEqual(56.5);
      // A page: in the foot band (the bottom 48px), right of centre, inside 96 × 22, clear of the page's right margin.
      const foot = logos.find((p, i) => i > 0 && p.length)![0]!;
      expect(foot.y).toBeGreaterThan(720 - 48);
      expect(foot.y + foot.h).toBeLessThanOrEqual(720);
      expect(foot.x).toBeGreaterThan(640);
      expect(foot.x + foot.w).toBeLessThan(1280 - 64);
      expect(foot.w).toBeLessThanOrEqual(96.5);
      expect(foot.h).toBeLessThanOrEqual(22.5);
    });

  it("a template look with no logo has none in its PPTX", async () => {
    const { deck, kit } = await deckIn(LAID.deck, LAID.kit, null);
    expect(deck.slides.some((s) => s.html.includes("ss-look-logo"))).toBe(false);
    for (const opts of [htmlOnly, laidOut])
      expect(logosOf(await deckPptx(deck, { ...opts, kit })).flat()).toEqual([]);
  });
});
