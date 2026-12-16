/**
 * The bold Classic kit (look study, 15 Nov), proved on the battery fixture's slides 3 and 9 written in the kit: embedded
 * faces measured by their own widths, units in their own small span, one emphasis per title, the label row and page
 * marker, bar rows drawn by code, the dark ground asked for and honoured as written, the under-fill finding,
 * the split cover. No model, no spend.
 */
import { describe, expect, it } from "vitest";
import { parseDocument } from "htmlparser2";
import { simpleSlideDoc } from "@simplesurface/shared";
import { hasWidthTable, measureIn, themeOnto } from "@simplesurface/shared/design";
import { readFacts, type Facts } from "../../slide-maker/facts.js";
import { paletteOf } from "../../slide-maker/theme.js";
import {
  assemblePage,
  coverHeroSize,
  dropSetOf,
  figureHtml,
  type Assembled,
  type Envelope,
} from "../assemble.js";
import { coverPage, framePage, houseCss, tokensOf } from "../frame.js";
import { Measurer } from "../fit.js";
import { deckMarker } from "../make.js";
import { KIT, PAGES, SOURCES, TITLE } from "./fixtures/battery-2026-11-15.js";

const facts = (): Facts => readFacts({ title: TITLE, sources: SOURCES });
const CALCS = /^(growth|cagr|pp|share|sum)$/;

