/**
 * Change 3 of the simpleslides plan (16 Nov): code stops editing what the model wrote, and keeps one job, placing every
 * figure from its token with its currency, per cent, scale and unit written once, by code. Every route by which a typed
 * unit doubled ("GW GW", "EUR 15,000 EUR", "21% %", "million million"), and the one deletion left (record, 19 Oct): a
 * sentence or chart cell holding a failing figure reference. No model, no spend.
 */
import { describe, expect, it } from "vitest";
import { readFacts, type Facts } from "../../slide-maker/facts.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { assemblePage, dropSetOf, type Assembled, type Envelope } from "../assemble.js";

const TEXT =
  "Installed capacity reached 890 GW in 2024. Each heat pump grant was EUR 15,000 in 2024. " +
  "Private label held 21% of sales in 2024. The market reached EUR 4.2 million in 2024, up from EUR 3.0 million in 2020.";

function facts(): Facts {
  return readFacts({
    title: "Units",
    sources: [{ id: "A1", title: "Market", text: TEXT, publisher: "Agency" }],
  });
}

const refOf = (f: Facts, written: string): string => {
  const hit = [...f.figures.values()].find((x) => x.written === written);
  if (!hit)
    throw new Error(`no ${written}: ${[...f.figures.values()].map((x) => x.written).join(" | ")}`);
  return hit.key;
};

const page = (f: Facts, env: Partial<Envelope>, drop?: Set<string>): Assembled =>
  assemblePage(
    { title: "Units are code's", label: "Units", html: "", ...env },
    { facts: f, palette: paletteOf("classic"), rowTitle: "Units", sources: ["A1"] },
    drop ? { drop } : {}
  );

