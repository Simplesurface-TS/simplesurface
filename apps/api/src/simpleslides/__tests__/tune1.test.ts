/**
 * simpleslides tuning pass 1, proved on the first real deck (15 Nov, battery storage; fixtures/battery-2026-11-15.ts):
 * units on every figure, nothing cut off, the cover's figures sourced, clean source names, and the look (title
 * emphasis, one heading style). No model, no spend.
 */
import { describe, expect, it } from "vitest";
import { parseDocument } from "htmlparser2";
import { readFacts, type Facts } from "../../slide-maker/facts.js";
import { paletteOf } from "../../slide-maker/theme.js";
import {
  assemblePage,
  coverSubtitle,
  dropSetOf,
  sourceName,
  titleParts,
  type Assembled,
  type Envelope,
} from "../assemble.js";
import { BODY_W, coverPage, framePage, houseCss } from "../frame.js";
import { Measurer } from "../fit.js";
import { checkLines, writePrompt } from "../words.js";
// Imported with the file, not inside the test: the maker's module graph (the plan, the examples' kit) takes seconds to
// load on a busy machine, past a test's own 10 s.
import { keepFirst } from "../make.js";
import { PAGES, SOURCES, THESIS, TITLE } from "./fixtures/battery-2026-11-15.js";

const facts = (): Facts => readFacts({ title: TITLE, sources: SOURCES });

/** The ref of the figure its source writes `written`, among `sources`. */
function refOf(f: Facts, written: string, sources: readonly string[]): string {
  const hit = [...f.figures.values()].find(
    (x) => sources.includes(x.sourceId) && x.written === written
  );
  if (!hit)
    throw new Error(
      `no figure "${written}" in ${sources.join(",")}: ${[...f.figures.values()]
        .filter((x) => sources.includes(x.sourceId))
        .map((x) => x.written)
        .join(" | ")}`
    );
  return hit.key;
}