/** A fixture page's envelope with `{written}` as tokens, calc operands too ("{sum 60% 20.4%}"). */
function envOf(f: Facts, p: { sources: readonly string[]; env: unknown }, edit = (s: string) => s) {
  const ref = (w: string) => {
    const hit = [...f.figures.values()].find(
      (x) => p.sources.includes(x.sourceId) && x.written === w
    );
    if (!hit) throw new Error(`no figure ${w}`);
    return hit.key;
  };
  let json = edit(JSON.stringify(p.env));
  json = json.replace(/"\{([^{}"]+)\}"/g, (_, w: string) => `"${ref(w)}"`);
  json = json.replace(/\{([^{}"]+)\}/g, (_, w: string) => {
    const [op, ...rest] = w.split(" ");
    return CALCS.test(op!) ? `{${op} ${rest.map(ref).join(" ")}}` : `{${ref(w)}}`;
  });
  return JSON.parse(json) as Envelope;
}

const assemble = (
  f: Facts,
  p: { sources: readonly string[]; env: unknown },
  edit?: (s: string) => string,
  drop?: Set<string>
): Assembled => {
  const env = envOf(f, p, edit);
  return assemblePage(
    env,
    { facts: f, palette: paletteOf("classic"), rowTitle: env.title, sources: p.sources },
    drop ? { drop } : {}
  );
};

describe("bold Classic: faces and measure", () => {
  it("Geist 300/400/600 and IBM Plex Mono 500 are embedded as data: woff2; the frame's CSP is unchanged", () => {
    const css = houseCss(paletteOf("classic"));
    const faces = css.match(/@font-face\{[^}]*\}/g) ?? [];
    expect(faces).toHaveLength(4);
    expect(faces.every((f) => /src:url\(data:font\/woff2;base64,/.test(f))).toBe(true);
    expect(css).not.toMatch(/url\((?!data:)/);
    expect(css.length).toBeGreaterThan(60_000);
    expect(simpleSlideDoc({ css }, { html: "" })).toContain(
      "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'"
    );
  });

  it("the fit check measures each weight and the mono with their own widths", () => {
    const t = "Grid batteries are a China-first market";
    expect(measureIn("Geist", t, 38, 300)).toBeLessThan(measureIn("Geist", t, 38, 600));
    expect(measureIn("IBM Plex Mono", "iiii", 12, 500)).toBe(
      measureIn("IBM Plex Mono", "MMMM", 12, 500)
    );
    const m = new Measurer(houseCss(paletteOf("classic")));
    const h = (html: string) => m.bodyHeight(parseDocument(html), 600);
    // A kicker set as an h2 is a kicker (one heading style); body headings are one size.
    expect(h('<h2 class="ss-kicker">China share</h2>')).toBe(
      h('<p class="ss-kicker">China share</p>')
    );
    expect(h("<h2>A heading</h2>")).toBe(h("<h3>A heading</h3>"));
  });
});

describe("bold Classic: slide 3 in the kit", () => {
  it("assembles with no failure: hero with its unit in ss-unit, bar rows, the strip; it fills its box", () => {
    const f = facts();
    const p = assemble(f, KIT.p3);
    expect(p.failures).toEqual([]);
    expect(p.body).toMatch(/<span class="fig"[^>]*>126\.1<\/span><span class="ss-unit">GW<\/span>/);
    // Bar rows: a track, the focus bar in the lead colour, each value with its "%" small after it.
    expect(p.body).toMatch(/style="fill:var\(--track\)"/);
    expect(p.body).toMatch(/style="fill:var\(--lead\)"/);
    expect(p.body).toMatch(/>60<\/tspan><tspan[^>]*>%<\/tspan>/);
    expect(p.body).toContain(">Share of global installed capacity</text>");
    expect(p.fit.fill).toBeGreaterThanOrEqual(0.75);
    expect(p.fit.scale).toBe(1);
    expect(p.titleHtml).toBe(
      "Grid batteries are a <em>China-first market</em>; the US and Europe trail far behind."
    );
  });

  it("code writes the hero's unit in its span; a unit span typed after the token is code's and comes out, a wrong one is a soft finding (probe H2)", () => {
    const f = facts();
    const p = assemble(f, KIT.p3, (s) => s.replace('<span class=\\"ss-unit\\">GW</span>', ""));
    expect(p.failures).toEqual([]);
    expect(p.body).toMatch(/>126\.1<\/span><span class="ss-unit">GW<\/span><\/div>/);
    // The kit's own "GW" span after the token: code's word, written once.
    expect(assemble(f, KIT.p3).body.match(/>GW</g)).toHaveLength(1);
    const wrong = assemble(f, KIT.p3, (s) => s.replace('ss-unit\\">GW<', 'ss-unit\\">MW<'));
    expect(wrong.failures.map((x) => [x.soft, x.text])).toEqual([
      [
        "units",
        expect.stringMatching(/"MW" was typed beside \{S3:n\d+\}, but its source gives it as GW/),
      ],
    ]);
    expect(wrong.body).toMatch(/>126\.1<\/span><span class="ss-unit">GW<\/span><\/div>/);
    expect(wrong.body).not.toContain("MW");
    // The last resort removes nothing for it: a soft finding is never a deletion.
    const kept = assemble(
      f,
      KIT.p3,
      (s) => s.replace('ss-unit\\">GW<', 'ss-unit\\">MW<'),
      dropSetOf(wrong.failures)
    );
    expect(kept.body).toMatch(/>126\.1<\/span><span class="ss-unit">GW<\/span><\/div>/);
    expect(kept.body).toBe(wrong.body);
  });

  it("one emphasis per title: a second <em> reads plain", () => {
    const f = facts();
    const p = assemble(f, KIT.p3, (s) =>
      s.replace("the US and Europe trail", "<em>the US and Europe</em> trail")
    );
    expect(p.titleHtml.match(/<em>/g)).toHaveLength(1);
    expect(p.titleHtml).toContain("<em>China-first market</em>; the US and Europe trail");
  });

  it("the frame: label row with its number and the deck's marker, a hairline, and the page marker", () => {
    const f = facts();
    const p = assemble(f, KIT.p3);
    const html = framePage({
      ...p,
      page: 3,
      total: 11,
      marker: deckMarker(TITLE),
      ground: p.ground.got,
    });
    expect(deckMarker(TITLE)).toBe("Global grid-scale battery storage outlook");
    expect(html).toContain(
      '<div class="ss-labelrow"><span class="ss-lab"><span class="ss-n">03</span>Regional concentration</span><span class="ss-marker">Global grid-scale battery storage outlook</span></div>'
    );
    expect(html).toContain('<div class="ss-page">03 / 11</div>');
  });
});

describe("bold Classic: the dark ground", () => {
  it("slide 9 asks for it and gets it (no table, few words); its charts and cards read through the dark tokens", () => {
    const f = facts();
    const p = assemble(f, KIT.p9);
    // fix-chart-density-2 (item 4): its two-bar chart is thin, a hint for the reviewer only; nothing is sent back.
    expect(p.failures.map((x) => [x.soft, x.text.replace(/:.*/, "")])).toEqual([
      ["hint", "chart c1"],
    ]);
    expect(p.failures[0]!.text).toMatch(/a thin chart: it draws 2 values/);
    expect(p.ground).toEqual({ asked: "dark", got: "dark" });
    expect(framePage({ ...p, page: 9, ground: p.ground.got })).toContain(
      '<section class="ss-slide ss-ground-dark">'
    );
    expect(houseCss(paletteOf("classic"))).toMatch(/\.ss-ground-dark\{--title:var\(--d-title\)/);
  });

  it("honoured as written: a table or many words keep the dark ground the page asked for, and the fix round hears nothing of it", () => {
    const f = facts();
    const table = assemble(f, KIT.p9, (s) =>
      s.replace(
        '<div class=\\"ss-grid-2\\">',
        '<table class=\\"ss-table\\"><tr><td>A</td></tr></table><div class=\\"ss-grid-2\\">'
      )
    );
    expect(table.ground).toEqual({ asked: "dark", got: "dark" });
    expect(table.failures.filter((x) => /dark/i.test(x.text))).toEqual([]);
    const long = assemble(f, KIT.p9, (s) =>
      s.replace("Revenue starts later.", "Revenue starts later. ".repeat(12))
    );
    expect(long.ground.got).toBe("dark");
  });
});

describe("bold Classic: fill, sanitiser, cover, theme", () => {
  it("under-fill is a hint for the reviewer (slide 2 as made filled about half its box)", () => {
    const f = facts();
    const p = assemble(f, PAGES.p2);
    // Pass 2: the measure is the empty band a reader sees, not the words' height.
    const empty = p.failures.filter((x) => /with nothing to read in it/.test(x.text));
    expect(empty).toHaveLength(1);
    expect(empty[0]!.soft).toBe("hint");
    expect(p.fit.fill).toBeLessThan(0.65);
    expect(p.fit.band).toBeGreaterThan(0.2 * p.fit.box);
  });

  it("a card paints, so it is never sized by inline style; a typed '01' fails (ss-points numbers by CSS counter)", () => {
    const f = facts();
    const p = assemble(f, {
      sources: ["S6"],
      env: {
        title: "T",
        html: '<div class="ss-card" style="width:62%">A</div><ol class="ss-points"><li>01 Do this first.</li></ol>',
      },
    });
    expect(p.body).toContain('<div class="ss-card">A</div>');
    expect(p.failures.some((x) => /types "01"/.test(x.text))).toBe(true);
    expect(houseCss(paletteOf("classic"))).toContain("content:counter(pt,decimal-leading-zero)");
  });

  it("the split cover: the meta rows, and one hero figure written by code with its unit", () => {
    const f = facts();
    const ref = [...f.figures.values()].find(
      (x) => x.sourceId === "S3" && x.written === "126.1"
    )!.key;
    const hero = figureHtml(ref, f)!;
    expect(hero).toMatch(
      /^<span class="fig" data-fig="S3:n\d+" data-src="S3">126\.1<\/span><span class="ss-unit">GW<\/span>$/
    );
    const html = coverPage({
      title: TITLE,
      subtitleHtml: null,
      kicker: "For investment committee",
      date: "15 November 2026",
      source: "Source: X.",
      hero: { html: hero, label: "Cumulative grid-scale battery storage" },
      meta: [{ label: "Sources", value: "9 cited" }],
    });
    expect(html).toContain('<div class="ss-cover-main">');
    expect(html).toContain('<div class="ss-hero-value"><span class="fig"');
    expect(html).toContain('<dl class="ss-meta"><dt>Sources</dt> <dd>9 cited</dd></dl>');
  });

  it("the theme's slides block carries the tokens; a published colour replaces its default, the rest stay", () => {
    const base = paletteOf("classic");
    expect(tokensOf(base).accentInk).toBe("#11766D");
    const laid = themeOnto(base, { slides: { accent: "#123456" } });
    expect(tokensOf(laid).accent).toBe("#123456");
    expect(tokensOf(laid).darkGround).toBe("#0B1730");
    // Small accent text uses accent-ink (5.5:1), never the 3.45:1 accent.
    expect(houseCss(base)).toMatch(/\.ss-kicker\{[^}]*color:var\(--accent-ink\)/);
  });
});

describe("bold Classic: edges (review)", () => {
  it("a ground written oddly never fails the reply: 'Dark' is the ask, anything else the light ground", () => {
    const f = facts();
    for (const [g, want] of [
      ["Dark", "dark"],
      [" dark ", "dark"],
      ["navy", "light"],
      ["", null],
      [null, null],
    ] as const) {
      const p = assemble(f, KIT.p9, (s) =>
        s.replace('"ground":"dark"', `"ground":${JSON.stringify(g)}`)
      );
      expect(p.ground.asked).toBe(want);
      expect(p.failures.filter((x) => !x.soft)).toEqual([]);
    }
  });

  it("bar rows: too many bars for the slot go to the fix round; rates are not drawn on a share track", () => {
    const f = facts();
    const many = assemble(f, KIT.p9, (s) =>
      s.replace(
        '{"label":"Installed fleet","value":{"ref":"{1,280}"}}',
        Array.from(
          { length: 11 },
          (_, i) => `{"label":"Fleet ${String.fromCharCode(65 + i)}","value":{"ref":"{1,280}"}}`
        ).join(",")
      )
    );
    expect(many.failures.some((x) => /12 bars do not fit/.test(x.text))).toBe(true);
    // Two shares on the 0-100% track: 60% fills 60% of it.
    const p3 = assemble(f, KIT.p3);
    const bars = [...p3.body.matchAll(/<rect x="[0-9.]+" y="[0-9.]+" width="([0-9.]+)"/g)].map(
      (m) => Number(m[1])
    );
    expect(bars[1]! / bars[0]!).toBeCloseTo(0.6, 2);
  });

  it("a hero value wider than its box is a soft finding (a figure that may not wrap must fit across too)", () => {
    const f = facts();
    const p = assemble(f, KIT.p3, (s) =>
      s
        .replace('style=\\"flex:2\\"', 'style=\\"flex:1\\"')
        .replace('style=\\"flex:3\\"', 'style=\\"flex:4\\"')
    );
    expect(p.fit.wide).toBe(1);
    expect(p.failures.map((x) => x.text)).toContain(
      "1 hero or tile values run wider than their box: give the value more room (a wider column) or show it as a tile"
    );
    expect(assemble(f, KIT.p3).fit.wide).toBeUndefined();
  });

  it("a long deck title sets smaller on the cover", () => {
    const long = "A long deck title that runs past sixty-four characters on the cover for sure";
    expect(
      coverPage({ title: long, subtitleHtml: null, kicker: "", date: "", source: "" })
    ).toContain('<h1 class="ss-title ss-long">');
    expect(
      coverPage({ title: TITLE, subtitleHtml: null, kicker: "", date: "", source: "" })
    ).toContain('<h1 class="ss-title">');
  });
});

describe("review of #1138/#1139: the kit's own findings", () => {
  it("the deck's marker drops a title's figures as it drops its years ('Top 10 …')", () => {
    expect(deckMarker("Top 10 battery makers 2025")).toBe("Top battery makers");
    expect(deckMarker(TITLE)).toBe("Global grid-scale battery storage outlook");
  });

  it("the cover hero is set at the largest size that fits its column, or not at all", () => {
    const f = readFacts({
      title: "t",
      sources: [
        {
          id: "S1",
          title: "x",
          text: "Storage reached 126.1 GW. Revenue reached EUR 1,234.5 million in 2025. Sales hit EUR 1,234,567.8 million.",
        },
      ],
    });
    const ref = (w: string) => [...f.figures.values()].find((x) => x.written.includes(w))!.key;
    expect(coverHeroSize(ref("126.1"), f)).toBe(88);
    expect(coverHeroSize(ref("1,234.5"), f)).not.toBe(88);
    expect(coverHeroSize(ref("1,234,567.8"), f)).toBe(48);
  });

  it("the cover hero's label types no figure; the meta row says the day it was made", async () => {
    const { coverHeroOf } = await import("../make.js");
    const f = facts();
    const ref = [...f.figures.values()].find((x) => x.written === "126.1")!.key;
    f.declared.set(ref, { ref, label: "Up 30% on 2023", quote: "q" });
    expect(coverHeroOf([ref], f)).toBeNull();
    f.declared.set(ref, { ref, label: "Cumulative grid-scale storage", quote: "q" });
    expect(coverHeroOf([ref], f)).toMatchObject({
      label: "Cumulative grid-scale storage",
      size: 88,
    });
    const { buildLines } = await import("../words.js");
    expect(buildLines().cover_asof).toBe("Made on");
  });

  it("the last resort with nothing to drop shows the page as it passed: its dark ground, no finding", () => {
    const f = facts();
    const p = assemble(f, KIT.p9, undefined, new Set());
    expect(p.ground).toEqual({ asked: "dark", got: "dark" });
    expect(p.failures).toEqual([]);
  });

  it("a chart inside a dark card on a light page draws on the dark palette", () => {
    const f = facts();
    const p4 = (wrap: boolean) =>
      assemble(f, PAGES.p4, (s) =>
        wrap
          ? s
              .replace(
                '<div data-chart=\\"c1\\"',
                '<div class=\\"ss-card ss-dark\\"><p>Packs</p><div data-chart=\\"c1\\"'
              )
              .replace('style=\\"height:340px\\"></div>', 'style=\\"height:340px\\"></div></div>')
          : s
      );
    const t = tokensOf(paletteOf("classic"));
    expect(p4(false).body).toContain(t.seriesLead);
    expect(p4(true).body).toContain(t.darkSeriesLead);
  });

  it("the house width tables are simpleslides' only: a .pptx naming Geist measures as before", () => {
    expect(hasWidthTable("Geist")).toBe(false);
    expect(hasWidthTable("IBM Plex Mono")).toBe(false);
    expect(measureIn("Geist", "Grid batteries", 38, 300)).not.toBe(
      measureIn("Arial", "Grid batteries", 38, 300)
    );
  });
});
