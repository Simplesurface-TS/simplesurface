/**
 * Staging walk, 26 Nov (defect 3): a deck in a person's template look drew its charts in classic's teal and grey, and on
 * a dark template (02) its value and axis labels were classic's dark inks on the dark page. A template look's charts take
 * its own colours (slide-maker/theme.ts drawnInLook): the lead mark its accent, the context its grey, every label in its
 * inks, at 4.5:1 on its ground, on screen and in the PPTX's native charts. Classic and Editorial are pinned byte for byte
 * in look-fidelity-golden.test.ts.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import type { DrawnPage, SimpleDeck, SlideLookRecord } from "@simplesurface/shared";
import { contrast } from "@simplesurface/shared/design";
import { readDrawnPage } from "../../lib/slide-layout.js";
import { kitPalette, rebuildDeck, type SlideKit } from "../deck.js";
import { deckPptx, lookOf, type DeckPptxOptions } from "../export-pptx.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { templateToLook } from "../../template-reader/template-to-look.js";
import {
  BATTERY,
  batteryTemplate,
  coldChainTemplate,
} from "../../template-reader/__tests__/fixtures/dark-cover-template.js";
import { batteryWritten, KIT } from "./fixtures/deck-v2.js";

const WS = "ws-00000000-0000-4000-8000-000000000001";
const CLASSIC = paletteOf("classic");
/** Classic's own chart colours: its teal lead, its context grey, its dark inks. */
const CLASSIC_MARKS = [CLASSIC.accent, CLASSIC.grey, CLASSIC.series[0]!].map((c) =>
  c.toUpperCase()
);

const kitOf = (rec: SlideLookRecord, base: SlideKit = KIT): SlideKit => ({
  ...base,
  look: WS,
  lookRecord: rec,
});

/** Every drawn chart's SVG on the deck's pages (the design library's, hex colours) and the page's ground. */
function drawnCharts(rec: SlideLookRecord) {
  const kit = kitOf(rec);
  const { deck } = rebuildDeck({ ...batteryWritten(), theme: WS }, kit);
  const vars = lookOf(deck.css).vars;
  const colour = (v: string) => {
    let c = v;
    for (let i = 0; i < 6 && c.startsWith("var("); i++)
      c = vars.get(/var\(--([a-z0-9-]+)/.exec(c)![1]!) ?? c;
    return c.toUpperCase();
  };
  const svgs = deck.slides.flatMap((s) =>
    s.html.includes("ss-ground-dark")
      ? []
      : [...s.html.matchAll(/<svg[\s\S]*?<\/svg>/g)].map((m) => m[0])
  );
  const texts = svgs.flatMap((svg) =>
    [...svg.matchAll(/<text\b[^>]*?(?:fill="([^"]+)"|fill:([^;"]+))/g)].map((m) =>
      colour(m[1] ?? m[2]!)
    )
  );
  const marks = svgs.flatMap((svg) =>
    [...svg.matchAll(/<rect\b[^>]*?(?:fill="([^"]+)"|fill:([^;"]+))/g)].map((m) =>
      colour(m[1] ?? m[2]!)
    )
  );
  return { svgs, texts, marks, ground: colour("var(--ground)") };
}

