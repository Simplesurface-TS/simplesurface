/**
 * The example slides (step B) as Bench content: every file in packages/shared/skills/slides loads through the store's kit
 * (skill:slides/example-<name>/SKILL.md), parses, and passes the guard with its own sample facts, with no model. A
 * cover example renders through code's cover with every token resolved. The kit classes the examples use (status chips,
 * large numerals, the "bad" colour) are in the house stylesheet and survive the sanitiser.
 */
import { describe, expect, it } from "vitest";
import {
  SLIDE_EXAMPLES,
  contentKeyMeta,
  pictureIdsIn,
  slideExampleKey,
} from "@simplesurface/shared";
import { readFacts } from "../../slide-maker/facts.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { assemblePage, figureHtml } from "../assemble.js";
import { coverPage, houseCss } from "../frame.js";
import {
  bodyExamples,
  exampleNamed,
  exampleTexts,
  placeholderRefs,
  readExample,
  slideExamples,
  styleOnly,
} from "../examples.js";
import { lookRecord, offeredLooks, withLook } from "../bench/looks.js";
import { registeredDefaults } from "../../moe-content/store.js";

const factsOf = (json: string) => {
  const f = JSON.parse(json) as { sources: { id: string }[]; citations?: unknown[] };
  return {
    facts: readFacts({ title: "UK rapid charging", sources: f.sources, citations: [] } as never),
    ids: f.sources.map((s) => s.id),
  };
};

