/**
 * W3-A: Atlas and Noir (bench/seed-atlas-styles.ts). Neither frames its pages, so `forms` holds only the cover's poster
 * variant: every page is classed and laid out as a Style with no forms, and the house examples draw in the frame they
 * are written for. The lessons from Charter, pinned: every house chart example draws its own chart kind with no fix
 * round in each Style, and the publish check passes each with no warning (a warning naming a chart-bearing example
 * would be a blocker). No database, no browser, no model.
 */
import { describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { SlideLookSchema } from "@simplesurface/shared";
import "../../moe-content/all-sites.js";
import { readFacts } from "../../slide-maker/facts.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { assemblePage, sendsRound } from "../assemble.js";
import { houseCss } from "../frame.js";
import { rebuildDeck } from "../deck.js";
import { deckPptx, type DeckPptxOptions } from "../export-pptx.js";
import { slideExamples, styleOnly, type SlideExample } from "../examples.js";
import { lookRecord, withLook } from "../bench/looks.js";
import { lookChecks, lookFormProblems, lookSampleCheck } from "../bench/checks.js";
import { SEED_ATLAS_STYLES } from "../bench/seed-atlas-styles.js";
import { batteryWritten, KIT } from "./fixtures/deck-v2.js";
import { chartDeck, GALLERY, GALLERY_KIT } from "./fixtures/chart-gallery.js";

const IDS = ["atlas", "noir"] as const;
const nul = async () => null;
const htmlOnly = {
  layout: nul as unknown as DeckPptxOptions["layout"],
  render: nul as unknown as DeckPptxOptions["render"],
  measure: nul as unknown as DeckPptxOptions["measure"],
};

/** The house examples that carry a chart (the four the brief names, and any other the catalogue gains). */
const CHART_EXAMPLES = slideExamples().filter(
  (e) => !styleOnly(e) && (JSON.parse(e.charts || "[]") as unknown[]).length > 0
);

/** An example drawn with its own sample facts and its plan row's chart kind (its first chart's), as a page is written. */
function drawn(ex: SlideExample, id: string) {
  const f = JSON.parse(ex.facts) as { sources: { id: string }[] };
  const charts = JSON.parse(ex.charts) as { type: string }[];
  return withLook(
    lookRecord(id)!,
    () =>
      assemblePage(
        { label: ex.label, title: ex.title, html: ex.html, charts },
        {
          facts: readFacts({ title: ex.title, sources: f.sources, citations: [] } as never),
          palette: paletteOf(id),
          rowTitle: ex.title.replace(/<\/?em>/g, ""),
          sources: f.sources.map((s) => s.id),
          ...(ex.type ? { type: ex.type } : {}),
          chart: charts[0]!.type,
        }
      ),
    id
  );
}

/** WCAG relative luminance of a #RRGGBB colour, and the contrast ratio of two. */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

/**
 * The colour and fill a stylesheet gives the innermost of `chain` (each element its classes; ":root" the root), by a
 * small cascade: class-only descendant selectors, specificity then order, custom properties inherited and resolved
 * where declared, `color` inherited. Enough for the kit's flat one-rule-a-line CSS; no browser.
 */
function computed(css: string, chain: string[][]): { color?: string; background?: string } {
  const rules = [...css.matchAll(/([^{}@]+)\{([^{}]*)\}/g)].map((m, order) => ({
    sels: m[1]!.split(",").map((x) => x.trim().split(/\s+/)),
    decls: m[2]!
      .split(";")
      .map((d) => d.split(/:(.*)/s).map((x) => x.trim()))
      .filter((d) => d[0] && d[1]) as [string, string][],
    order,
  }));
  const compound = (c: string, el: string[]) =>
    c === ":root"
      ? el.includes(":root")
      : /^(\.[\w-]+)+$/.test(c) &&
        c
          .split(".")
          .slice(1)
          .every((k) => el.includes(k));
  const matches = (parts: string[], at: number): boolean => {
    if (!compound(parts[parts.length - 1]!, chain[at]!)) return false;
    let i = parts.length - 2;
    for (let j = at - 1; j >= 0 && i >= 0; j--) if (compound(parts[i]!, chain[j]!)) i--;
    return i < 0;
  };
  let vars: Record<string, string> = {};
  let color: string | undefined;
  let background: string | undefined;
  chain.forEach((_, at) => {
    const won = new Map<string, { v: string; spec: number; order: number }>();
    for (const r of rules)
      for (const parts of r.sels) {
        if (!matches(parts, at)) continue;
        const spec = parts.reduce((n, p) => n + (p === ":root" ? 1 : p.split(".").length - 1), 0);
        for (const [k, v] of r.decls) {
          const prev = won.get(k);
          if (!prev || spec > prev.spec || (spec === prev.spec && r.order > prev.order))
            won.set(k, { v, spec, order: r.order });
        }
      }
    const own = Object.fromEntries(
      [...won].filter(([k]) => k.startsWith("--")).map(([k, w]) => [k, w.v])
    );
    const parent = vars;
    const resolve = (v: string, seen: string[] = []): string =>
      v.replace(/var\((--[\w-]+)\)/g, (_m, name: string) =>
        seen.includes(name)
          ? ""
          : name in own
            ? resolve(own[name]!, [...seen, name])
            : (parent[name] ?? "")
      );
    vars = {
      ...parent,
      ...Object.fromEntries(Object.entries(own).map(([k, v]) => [k, resolve(v, [k])])),
    };
    const c = won.get("color")?.v;
    if (c) color = resolve(c);
    const bg = won.get("background")?.v ?? won.get("background-color")?.v;
    background = bg ? resolve(bg) : undefined;
  });
  return { color: color?.toUpperCase(), background: background?.toUpperCase() };
}

describe("Atlas and Noir", () => {
  it("are seeded from the Atlas family's file, valid, offered, and set only the poster cover", () => {
    expect(SEED_ATLAS_STYLES.map(([id]) => id)).toEqual(["atlas", "noir"]);
    for (const [id, rec] of SEED_ATLAS_STYLES) {
      expect(SlideLookSchema.safeParse(rec).success, id).toBe(true);
      expect(lookRecord(id)).not.toBeNull();
      expect(rec.forms).toEqual({ cover: { variant: "poster" } });
      expect(rec.kit).toMatchObject({
        font: "IBM Plex Sans",
        title_font: "Archivo",
        mono: "IBM Plex Mono",
      });
      // The boards number no figure or table: no Figure/Table lines.
      expect(rec.kit.figure_labels).toBeUndefined();
    }
  });

  it.each(IDS)(
    "%s draws its cover as the poster and its pages unframed, as a Style with no forms",
    (id) => {
      const { deck } = rebuildDeck(batteryWritten(), { ...KIT, look: id });
      const [cover, ...pages] = deck.slides;
      expect(cover!.html).toContain("ss-cover-v-poster");
      for (const s of pages) expect(s.html, s.id).not.toMatch(/ss-form-|ss-type-|ss-rail|ss-band/);
      // The same pages as the Style without its forms: the cover's variant moves no page.
      const bare = { ...lookRecord(id)!, forms: undefined };
      const unformed = rebuildDeck(batteryWritten(), {
        ...KIT,
        look: id,
        lookRecord: bare,
      }).deck;
      expect(pages.map((s) => s.html)).toEqual(unformed.slides.slice(1).map((s) => s.html));
    }
  );

  it.each(IDS)("%s keeps to the W3 rules: no icon margin or border, no balanced block", (id) => {
    const css = lookRecord(id)!.kit.css ?? "";
    for (const rule of css.split("\n").filter((r) => /\.ss-icon\b/.test(r)))
      expect(rule).not.toMatch(/margin|border/);
    expect(css).not.toMatch(/text-wrap:\s*balance/);
    // No rule outside the icon's own may give it a margin or a border either (a blanket `*` or child selector).
    for (const rule of css.split("\n").filter((r) => /(\*|>)\s*\{/.test(r)))
      expect(rule).not.toMatch(/margin|border/);
    expect(lookFormProblems(id, lookRecord(id)!)).toEqual([]);
  });

  it.each(IDS)(
    "%s passes the Bench's own record checks (kit CSS and type), as on publish",
    (id) => {
      const failed = lookChecks(lookRecord(id)!).filter((r) => !r.ok);
      expect(failed).toEqual([]);
    }
  );

  // Lesson 1 from Charter: a form that breaks a chart example loses the chart on a real page.
  it.each(IDS.flatMap((id) => CHART_EXAMPLES.map((ex) => [id, ex.name] as const)))(
    "%s: %s draws its own chart kind, with no fix round",
    (id, name) => {
      const ex = CHART_EXAMPLES.find((e) => e.name === name)!;
      const a = drawn(ex, id);
      expect(a.charts.length).toBeGreaterThan(0);
      expect(a.chartMiss).toBeUndefined();
      expect(a.failures.filter(sendsRound).map((f) => f.text)).toEqual([]);
    }
  );

  // Review B1: the house good chip is drawn in the ground's colour on the accent; in a dark box the accent is the dark
  // accent, which both Styles set to the page's ground, so the chip's "Recommended" vanished into its own fill.
  it.each(IDS)(
    "%s's good chip reads in a dark card and on a dark page (its words not its fill's colour)",
    (id) => {
      const css = withLook(lookRecord(id)!, () => houseCss(paletteOf(id)), id);
      const chip = ["ss-chip", "ss-good"];
      for (const chain of [
        [[":root"], ["ss-slide"], ["ss-card", "ss-dark"], chip],
        [[":root"], ["ss-slide", "ss-ground-dark"], chip],
        [[":root"], ["ss-slide", "ss-ground-dark"], ["ss-card", "ss-dark"], chip],
      ]) {
        const { color, background } = computed(css, chain);
        const where = `${id} ${chain.map((c) => c.join(".")).join(" ")}`;
        expect(color, where).toMatch(/^#[0-9A-F]{6}$/);
        expect(background, where).toMatch(/^#[0-9A-F]{6}$/);
        expect(color, where).not.toBe(background);
        expect(contrast(color!, background!), where).toBeGreaterThanOrEqual(4.5);
      }
      // The light page keeps the house chip: the ground's colour on the accent.
      const light = computed(css, [[":root"], ["ss-slide"], chip]);
      const slides = lookRecord(id)!.palette.slides;
      expect(light).toEqual({ color: slides.ground, background: slides.accent });
    }
  );

  // Review S2: a chart drawing its nth series from palette.series must be seen on the page's ground.
  it.each(IDS)(
    "%s's every chart series is at least 3:1 on its ground, the lead series first",
    (id) => {
      const { slides, series } = lookRecord(id)!.palette;
      expect(series!.length).toBeGreaterThanOrEqual(6);
      for (const c of series!)
        expect(contrast(c, slides.ground!), `${id} ${c}`).toBeGreaterThanOrEqual(3);
      expect(new Set(series!.map((c) => c.toUpperCase())).size).toBe(series!.length);
    }
  );

  it("Atlas's series lead with its ink and its red", () => {
    expect(lookRecord("atlas")!.palette.series!.slice(0, 2)).toEqual(["#111111", "#E3221B"]);
  });

  it("the chart examples include the four the brief names", () => {
    expect(CHART_EXAMPLES.map((e) => e.name)).toEqual(
      expect.arrayContaining([
        "example-bridge",
        "example-chart-reading-note",
        "example-chart-side-claims",
        "example-hero-exhibit",
      ])
    );
  });

  // Lesson 2: a warning that names a chart-bearing example is a blocker for these Styles; they have none at all.
  it.each(IDS)(
    "%s passes the publish check on the sample decks with no warning",
    (id) => {
      expect(lookSampleCheck(id, lookRecord(id)!)).toEqual({
        id: "slides_look_samples",
        ok: true,
      });
    },
    60_000
  );

  it.each(IDS)(
    "%s's poster cover reaches the HTML-only PPTX as shapes and words, not a picture",
    async (id) => {
      const kit = { ...KIT, look: id };
      const { deck } = rebuildDeck(batteryWritten(), kit);
      const parts = unzipSync(new Uint8Array(await deckPptx(deck, { ...htmlOnly, kit })));
      const cover = strFromU8(parts["ppt/slides/slide1.xml"]!);
      // The rule over each label is a shape in the title's colour; the title is a text run.
      const title = lookRecord(id)!.palette.slides.title!.slice(1);
      expect(cover).toMatch(new RegExp(`<p:sp>(?:(?!</p:sp>).)*<a:srgbClr val="${title}"`, "s"));
      const words = [...cover.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]).join("");
      expect(words).toContain("Global grid-scale battery storage outlook");
      expect(Object.keys(parts).filter((p) => /^ppt\/media\/.*\.(png|jpe?g)$/.test(p))).toEqual([]);
    }
  );
});

describe("their charts (F1: own chart colours, before-live-1; every kind in style-chart-colours.test.ts)", () => {
  it("Atlas, on a light ground and framing no page, draws its charts in its own colours (palette.charts: own)", () => {
    const atlas = lookRecord("atlas")!.palette.slides;
    expect(paletteOf("atlas").accent).toBe(atlas.seriesLead);
    expect(paletteOf("atlas").grey).toBe(atlas.seriesContext);
  });

  it("Noir, on a dark ground, draws its charts in its own colours (readable on the black), as any dark Style", () => {
    const noir = lookRecord("noir")!.palette.slides;
    expect(paletteOf("noir").accent).toBe(noir.seriesLead);
    expect(paletteOf("noir").paper).toBe(noir.ground);
    const { deck } = chartDeck({ ...GALLERY_KIT, look: "noir" }, { column: GALLERY.column! });
    expect(deck.slides[1]!.html).toContain(noir.seriesLead);
  });
});
