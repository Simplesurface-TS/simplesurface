/**
 * before-live-1 (F1): every chart kind in Atlas, Noir, Cobalt, Ledger and Charter draws the Style's own colours, on
 * screen and in the PPTX's native charts. Before it, a light Style that frames no page (Atlas, Ledger) drew its
 * column, doughnut, area, combo, scatter and waterfall charts in the house teal, grey and navy beside its own ranked,
 * stacked and line series (slide-maker/theme.ts drawnInLook; such a Style now asks with `palette.charts: "own"`).
 * Classic and Editorial keep the house chart colours exactly. No database, no browser, no model.
 */
import { describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { SlideLookSchema } from "@simplesurface/shared";
import "../../moe-content/all-sites.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { deckPptx, type DeckPptxOptions } from "../export-pptx.js";
import { lookRecord } from "../bench/looks.js";
import { chartDeck, GALLERY, GALLERY_KIT } from "./fixtures/chart-gallery.js";

const STYLES = ["atlas", "noir", "cobalt", "ledger", "charter"] as const;
const nul = async () => null;
const htmlOnly = {
  layout: nul as unknown as DeckPptxOptions["layout"],
  render: nul as unknown as DeckPptxOptions["render"],
  measure: nul as unknown as DeckPptxOptions["measure"],
};

/** WCAG relative luminance of a #RRGGBB colour, and the contrast ratio of two. */
const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

/** The house chart colours (classic's lead, context and series) a Style does not also set itself. */
function houseOnly(id: string): string[] {
  const rec = lookRecord(id)!;
  const own = new Set(
    [...Object.values(rec.palette.slides), ...(rec.palette.series ?? [])].map((c) =>
      String(c).toUpperCase()
    )
  );
  const c = paletteOf("classic");
  return [...new Set([c.accent, c.grey, ...c.series].map((x) => x.toUpperCase()))].filter(
    (x) => !own.has(x)
  );
}

describe("every chart kind draws the Style's own colours (F1)", () => {
  it.each(STYLES)(
    "%s: no house chart colour on screen or in the HTML-only PPTX's charts",
    async (id) => {
      const kit = { ...GALLERY_KIT, look: id };
      const { deck } = chartDeck(kit, GALLERY);
      const house = houseOnly(id);
      expect(house.length).toBeGreaterThan(3);
      const kinds = Object.keys(GALLERY);
      // Each chart page (the cover first, the Sources page last).
      for (const [i, kind] of kinds.entries()) {
        const html = deck.slides[i + 1]!.html.toUpperCase();
        for (const h of house) expect(html, `${id} ${kind} on screen draws ${h}`).not.toContain(h);
      }
      const parts = unzipSync(new Uint8Array(await deckPptx(deck, { ...htmlOnly, kit })));
      const charts = Object.keys(parts).filter((p) => /^ppt\/charts\/chart\d+\.xml$/.test(p));
      expect(charts.length).toBeGreaterThanOrEqual(6);
      for (const p of charts) {
        const xml = strFromU8(parts[p]!).toUpperCase();
        for (const h of house)
          expect(xml, `${id} ${p} draws ${h.slice(1)}`).not.toContain(`VAL="${h.slice(1)}"`);
      }
    },
    60_000
  );

  it.each(STYLES)(
    "%s: the lead, the context and every series are at least 3:1 on the paper",
    (id) => {
      const p = paletteOf(id);
      for (const c of [p.accent, p.grey, ...p.series.slice(0, 6)])
        expect(contrast(c, p.paper), `${id} ${c} on ${p.paper}`).toBeGreaterThanOrEqual(3);
      // The labels: values and axis words in the body and muted inks, at least 4.5:1.
      for (const c of [p.ink, p.inkMuted])
        expect(contrast(c, p.paper), `${id} ${c}`).toBeGreaterThanOrEqual(4.5);
    }
  );

  it.each(STYLES)("%s: on its dark ground the lead and the context are at least 3:1", (id) => {
    const t = lookRecord(id)!.palette.slides;
    for (const c of [t.darkSeriesLead!, t.darkSeriesContext!])
      expect(contrast(c, t.darkGround!), `${id} ${c} on ${t.darkGround}`).toBeGreaterThanOrEqual(3);
  });

  it("Atlas and Ledger ask for it; Classic and Editorial keep the house chart colours exactly", () => {
    expect(lookRecord("atlas")!.palette.charts).toBe("own");
    expect(lookRecord("ledger")!.palette.charts).toBe("own");
    expect(lookRecord("editorial")!.palette.charts).toBeUndefined();
    const classic = paletteOf("classic");
    const editorial = paletteOf("editorial");
    expect(editorial.accent).toBe(classic.accent);
    expect(editorial.grey).toBe(classic.grey);
    expect(editorial.paper).toBe(classic.paper);
    expect(editorial.ink).toBe(classic.ink);
  });

  it('`palette.charts` takes only "own"', () => {
    const rec = lookRecord("atlas")!;
    expect(SlideLookSchema.safeParse(rec).success).toBe(true);
    expect(
      SlideLookSchema.safeParse({ ...rec, palette: { ...rec.palette, charts: "house" } }).success
    ).toBe(false);
  });
});