describe("the example slides (step B)", () => {
  it("all 30 load from the kit as Bench keys, in the shared list's order, and parse", () => {
    const all = slideExamples();
    expect(all.map((e) => e.name)).toEqual(SLIDE_EXAMPLES.map((e) => `example-${e}`));
    expect(exampleTexts()).toHaveLength(30);
    for (const e of SLIDE_EXAMPLES) {
      const key = slideExampleKey(e);
      expect(contentKeyMeta(key)?.kind, key).toBe("skill");
      expect(registeredDefaults().has(key), key).toBe(true);
    }
    for (const ex of all) {
      expect(ex.problems, ex.name).toEqual([]);
      expect(ex.when.length, ex.name).toBeGreaterThan(20);
      expect(ex.words, ex.name).not.toBeNull();
      expect(ex.why.length, ex.name).toBeGreaterThan(40);
    }
    // The three cover examples guide only the cover; the other 27 are what a body slide adapts (three of them only
    // where a Style names it: example-hero-exhibit-rail, fix-charter-charts B; Cobalt's two panel examples, W3-A).
    expect(all.filter((e) => e.cover).map((e) => e.name)).toEqual([
      "example-cover-meta",
      "example-cover-picture",
      "example-cover-split",
    ]);
    expect(bodyExamples()).toHaveLength(27);
    expect(exampleNamed("kpi-band")?.name).toBe("example-kpi-band");
    expect(exampleNamed("example-kpi-band")?.name).toBe("example-kpi-band");
    expect(exampleNamed("nope")).toBeNull();
  });

  it("a file that breaks the format is named, never sent", () => {
    expect(readExample("no front matter", "example-x").problems).toContain("no frontmatter");
    expect(
      readExample("---\nname: example-y\ndescription: d\n---\n# Y\n", "example-y").problems
    ).toEqual(["no when", "no html or cover block"]);
  });

  it.each(bodyExamples().map((e) => [e.name, e] as const))(
    "%s passes the guard with its sample facts: every figure from its token, no failure, fit included",
    (_name, ex) => {
      const { facts, ids } = factsOf(ex.facts);
      const env = {
        label: ex.label,
        title: ex.title,
        html: ex.html,
        charts: JSON.parse(ex.charts),
      };
      const draw = () =>
        assemblePage(env, {
          facts,
          palette: paletteOf("classic"),
          rowTitle: ex.title.replace(/<\/?em>/g, ""),
          sources: ids,
          pictures: new Set(pictureIdsIn(ex.html)),
          // fix-charter-charts (B): a Style's own example is drawn in the form of the Style that names it.
          ...(styleOnly(ex) && ex.type ? { type: ex.type } : {}),
        });
      const namer = styleOnly(ex)
        ? offeredLooks().find((l) => lookRecord(l.id)?.forms?.[ex.type!]?.example === ex.name)
        : undefined;
      if (styleOnly(ex)) expect(namer, `${ex.name}: no offered Style names it`).toBeTruthy();
      const s = namer ? withLook(lookRecord(namer.id)!, draw, namer.id) : draw();
      // No failure at all, soft ones included: an example that fails fit would teach a fix round on every use.
      expect(
        s.failures.map((f) => f.text),
        ex.name
      ).toEqual([]);
      // Every token became code's figure.
      expect(s.body, ex.name).not.toMatch(/\{[A-Za-z]\d+:n\d+\}/);
      if (/\{[A-Za-z]\d+:n\d+/.test(ex.html)) expect(s.refs.length, ex.name).toBeGreaterThan(0);
      // The words within the example's own budget, give or take a fifth (tokens count as one word).
      const words = ex.html
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/g, " ")
        .split(/\s+/)
        .filter((w) => /[A-Za-z0-9]/.test(w)).length;
      expect(words, ex.name).toBeGreaterThanOrEqual(Math.floor(ex.words!.min * 0.2));
    }
  );

  it.each(
    slideExamples()
      .filter((e) => e.cover)
      .map((e) => [e.name, e] as const)
  )("%s: the cover's words render through code's cover, every token resolved", (_name, ex) => {
    const { facts } = factsOf(ex.facts);
    const c = JSON.parse(ex.coverWords) as {
      kicker: string;
      title: string;
      subtitle: string;
      date: string;
      source?: string;
      meta?: { label: string; value: string }[];
    };
    const sub = c.subtitle.replace(/\{([A-Za-z]\d+:n\d+)\}/g, (_, r: string) => {
      const html = figureHtml(r, facts);
      expect(html, `${ex.name} ${r}`).not.toBeNull();
      return html!;
    });
    const html = coverPage({
      title: c.title,
      subtitleHtml: sub,
      kicker: c.kicker,
      date: c.date,
      source: c.source ?? "",
      meta: c.meta ?? [],
    });
    expect(html).toContain('class="fig"');
  });

  it("a model reads an example's tokens in a namespace no source has, so a copied token names no fact", () => {
    const ex = exampleNamed("scorecard-chips")!;
    const shown = placeholderRefs(ex.html);
    expect(shown).not.toMatch(/\{[A-Y]\d+:n\d+\}/);
    expect(shown).toContain("{Z01:n5}");
    const { facts } = factsOf(ex.facts);
    expect(figureHtml("Z01:n5", facts)).toBeNull();
    expect(placeholderRefs('{growth A1:n3 A1:n9} {"ref": "A12:n4"}')).toBe(
      '{growth Z01:n3 Z01:n9} {"ref": "Z012:n4"}'
    );
  });

  it("the kit holds the classes the examples use: status chips by state, large numerals, the bad colour", () => {
    const css = houseCss(paletteOf("classic"));
    for (const c of [".ss-chip{", ".ss-chip.ss-good", ".ss-chip.ss-watch", ".ss-chip.ss-bad"])
      expect(css).toContain(c);
    expect(css).toContain(".ss-points.ss-points-lg>li::before");
    expect(css).toMatch(/--bad:#C8423B/);
    // The sanitiser keeps them as written, and a colour from the theme's new token.
    const { facts, ids } = factsOf(exampleNamed("scorecard-chips")!.facts);
    const s = assemblePage(
      {
        label: "Scorecard",
        title: "Signals",
        html: '<p><span class="ss-chip ss-bad">Constraint</span> <span class="ss-chip ss-good">Strong</span></p><ol class="ss-points ss-points-lg"><li><p style="color:var(--bad)">One</p></li></ol>',
      },
      { facts, palette: paletteOf("classic"), rowTitle: "Signals", sources: ids }
    );
    expect(s.body).toContain('<span class="ss-chip ss-bad">Constraint</span>');
    expect(s.body).toContain('<ol class="ss-points ss-points-lg">');
    expect(s.body).toContain('style="color:var(--bad)"');
    // The hand-built chips are gone from the examples.
    for (const e of slideExamples()) expect(e.html, e.name).not.toContain("border-radius:3px");
  });
});