/** A fixture page's envelope with its `{written}` placeholders as tokens ({S3:n1}) and chart refs ("S3:n2"). */
function envOf(f: Facts, page: keyof typeof PAGES, edit: (json: string) => string = (s) => s) {
  const p = PAGES[page];
  let json = edit(JSON.stringify(p.env));
  json = json.replace(/"\{([^{}"]+)\}"/g, (_, w: string) => `"${refOf(f, w, p.sources)}"`);
  json = json.replace(/\{([^{}"]+)\}/g, (m, w: string) =>
    /^[A-Za-z]\d+:n\d+$|^(growth|cagr|pp|share|sum) /.test(w) ? m : `{${refOf(f, w, p.sources)}}`
  );
  return { env: JSON.parse(json) as Envelope, sources: p.sources };
}

const assemble = (
  f: Facts,
  e: { env: Envelope; sources: readonly string[] },
  drop?: ReturnType<typeof dropSetOf>
): Assembled =>
  assemblePage(
    e.env,
    { facts: f, palette: paletteOf("classic"), rowTitle: e.env.title, sources: e.sources },
    drop ? { drop } : {}
  );

/** A page's words as a reader sees them (tags out, entities as characters). */
const words = (html: string) =>
  html
    .replace(/<svg[\s\S]*?<\/svg>/g, " ")
    .replace(/<\/?(?:span|em|strong)\b[^>]*>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

describe("tuning pass 1, item 1: units on every figure", () => {
  it("the cause: the facts carry currency, % and scale but no GW or /kWh; the model is shown the unit after the mark", () => {
    const f = facts();
    expect([...f.figures.values()].map((x) => x.written)).toEqual(
      expect.arrayContaining(["126.1", "890", "2,600", "1,280", "USD 150", "USD 52", "60%"])
    );
    const s3 = f.items.find((i) => i.sourceId === "S3")!.text;
    expect(s3).toMatch(/126\.1 \[S3:n\d+\] GW/);
    // One owner for units (16 Nov): the model writes the token only, and code writes the whole figure with its unit.
    expect(writePrompt()).toMatch(/Write the token only, never a unit/);
    expect(writePrompt()).not.toMatch(/If you write it, write it as the facts give it/);
    expect(writePrompt()).not.toContain('{A3:n1}<span class="ss-unit">GW</span>');
  });

  it("slide 3: the tile '126.1' (no unit written) reads '126.1 GW': code writes the unit, and no fix round is spent on it", () => {
    const f = facts();
    const p = assemble(f, envOf(f, "p3"));
    // At tile size code writes it in its own small span.
    expect(p.body).toMatch(/>126\.1<\/span><span class="ss-unit">GW<\/span>/);
    expect(p.failures.filter((x) => /unit/.test(x.text))).toEqual([]);
    // Typed by the model too, it is code's word: written once, in code's span.
    const own = assemble(
      f,
      envOf(f, "p3", (s) => s.replace("{126.1}<", "{126.1} GW<"))
    );
    expect(own.body).toMatch(/>126\.1<\/span><span class="ss-unit">GW<\/span><\/div>/);
    expect(own.body.match(/GW/g)).toHaveLength(1);
    expect(own.failures.filter((x) => /unit/.test(x.text))).toEqual([]);
  });

  it("slide 9: the tile '890' reads '890 GW' (code writes the unit, small); the bars are drawn with their GW", () => {
    const f = facts();
    const p = assemble(f, envOf(f, "p9"));
    expect(p.body).toMatch(/>890<\/span><span class="ss-unit">GW<\/span>/);
    expect(p.failures.filter((x) => !x.soft)).toEqual([]);
    // Bar rows (the kit's bar_ranked) write each value's unit from its source: "2,600" then a small " GW".
    expect(p.body).toMatch(/>2,600<\/tspan><tspan[^>]*> GW<\/tspan>/);
    expect(p.body).toMatch(/>1,280<\/tspan><tspan[^>]*> GW<\/tspan>/);
  });

  it("slides 2, 4 and 11: '~150', '790', '1,200–1,500' get GW; a currency figure gets its per-unit", () => {
    const f = facts();
    const p2 = words(assemble(f, envOf(f, "p2")).body);
    expect(p2).toContain("~150 GW");
    expect(p2).toContain("1,200–1,500 GW by 2030");
    expect(p2).toContain("790 GW by 2030");
    expect(words(assemble(f, envOf(f, "p4")).body)).toContain(
      "fall from USD 150/kWh in 2020 to USD 52/kWh by 2030"
    );
    expect(words(assemble(f, envOf(f, "p11")).body)).toContain(
      "fell from USD 18/MWh to 6.25/MWh within"
    );
  });

  it("a figure from a table column in GW gets its unit too (the column says it, the cell does not)", () => {
    const f = readFacts({
      title: "t",
      sources: [
        {
          id: "S1",
          title: "x",
          text: [
            "Capacity by region.",
            "",
            "| Region | Capacity 2024 (GW) |",
            "|---|---|",
            "| China | 75.6 |",
            "| US | 25.7 |",
          ].join(String.fromCharCode(10)),
          publisher: "P",
        },
      ],
    });
    const key = [...f.figures.values()][0]!.key;
    const tile = assemble(f, {
      env: {
        title: "T",
        html: `<div class="ss-tile"><div class="ss-tile-value">{${key}}</div></div>`,
      },
      sources: ["S1"],
    });
    // At tile size code writes it in its own small span, as the kit sets a unit there.
    expect(tile.body).toMatch(/>75\.6<\/span><span class="ss-unit">GW<\/span>/);
  });

  it("a wrong unit, or a unit after a figure that has none, is code's word: taken out, a soft finding, never a deletion (probe)", () => {
    const f = facts();
    const gw = [...f.figures.values()].find((x) => x.written === "126.1")!.key;
    const china = [...f.figures.values()].find((x) => x.written === "60%")!.key;
    const page = (html: string, drop?: ReturnType<typeof dropSetOf>) =>
      assemble(f, { env: { title: "T", label: "L", html }, sources: ["S3"] }, drop);
    const html = `<p>Storage reached {${gw}} MW worldwide.</p><p>China leads.</p>`;
    const wrong = page(html);
    expect(wrong.failures.filter((x) => !x.soft)).toEqual([]);
    const said = (a: { failures: { soft?: string; text: string }[] }) =>
      a.failures.filter((x) => x.soft !== "fit" && x.soft !== "hint").map((x) => [x.soft, x.text]);
    expect(said(wrong)).toEqual([
      [
        "units",
        expect.stringMatching(/"MW" was typed beside \{S3:n\d+\}, but its source gives it as GW/),
      ],
    ]);
    expect(words(wrong.body)).toBe("Storage reached 126.1 GW worldwide. China leads.");
    const kept = page(html, dropSetOf(wrong.failures));
    expect(words(kept.body)).toBe("Storage reached 126.1 GW worldwide. China leads.");
    const extra = page(`<p>China holds {${china}} GW of the fleet.</p>`);
    expect(said(extra)).toEqual([
      [
        "units",
        expect.stringMatching(/"GW" was typed beside \{S3:n\d+\}, but its source gives it as %/),
      ],
    ]);
    expect(words(extra.body)).toBe("China holds 60% of the fleet.");
  });

  it("a unit said with 'per' or as a long word is the source's: code writes it once, as the source does", () => {
    const f = facts();
    const ok = assemble(
      f,
      envOf(f, "p4", (s) => s.replace("{USD 150}", "{USD 150} per kWh"))
    );
    expect(ok.failures.filter((x) => !x.soft)).toEqual([]);
    expect(ok.failures.filter((x) => x.soft === "units")).toEqual([]);
    expect(words(ok.body)).toContain("USD 150/kWh in 2020");
    expect(words(ok.body)).not.toContain("per kWh");
    const p3 = assemble(
      f,
      envOf(f, "p3", (s) => s.replace("{126.1}<", "{126.1} gigawatts<"))
    );
    expect(p3.failures.filter((x) => !x.soft)).toEqual([]);
    expect(p3.body).not.toContain("gigawatts");
  });

  it("a unit after a figure's bold reads as its own ('<b>{ref}</b> GW' is not written twice) (probe M3)", () => {
    const f = facts();
    const gw = [...f.figures.values()].find((x) => x.written === "126.1")!.key;
    const p = assemble(f, {
      env: { title: "T", label: "L", html: `<p><b>{${gw}}</b> GW of storage is installed.</p>` },
      sources: ["S3"],
    });
    expect(p.failures.filter((x) => !x.soft)).toEqual([]);
    expect(words(p.body)).toBe("126.1 GW of storage is installed.");
  });
});

describe("tuning pass 1, item 2: nothing cut off", () => {
  it("the box: every view draws the page at one 1280 × 720 size, the body clipped at its box (overflow, as since slice 1)", () => {
    const css = houseCss(paletteOf("classic"));
    expect(css).toMatch(/body\{width:1280px;height:720px;overflow:hidden/);
    expect(css).toMatch(/\.ss-body\{[^}]*width:1152px;max-height:468px;overflow:hidden/);
  });

  it("slide 9 as made: set in the kit (Geist 16px, the model's inline padding dropped) it fits its box, its last sentence whole", () => {
    const f = facts();
    const page = assemble(f, envOf(f, "p9"));
    // The screenshot's body ran about 516 px in Arial 17px; in the kit it measures under its box less the headroom.
    expect(page.fit.height).toBeLessThanOrEqual(page.fit.box - 20);
    expect(page.fit.scale).toBe(1);
    const html = framePage({ ...page, page: 9, scale: page.fit.scale, ground: page.ground.got });
    expect(words(html)).toContain("connection certainty is a prerequisite for committing capital.");
    expect(html).not.toContain("ss-fit");
  });

  it("much too tall: the fix round hears it (soft); after it, nothing is dropped and the body is drawn to fit", () => {
    const f = facts();
    const long = Array.from(
      { length: 16 },
      () =>
        "<p>Interconnection queues keep growing faster than the grid can absorb new storage, and every project waits.</p>"
    ).join("");
    const e = envOf(f, "p9", (s) =>
      s.replace("{890}<", "{890} GW<").replace('</div></div>"', `${long}</div></div>"`)
    );
    const first = assemble(f, e);
    const tall = first.failures.filter((x) => /px tall and its box is [0-9]+ px/.test(x.text));
    expect(tall).toHaveLength(1);
    expect(tall[0]!.soft).toBe("fit");
    const last = assemble(f, e, dropSetOf(first.failures));
    expect(last.failures).toEqual([]);
    expect(words(last.body)).toContain("committing capital.");
    expect(last.fit.scale).toBeLessThan(1);
  });

  it("a page that fits is drawn as written; a half-empty one says so in its fill (slide 2)", () => {
    const f = facts();
    const p2 = assemble(f, envOf(f, "p2"));
    expect(p2.fit.scale).toBe(1);
    expect(p2.fit.fill).toBeLessThan(0.7);
    expect(framePage({ ...p2, page: 2, scale: p2.fit.scale, ground: p2.ground.got })).not.toContain(
      "ss-fit"
    );
  });
});

describe("tuning pass 1, item 3: the cover's figures sourced", () => {
  it("slide 1: a sentence that types a figure no fact states is not shown; code never cuts it into clauses", () => {
    const f = facts();
    // "790–1,500 GW" is no one fact (790 GW and 1,200–1,500 GW are two): the sentence is shown whole or not at all.
    expect(coverSubtitle(THESIS, f)).toBeNull();
    const cover = coverPage({
      title: TITLE,
      subtitleHtml: null,
      kicker: "For investment committee",
      date: "15 November 2026",
      source: "",
    });
    // No sentence, no source line: the cover is as before, its date where it was.
    expect(cover).not.toContain("ss-foot");
    expect(cover).toContain('<div class="ss-date">15 November 2026</div>');
  });

  it("a sentence whose every figure is stated reads with them, sourced; one with none is shown as written", () => {
    const f = facts();
    const sub = coverSubtitle("Storage reached 126.1 GW of installed capacity worldwide.", f)!;
    expect(words(sub.html)).toBe("Storage reached 126.1 GW of installed capacity worldwide.");
    expect(sub.html).toMatch(/<span class="fig" data-fig="S3:n\d+"/);
    expect(sub.source).toBe(
      "Source: Global Progress Toward Renewable Electricity: Tracking the Role of Solar (Version 5)."
    );
    const sourced = coverPage({
      title: TITLE,
      subtitleHtml: sub.html,
      kicker: "For investment committee",
      date: "15 November 2026",
      source: sub.source,
    });
    expect(sourced).toContain('<section class="ss-slide ss-cover ss-sourced">');
    expect(sourced).toContain(
      '<footer class="ss-foot"><div class="ss-source">Source: Global Progress Toward Renewable Electricity'
    );
    const plain = coverSubtitle("Returns hinge on policy support and supply-chain risks.", f)!;
    expect(plain.refs).toEqual([]);
    expect(plain.source).toBe("");
    expect(coverSubtitle("Up 999 GW.", f)).toBeNull();
  });
});

describe("tuning pass 1, item 4: source names clean on slides", () => {
  it("page-title noise goes; the document's own name stays", () => {
    // The site's domain, as the only name left, is written as a name (17 Nov r3).
    expect(sourceName("Search for All Records | OSTI.GOV")).toBe("OSTI");
    expect(
      sourceName(
        "Article Grid connection barriers to renewable energy deployment in the United States"
      )
    ).toBe("Grid connection barriers to renewable energy deployment in the United States");
    expect(
      sourceName(
        "Status and prospects of lithium iron phosphate manufacturing in the lithium battery industry | MRS Communications | Springer Nature Link"
      )
    ).toBe(
      "Status and prospects of lithium iron phosphate manufacturing in the lithium battery industry"
    );
    expect(sourceName("Battery energy storage comes of age | Wood Mackenzie")).toBe(
      "Battery energy storage comes of age"
    );
    expect(sourceName("Euromonitor")).toBe("Euromonitor");
    expect(
      sourceName("Review Article How to build a state-of-the-art battery energy storage system")
    ).toBe("How to build a state-of-the-art battery energy storage system");
  });

  it("a name cut short ends the line with its ellipsis, not '….'", () => {
    const f = facts();
    const long =
      "Battery Energy Storage Systems: Energy Market Review, Challenges, and Opportunities in Frequency Control Ancillary Services Worldwide";
    const ff = readFacts({
      title: TITLE,
      sources: [{ id: "S1", title: long, text: "About 890 GW of storage." }],
    });
    const p = assemble(ff, {
      env: { title: "T", html: `<p>{${[...ff.figures.values()][0]!.key}} GW</p>` },
      sources: ["S1"],
    });
    expect(p.source).toMatch(/…$/);
    expect(f).toBeTruthy();
  });

  it("slide 9's source line", () => {
    const f = facts();
    const p = assemble(f, envOf(f, "p9"));
    // 28 Nov (3.5.10): its two bars show code's gap (2.0×), a figure code worked out: the foot says so.
    expect(p.body).toContain(">2.0×</text>");
    expect(p.source).toBe(
      "Sources: Grid connection barriers to renewable energy deployment in the United States; OSTI; Impact Of FERC Policies On New Generator Interconnection Efficiency. Growth rates, shares, ratios and totals calculated from these figures."
    );
  });
});

describe("tuning pass 1, item 5: the look", () => {
  it("a title's key words in <em> are kept as emphasis; its words and checks are the same", () => {
    const f = facts();
    const p = assemble(
      f,
      envOf(f, "p3", (s) =>
        s.replace("China, the US and Europe dominate", "China, the US and Europe <em>dominate</em>")
      )
    );
    expect(p.titleHtml).toBe(
      "China, the US and Europe <em>dominate</em> global grid-scale battery storage capacity."
    );
    expect(titleParts("<em>A</em> b <script>x</script>")).toEqual([
      { text: "A", em: true },
      { text: " b x", em: false },
    ]);
    expect(houseCss(paletteOf("classic"))).toMatch(
      /\.ss-title em\{font-style:normal;font-weight:600;color:var\(--accent\)\}/
    );
    // A body's <em> stays the browser's italics (today's decks unchanged); emphasis in the body is the ss-key class.
    expect(houseCss(paletteOf("classic"))).not.toMatch(/\.ss-body em/);
  });

  it("one heading style: an h2 marked ss-kicker sets as a kicker (slides 6 and 8), and body headings are one size", () => {
    const m = new Measurer(houseCss(paletteOf("classic")), "Arial");
    const h = (html: string) => m.bodyHeight(parseDocument(html), 600);
    expect(h('<h2 class="ss-kicker">China share</h2>')).toBe(
      h('<div class="ss-kicker">China share</div>')
    );
    expect(h("<h2>A heading</h2>")).toBe(h("<h3>A heading</h3>"));
    expect(h("<h3>A heading</h3>")).toBe(h("<h4>A heading</h4>"));
  });

  it("the new check sentences are the Bench's", () => {
    const w = checkLines();
    expect(w.unit_wrong).toContain("{{token}}");
    expect(w.unit_extra).toContain("{{written}}");
    expect(w.too_tall).toContain("{{max}}");
  });
});

describe("tuning pass 1: bars come only from code's charts (look study, 15 Nov)", () => {
  const body = (html: string) => {
    const f = facts();
    return assemble(f, {
      env: { title: "Interconnection is the bottleneck", label: "Grid", html },
      sources: ["S6"],
    }).body;
  };

  it("a percent width (a hand-drawn bar) is never kept; what the allowlist keeps stays as written", () => {
    const out = body(
      '<div class="ss-row"><div style="width:62%;height:24px;background:var(--accent)"></div></div>' +
        '<div class="ss-dark" style="width:62%;padding:4px 30%">Active requests</div>'
    );
    expect(out).not.toMatch(/62%/);
    expect(out).not.toMatch(/30%/);
    // Code no longer unpaints an empty box (16 Nov): its allowed height and theme fill are the model's.
    expect(out).toContain('<div style="height:24px;background:var(--accent)"></div>');
    expect(out).toContain('<div class="ss-dark">Active requests</div>');
  });

  it("data-sized rows and grids, and slab borders, are dropped; layout ratios stay", () => {
    const out = body(
      '<div class="ss-row"><div style="flex:62">A</div><div style="flex:38">B</div></div>' +
        '<div style="display:grid;grid-template-columns:62fr 38fr">C</div>' +
        '<div style="border-left:300px solid var(--accent)">D</div>' +
        '<div class="ss-row"><div style="flex:2">E</div><div class="ss-grow">F</div></div>' +
        '<div style="display:grid;grid-template-columns:2fr 1fr;border-left:4px solid var(--accent)">G</div>'
    );
    expect(out).not.toMatch(/flex:62|flex:38|62fr|300px/);
    expect(out).toContain('style="flex:2"');
    expect(out).toContain("grid-template-columns:2fr 1fr");
    expect(out).toContain("border-left:4px solid var(--accent)");
  });
});

describe("tuning pass 1: what a painted box keeps (review)", () => {
  it("a painted box keeps its small flex ratio; a box around a chart slot keeps its paint", () => {
    const f = facts();
    const out = assemble(f, {
      env: {
        title: "Interconnection is the bottleneck",
        label: "Grid",
        html: '<div class="ss-row"><div class="ss-tile" style="flex:2;width:62%">Tile</div><div class="ss-panel ss-tint"><div data-chart="c9" style="height:200px"></div></div></div>',
      },
      sources: ["S6"],
    }).body;
    expect(out).toContain('<div class="ss-tile" style="flex:2">Tile</div>');
    expect(out).toContain('<div class="ss-panel ss-tint">');
  });
});

describe("the fix round's reply is the page unless it has more hard figure failures", () => {
  it("the first reply is kept only when the fix round's has more hard failures; soft findings never decide it", () => {
    const soft = { failures: [{ text: "too tall", soft: "fit" as const }] };
    const hard = { failures: [{ text: "typed" }] };
    const hard2 = { failures: [{ text: "typed" }, { text: "not a fact" }] };
    const clean = { failures: [] };
    expect(keepFirst(soft, hard)).toBe(true);
    expect(keepFirst(hard, hard2)).toBe(true);
    expect(keepFirst(soft, clean)).toBe(false);
    expect(keepFirst(hard, hard)).toBe(false);
    expect(keepFirst(hard, soft)).toBe(false);
    expect(keepFirst(clean, soft)).toBe(false);
  });
});

describe("review of #1138/#1139: no box drawn as long as a figure says (H1 probes)", () => {
  const body = (html: string) => {
    const f = facts();
    return assemble(f, { env: { title: "Grid", label: "Share", html }, sources: ["S3"] }).body;
  };
  const NO_LENGTH = /width|flex-basis|padding|margin|letter-spacing|font-size|620px|62%|20%/;

  it.each([
    [
      "a sized parent with a painted child",
      '<div class="ss-col"><div style="width:62%"><div class="ss-tile">China</div></div><div style="width:20%"><div class="ss-tile">US</div></div></div>',
    ],
    [
      "an hr rule as a bar",
      '<p>China</p><hr class="ss-rule" style="height:24px;width:62%"><p>US</p>',
    ],
    ["an empty div.ss-rule", '<div class="ss-rule" style="height:24px;width:62%"></div><p>x</p>'],
    ["a border-top bar", '<div style="width:62%;border-top:6px solid var(--accent)">China</div>'],
    [
      "a hollow border box",
      '<div style="width:62%;height:40px;border:6px solid var(--accent)">China</div>',
    ],
    [
      "px grid columns",
      '<div style="display:grid;grid-template-columns:620px 1fr"><div class="ss-tile">China</div><div>x</div></div>',
    ],
    [
      "padding on a painted box",
      '<div class="ss-col" style="align-items:flex-start"><div class="ss-tile" style="padding-right:620px">China</div></div>',
    ],
    [
      "a td width in the focus row",
      '<table class="ss-table"><tr class="ss-focus"><td style="width:62%">China</td><td>x</td></tr></table>',
    ],
  ])("%s keeps no length across", (_, html) => {
    const out = body(html);
    expect(out).not.toMatch(NO_LENGTH);
    // Nothing paints a slab: an hr has no style, and ss-rule is on no other box.
    expect(out).not.toMatch(/<hr[^>]*style=|<div[^>]*ss-rule/);
  });

  it("an hr keeps no style; ss-rule is an hr's only", () => {
    expect(body('<hr class="ss-rule" style="height:24px"><div class="ss-rule">x</div>')).toBe(
      '<hr class="ss-rule"><div>x</div>'
    );
  });

  it("type size on a painted box is the model's (an allowed declaration); letter-spacing never is", () => {
    expect(body('<div class="ss-tile" style="font-size:62px;letter-spacing:2em">China</div>')).toBe(
      '<div class="ss-tile" style="font-size:62px">China</div>'
    );
  });

  it("body headings are one level (h1, h2 and h4 are h3); their allowed style stays as written", () => {
    expect(body('<h2 style="font-size:38px;font-weight:300">Big</h2><h1>A</h1><h4>B</h4>')).toBe(
      '<h3 style="font-size:38px;font-weight:300">Big</h3><h3>A</h3><h3>B</h3>'
    );
  });
});

describe("review of #1138/#1139: fit measures what is drawn (M1, M2)", () => {
  const page = (html: string, charts?: unknown[]) => {
    const f = facts();
    return assemble(f, {
      env: { title: "Grid", label: "Share", html, ...(charts ? { charts } : {}) },
      sources: ["S3"],
    });
  };
  const long =
    "Connection certainty is a prerequisite for financing and the queue is long and slow and getting slower every year. ";

  it("blockquote and figure have no margins of their own (the measure and the page agree)", () => {
    const css = houseCss(paletteOf("classic"));
    expect(css).toContain(
      ".ss-body p,.ss-body blockquote,.ss-body figure,.ss-body figcaption{margin:0}"
    );
    const p = page(Array.from({ length: 6 }, () => `<blockquote>${long}</blockquote>`).join(""));
    const q = page(Array.from({ length: 6 }, () => `<p>${long}</p>`).join(""));
    expect(p.fit.height).toBe(q.fit.height);
  });

  it("a fixed height on words stays as written (code measures the words, never edits the box); flex-wrap is not allowed", () => {
    const p = page(`<div style="height:120px">${long.repeat(8)}</div>`);
    expect(p.body).toContain('<div style="height:120px">');
    expect(p.fit.height).toBeGreaterThan(120);
    expect(
      page(`<div class="ss-row" style="flex-wrap:wrap"><div>A</div></div>`).body
    ).not.toContain("flex-wrap");
  });

  it("a chart slot written with no height is given its chart's, so it is measured and drawn alike (M2)", () => {
    const f = facts();
    const china = [...f.figures.values()].find((x) => x.written === "60%")!.key;
    const us = [...f.figures.values()].find((x) => x.written === "20.4%")!.key;
    const p = page('<p>Lead line.</p><div data-chart="c1"></div>', [
      {
        id: "c1",
        w: 480,
        h: 240,
        type: "donut",
        title: "Share of capacity",
        parts: [
          { label: "China", value: { ref: china } },
          { label: "US", value: { ref: us } },
        ],
      },
    ]);
    expect(p.body).toContain('style="height:240px"');
  });
});