describe("a template look's charts on screen", () => {
  it("dark template (02): the marks are its own, never classic's teal and grey; every label holds 4.5:1", () => {
    const rec = templateToLook(batteryTemplate(), "02 Battery storage.pptx").record;
    const { svgs, texts, marks, ground } = drawnCharts(rec);
    expect(svgs.length).toBeGreaterThan(0);
    expect(ground).toBe(`#${BATTERY.page}`);
    expect(marks).toContain(`#${BATTERY.accent}`);
    for (const c of CLASSIC_MARKS) expect(marks).not.toContain(c);
    expect(texts.length).toBeGreaterThan(0);
    for (const c of texts) expect(contrast(c, ground), c).toBeGreaterThanOrEqual(4.5);
  });

  it("light template (08's shape): its lead mark and inks, not classic's", () => {
    const rec = templateToLook(coldChainTemplate(), "08 Cold chain.pptx").record;
    const { texts, marks, ground } = drawnCharts(rec);
    const lead = rec.palette.slides.seriesLead!.toUpperCase();
    expect(marks).toContain(lead);
    for (const c of CLASSIC_MARKS) expect(marks).not.toContain(c);
    for (const c of texts) expect(contrast(c, ground), c).toBeGreaterThanOrEqual(4.5);
  });

  it("the palette the design library draws in: the look's paper, inks, lead and series", () => {
    const rec = templateToLook(batteryTemplate(), "02.pptx").record;
    const p = kitPalette(kitOf(rec));
    const t = rec.palette.slides;
    expect(p.paper).toBe(t.ground);
    expect(p.inkMuted).toBe(t.muted);
    expect(p.accent).toBe(t.seriesLead);
    expect(p.series[0]).toBe(t.seriesLead);
    expect(p.series.slice(0, 3)).toEqual(
      [...new Set([t.seriesLead!, ...rec.palette.series!])].slice(0, 3)
    );
    for (const k of ["ink", "inkMuted", "inkFaint", "titleInk"] as const)
      expect(contrast(p[k], p.paper), k).toBeGreaterThanOrEqual(4.5);
  });

  it("a light house look that is not a template keeps classic's chart colours (as before)", () => {
    const rec: SlideLookRecord = {
      name: "Light",
      when: "",
      tags: ["calm"],
      palette: { slides: { ground: "#FAFAF7", accent: "#7A1F2B", seriesLead: "#7A1F2B" } },
      kit: {},
    };
    const p = kitPalette(kitOf(rec));
    expect(p.accent).toBe(CLASSIC.accent);
    expect(p.paper).toBe(CLASSIC.paper);
  });
});

describe("a template look's charts in the PPTX (native charts)", () => {
  it("dark template (02): its lead, no classic teal; data and axis labels hold 4.5:1 on the page", async () => {
    const raw = JSON.parse(
      fs.readFileSync(path.join(__dirname, "fixtures", "layouts", "battery.json"), "utf8")
    ) as { deck: SimpleDeck; kit: SlideKit; layouts: unknown[] };
    const rec = templateToLook(batteryTemplate(), "02.pptx").record;
    const kit = kitOf(rec, raw.kit);
    const { deck } = rebuildDeck({ ...raw.deck, theme: WS }, kit);
    const none = (async () => null) as unknown;
    const files = unzipSync(
      new Uint8Array(
        await deckPptx(deck, {
          kit,
          layout: (async () =>
            raw.layouts.map(readDrawnPage) as DrawnPage[]) as unknown as DeckPptxOptions["layout"],
          render: none as DeckPptxOptions["render"],
          measure: none as DeckPptxOptions["measure"],
        })
      )
    );
    const charts = Object.keys(files)
      .filter((k) => /^ppt\/charts\/chart\d+\.xml$/.test(k))
      .map((k) => strFromU8(files[k]!).replace(/\s+/g, " "));
    expect(charts.length).toBeGreaterThan(0);
    const ground = `#${BATTERY.page}`;
    const all = charts.join(" ");
    expect(all).toContain(`srgbClr val="${BATTERY.accent}"`);
    expect(all).not.toContain(`srgbClr val="${CLASSIC.accent.slice(1).toUpperCase()}"`);
    // The words a reader sees: data labels, and the axes that are shown (a deleted axis draws nothing).
    const shown = [
      ...all.matchAll(/<c:dLbls>[\s\S]*?<\/c:dLbls>/g),
      ...[...all.matchAll(/<c:(?:catAx|valAx)>[\s\S]*?<\/c:(?:catAx|valAx)>/g)].filter(
        (m) => !m[0].includes('<c:delete val="1"/>')
      ),
    ].map((m) => m[0]);
    expect(shown.length).toBeGreaterThan(0);
    for (const part of shown) {
      const ink = /<c:txPr>[\s\S]*?srgbClr val="([0-9A-F]{6})"/.exec(part)?.[1];
      expect(ink).toBeTruthy();
      expect(contrast(`#${ink}`, ground), ink).toBeGreaterThanOrEqual(4.5);
    }
  });
});