/** What a reader sees: a figure's own small unit joined to it, other tags out, one space between words. */
const seen = (html: string) =>
  html
    .replace(/<span class="fig-u">/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** A unit, currency, per cent or scale word said twice in a row. */
const DOUBLED = /\b(GW|EUR|million)\b\s*\1\b|%\s*%/;

describe("one owner for units: a typed unit beside a figure is code's word, written once", () => {
  const f = facts();
  const gw = refOf(f, "890");
  const eur = refOf(f, "EUR 15,000");
  const pct = refOf(f, "21%");
  const mn = refOf(f, "EUR 4.2 million");

  it.each([
    ["the same node, one space", `<p>Capacity hit {${gw}} GW in 2024.</p>`, "890 GW in 2024"],
    ["the same node, two spaces", `<p>Capacity hit {${gw}}  GW in 2024.</p>`, "890 GW in 2024"],
    ["the same node, a line break", `<p>Capacity hit {${gw}}\nGW in 2024.</p>`, "890 GW in 2024"],
    ["a long spelling", `<p>Capacity hit {${gw}} gigawatts in 2024.</p>`, "890 GW in 2024"],
    ["after an inline wrapper", `<p><b>{${gw}}</b>  GW in 2024.</p>`, "890 GW in 2024"],
    [
      "a sibling ss-unit span after a space",
      `<div class="ss-hero-value">{${gw}} <span class="ss-unit">GW</span></div>`,
      "890 GW",
    ],
    [
      "a block sibling inside the value",
      `<div class="ss-hero-value">{${gw}}<div>GW</div></div>`,
      "890 GW",
    ],
    [
      "a unit span outside the value",
      `<div class="ss-hero"><div class="ss-hero-value">{${gw}}</div><span class="ss-unit">GW</span></div>`,
      "890 GW",
    ],
    [
      "a currency after the figure",
      `<p>A grant was {${eur}} EUR per home.</p>`,
      "EUR 15,000 per home",
    ],
    [
      "a currency before, two spaces",
      `<p>A grant was EUR  {${eur}} per home.</p>`,
      "EUR 15,000 per home",
    ],
    ["a symbol before", `<p>A grant was €{${eur}} per home.</p>`, "EUR 15,000 per home"],
    ["a per cent after a space", `<p>Private label held {${pct}} % of sales.</p>`, "21% of sales"],
    ["per cent in words", `<p>Private label held {${pct}} per cent of sales.</p>`, "21% of sales"],
    [
      "a per cent in a tile's next node",
      `<div class="ss-tile-value">{${pct}}<span class="ss-unit">%</span></div>`,
      "21%",
    ],
    [
      "a scale word",
      `<p>The market reached {${mn}} million in 2024.</p>`,
      "EUR 4.2 million in 2024",
    ],
    [
      "a scale word on a new line in a strong",
      `<p><strong>{${mn}}</strong>\n million in 2024.</p>`,
      "EUR 4.2 million in 2024",
    ],
  ])("%s", (_, html, want) => {
    const p = page(f, { html });
    expect(seen(p.body)).toContain(want);
    expect(seen(p.body)).not.toMatch(DOUBLED);
    // The figure's own words are code's: no finding for them, no failure at all.
    expect(p.failures.filter((x) => x.soft !== "fit" && x.soft !== "hint")).toEqual([]);
  });

  it("the stored deck's shape (16 Nov, before-deck p2, p5): a unit span after a hero's figure that carries it", () => {
    const m = page(f, {
      html: `<div class="ss-hero-value">{${mn}}<span class="ss-unit">million</span></div><p class="ss-hero-label">heat pumps</p>`,
    });
    expect(m.body).toContain('EUR 4.2<span class="fig-u"> million</span></span></div>');
    expect(m.body).not.toContain("ss-unit");
    const p = page(f, {
      html: `<div class="ss-hero-value">{${pct}}<span class="ss-unit">%</span></div>`,
    });
    expect(p.body).toBe(
      `<div class="ss-hero-value"><span class="fig" data-fig="${pct}" data-src="A1">21<span class="fig-u">%</span></span></div>`
    );
  });

  it("past the value, only the figure's own words are code's: a label's words stay, a chart beside them stays", () => {
    // A unit span after the value, then a chart slot: the span goes, its wrapper and the chart stay.
    const p = page(f, {
      html:
        `<div class="ss-hero"><div class="ss-hero-value">{${gw}}</div>` +
        `<div class="ss-wrap"><span class="ss-unit">GW</span><div data-chart="c1" style="height:200px"></div></div></div>`,
    });
    expect(p.body).toContain('data-chart="c1"');
    expect(p.body).toContain('<div class="ss-wrap"><div');
    // A label under a plain count that starts with another unit is the model's label.
    const label = page(f, {
      html: `<div class="ss-hero"><div class="ss-hero-value">{${pct}}</div><p class="ss-hero-label">tonnes of CO2 avoided</p></div>`,
    });
    expect(seen(label.body)).toBe("21% tonnes of CO2 avoided");
    expect(label.failures.filter((x) => x.soft === "units")).toEqual([]);
  });

  it("a hero's unit span emptied by code goes; the figure keeps code's own span", () => {
    const p = page(f, {
      html: `<div class="ss-hero-value">{${gw}} <span class="ss-unit">GW</span></div>`,
    });
    expect(p.body).toMatch(/>890<\/span><span class="ss-unit">GW<\/span>/);
    expect(p.body.match(/ss-unit/g)).toHaveLength(1);
  });

  it("the title: a unit after an emphasised figure is written once", () => {
    const p = page(f, { title: `<em>{${gw}}</em> GW of capacity is installed` });
    expect(seen(p.titleHtml)).toBe("890 GW of capacity is installed");
    expect(p.titleHtml).toMatch(/^<em><span class="fig"[^>]*>890<\/span> GW<\/em> of capacity/);
    const plain = page(f, { title: `{${gw}}  GW of capacity is installed` });
    expect(seen(plain.titleHtml)).toBe("890 GW of capacity is installed");
  });

  it("a different unit is taken out and becomes a soft finding; a counted noun stays", () => {
    const p = page(f, { html: `<p>Capacity hit {${gw}} MW in 2024.</p>` });
    expect(seen(p.body)).toBe("Capacity hit 890 GW in 2024.");
    expect(p.failures.filter((x) => x.soft === "units")).toHaveLength(1);
    expect(p.failures.filter((x) => !x.soft)).toEqual([]);
    const noun = page(f, {
      html: `<div class="ss-tile-value">{${pct}}<span class="ss-unit">of sales</span></div>`,
    });
    expect(seen(noun.body)).toBe("21% of sales");
  });
});

describe("the one deletion: only what holds the failing reference", () => {
  it("a rejected fact takes out the sentence that shows its figure; everything else on the page stays as written", () => {
    const f = facts();
    const gw = refOf(f, "890");
    const pct = refOf(f, "21%");
    const env: Partial<Envelope> = {
      label: "Market",
      html:
        `<div class="ss-card"><p class="ss-kicker">Nearly</p><p>Capacity hit {${gw}} in 2024.</p></div>` +
        `<div class="ss-card"><p>Private label held {${pct}} of sales.</p><p>Brands lost share.</p></div>`,
      // A fact the sources do not give: 890 GW is 2024's, not 2019's.
      facts: [{ ref: gw, label: "Installed capacity", period: "2019", quote: "890 GW" }],
    };
    const first = page(f, env);
    const hard = first.failures.filter((x) => !x.soft);
    expect(hard).toHaveLength(1);
    expect(hard[0]!.refs).toEqual([gw]);
    const last = page(f, env, dropSetOf(first.failures));
    expect(seen(last.body)).not.toContain("890");
    // The card it was in, its kicker and the other card stay; the label and title are the model's.
    expect(last.body).toContain(
      '<div class="ss-card"><p class="ss-kicker">Nearly</p><p></p></div>'
    );
    expect(seen(last.body)).toContain("Private label held 21% of sales. Brands lost share.");
    expect(last.label).toBe("Market");
    expect(last.titleHtml).toBe("Units are code's");
  });

  it("a sum that does not tie takes out its own sentence, never the sentences that show its parts", () => {
    const f = facts();
    const a = refOf(f, "EUR 4.2 million");
    const b = refOf(f, "EUR 3.0 million");
    const env: Partial<Envelope> = {
      html: `<p>Sales reached {${a}} in 2024.</p><p>They were {${b}} in 2020.</p><p>Together {sum ${a} ${b}}.</p>`,
    };
    const tie = [{ text: "The parts add to x, but A1 states a total", refs: [`{sum ${a} ${b}}`] }];
    const last = page(f, env, dropSetOf(tie));
    expect(seen(last.body)).toBe(
      "Sales reached EUR 4.2 million in 2024. They were EUR 3.0 million in 2020."
    );
  });

  it("a soft finding never deletes: fit, words and units leave the page as written", () => {
    expect(
      dropSetOf([
        { text: "too tall", soft: "fit" },
        { text: "kicker", soft: "words" },
        { text: "MW", soft: "units", refs: ["A1:n1"] },
      ]).size
    ).toBe(0);
  });

  it("a title that still types a figure at the last resort gives way to the row's own title; the page stays", () => {
    const f = facts();
    const p = page(f, { title: "Capacity hit 999 GW", html: "<p>Words.</p>" }, new Set());
    expect(p.titleHtml).toBe("Units");
    expect(p.body).toBe("<p>Words.</p>");
  });
});
