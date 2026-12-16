/**
 * G2: the simpleslides catalogue on the Bench (slides:piece/*, slides:example/*, slides:section/*, slides:deck/*,
 * slides:kit): seeded from today's content, read through the content scope, saved through the contract's checks
 * (schema, names that exist, the guard), and chosen per deck.
 */
import { describe, expect, it } from "vitest";
import { contentKeyMeta, SLIDES_KIT_KEY, slidesKey } from "@simplesurface/shared";
import "../../moe-content/all-sites.js";
import { runContract } from "../../moe-content/contract.js";
import { EMPTY_SNAPSHOT, dynamicDefaultsMap, withContentScope } from "../../moe-content/store.js";
import {
  allDecks,
  allPieces,
  allSections,
  deckNow,
  offeredDeckTypes,
  resolveDeckType,
  withDeckType,
} from "../bench/catalogue.js";
import { SEED_EXAMPLES } from "../bench/seed.js";
import { examplesFor, exampleNamed, slideExamples } from "../examples.js";
import { checkPlan, planMessages, type PlanInputRow } from "../plan.js";
import { readFacts } from "../../slide-maker/facts.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { capsOf, fontStack, houseCss } from "../frame.js";
import { FONT_FACES, HOUSE_FONT_FACES } from "../house-fonts.js";

/** The contract run against a draft set: these drafts over the seeds. */
function test(key: string, value: unknown, drafts: Record<string, unknown> = {}) {
  const all = { ...drafts, [key]: value };
  const resolve = (k: string) => (k in all ? all[k] : (dynamicDefaultsMap().get(k) ?? null));
  const keys = (prefix: string) =>
    [...new Set([...dynamicDefaultsMap().keys(), ...Object.keys(all)])].filter(
      (k) => k.startsWith(prefix) && resolve(k) != null
    );
  return runContract(key, value, { def: dynamicDefaultsMap().get(key), resolve, keys });
}
const failedIds = (r: ReturnType<typeof test>) => r.filter((t) => !t.ok).map((t) => t.id);

const piece = (id: string, more: Record<string, unknown> = {}) => ({
  id,
  name: "Ranked bars, short",
  family: "chart",
  role: "main",
  shows: "One measure ranked",
  use_when: "Ranking a few items",
  shape: "ranking",
  renderer: "chart:bar_ranked",
  ...more,
});

describe("G2: the catalogue's kinds", () => {
  it("each key family is a dynamic `slides` key the Bench can create by name", () => {
    for (const k of [
      "slides:piece/x",
      "slides:example/example-x",
      "slides:section/x",
      "slides:deck/x",
      SLIDES_KIT_KEY,
    ])
      expect(contentKeyMeta(k)?.kind, k).toBe("slides");
    expect(contentKeyMeta("slides:piece/Bad_Name")).toBeUndefined();
  });

  it("seeds today's content: 37 pieces, 25 sections, 12 deck types, 21 examples unchanged, the two picture examples (23 Nov), Wave 1's four, Charter's rail hero and Cobalt's two panel examples (6 Dec)", () => {
    expect(allPieces()).toHaveLength(37);
    expect(allSections()).toHaveLength(25);
    expect(allDecks()).toHaveLength(12);
    expect(SEED_EXAMPLES).toHaveLength(30);
    // The 21 load as they did, in the same order, from their files.
    const names = slideExamples().map((e) => e.name);
    expect(names).toEqual(SEED_EXAMPLES.map(([n]) => n));
    expect(exampleNamed("ledger")?.pieces?.main).toBe("ledger");
    // Only the Board paper and General are offered; every other type is the Bench stream's draft.
    expect(offeredDeckTypes().map((d) => d.id)).toEqual(["board-paper", "general"]);
    expect(offeredDeckTypes()[0]).toMatchObject({ name: "Board paper" });
  });

  // A look's save check draws it on the sample decks (#1352), once per seeded look: nine looks went over vitest's 10 s
  // default on a CI runner, so the loop keeps its own limit for the looks seeded later.
  it("every seed passes its own save check", () => {
    for (const [k, v] of dynamicDefaultsMap()) {
      if (!k.startsWith("slides:")) continue;
      expect(failedIds(test(k, v)), k).toEqual([]);
    }
  }, 60_000);

  it("save: a record that breaks its schema, or whose id is not its key's, is refused", () => {
    expect(failedIds(test(slidesKey("piece", "x"), { id: "x" }))).toContain("slides_schema");
    expect(failedIds(test(slidesKey("piece", "x"), piece("y")))).toContain("slides_schema");
    expect(failedIds(test(slidesKey("piece", "x"), piece("x")))).toEqual([]);
  });

  it("save: a published piece needs a drawer code has; one that needs code is a draft", () => {
    const k = slidesKey("piece", "funnel");
    expect(failedIds(test(k, piece("funnel", { renderer: "chart:funnel" })))).toContain(
      "slides_schema"
    );
    expect(failedIds(test(k, piece("funnel", { renderer: "chart:funnel", draft: true })))).toEqual(
      []
    );
    expect(failedIds(test(k, piece("funnel", { renderer: "kit:ss-card" })))).toEqual([]);
    expect(failedIds(test(k, piece("funnel", { renderer: "kit:ss-nope" })))).toContain(
      "slides_schema"
    );
    // A class the kit's own CSS adds is a class the kit holds.
    const kit = { [SLIDES_KIT_KEY]: { css: ".ss-funnel{display:flex}" } };
    expect(failedIds(test(k, piece("funnel", { renderer: "kit:ss-funnel" }), kit))).toEqual([]);
  });

  it("save: a section may only name pieces that exist; a deck type only sections that exist", () => {
    const sec = (pieces: string[]) => ({
      id: "pricing",
      name: "Pricing",
      question: "What do people pay?",
      pieces,
    });
    expect(failedIds(test(slidesKey("section", "pricing"), sec(["bars", "nope"])))).toContain(
      "slides_refs"
    );
    expect(failedIds(test(slidesKey("section", "pricing"), sec(["bars"])))).toEqual([]);
    const deck = (sections: string[]) => ({
      id: "pricing-study",
      name: "Pricing study",
      when: "A team sets a price.",
      sections: sections.map((section) => ({ section })),
    });
    expect(
      failedIds(test(slidesKey("deck", "pricing-study"), deck(["bluf", "pricing"])))
    ).toContain("slides_refs");
    // With the new section in the same draft set, it passes.
    expect(
      failedIds(
        test(slidesKey("deck", "pricing-study"), deck(["bluf", "pricing"]), {
          [slidesKey("section", "pricing")]: sec(["bars"]),
        })
      )
    ).toEqual([]);
  });

  it("save: the promise rules are fixed for every deck type", () => {
    const d = {
      ...(dynamicDefaultsMap().get(slidesKey("deck", "general")) as object),
      promise: { sources: "none", typed_numbers: "refused", source_foot: "on" },
    };
    expect(failedIds(test(slidesKey("deck", "general"), d))).toContain("slides_schema");
  });

  it("remove: a record another still names cannot be removed; one nobody names can", () => {
    expect(failedIds(test(slidesKey("piece", "bars"), null))).toContain("slides_refs");
    expect(failedIds(test(slidesKey("section", "market-size"), null))).toContain("slides_refs");
    // A deck type an example names (the cover examples name most) cannot go; a piece nothing names can. Wave 1: the
    // divider has an example now (example-section-divider), so it cannot go either.
    expect(failedIds(test(slidesKey("deck", "explainer"), null))).toContain("slides_refs");
    expect(failedIds(test(slidesKey("piece", "divider"), null))).toContain("slides_refs");
    expect(failedIds(test(slidesKey("piece", "scatter"), null))).toEqual([]);
  });

  it("save: an example is drawn with its sample facts through the guard, and refused when it breaks", () => {
    const bluf = slideExamples().find((e) => e.name === "example-kpi-band")!;
    const text = (html: string) =>
      [
        "---",
        "name: example-test-band",
        "description: A test.",
        "when: A test band of tiles for a test.",
        "words: 40-120",
        "ground: light",
        "---",
        "# Test band",
        "",
        "Why it works: it is a test of the save check, nothing more than that, and it says so plainly.",
        "",
        "## Slide",
        "```label",
        bluf.label,
        "```",
        "```title",
        bluf.title,
        "```",
        "```html",
        html,
        "```",
        "```charts",
        bluf.charts,
        "```",
        "```facts",
        bluf.facts,
        "```",
      ].join("\n");
    const key = slidesKey("example", "example-test-band");
    const rec = (html: string) => ({ text: text(html), pieces: { main: "tiles" } });
    expect(failedIds(test(key, rec(bluf.html)))).toEqual([]);
    // A typed figure fails the guard: refused.
    expect(failedIds(test(key, rec(`${bluf.html}<p>Up 47% in 2024</p>`)))).toContain(
      "slides_example"
    );
    // A piece that does not exist: refused.
    expect(failedIds(test(key, { text: text(bluf.html), pieces: { main: "nope" } }))).toContain(
      "slides_refs"
    );
  });

  it("save: the kit's CSS loads nothing from outside the page", () => {
    expect(failedIds(test(SLIDES_KIT_KEY, { css: ".ss-x{background:url(https://x)}" }))).toContain(
      "slides_kit"
    );
    expect(failedIds(test(SLIDES_KIT_KEY, { caps: "upper", font: "Inter" }))).toEqual([]);
    expect(failedIds(test(SLIDES_KIT_KEY, { font: "Comic Sans" }))).toContain("slides_schema");
  });
});

describe("G2: the deck type chosen per deck reaches the planner", () => {
  const FACTS = readFacts({
    title: "Pricing",
    sources: [{ id: "A1", title: "Survey", text: "Prices rose 12% in 2024 and 9% in 2023." }],
    citations: [],
  } as never);
  const ROWS: PlanInputRow[] = [{ title: "Prices rose", sources: ["A1"] }];
  // Its required sections left out here: this one-row plan checks the section and piece only (round 3's
  // deck-round3.test.ts checks the required sections).
  const seeded = dynamicDefaultsMap().get(slidesKey("deck", "market-assessment")) as {
    sections: Record<string, unknown>[];
  };
  const market = {
    ...seeded,
    sections: seeded.sections.map(({ required_from: _r, ...e }) => e),
    draft: false,
  };

  it("no type named: the Board paper (today); a type that is gone: General", () => {
    expect(resolveDeckType(null)?.id).toBe("board-paper");
    expect(resolveDeckType("nope")?.id).toBe("general");
    expect(deckNow()?.id).toBe("board-paper");
  });

  it("a type that shows its sections: the planner sees only its sections and their pieces' examples", () => {
    withContentScope(
      {
        snap: EMPTY_SNAPSHOT,
        drafts: new Map([[slidesKey("deck", "market-assessment"), market]]),
        draftOf: "test",
      },
      () => {
        const deck = resolveDeckType("market-assessment")!;
        expect(deck.id).toBe("market-assessment");
        withDeckType(deck, () => {
          const user = String(planMessages(FACTS, null, null, ROWS)[1]!.content);
          expect(user).toContain("THE DECK TYPE: Market assessment.");
          expect(user).toContain("- market-size (Market size and growth)");
          // Not one of its sections: recommendation; not an example of its pieces: decision gates.
          expect(user).not.toContain("- recommendation (");
          expect(user).not.toContain("example-decision-gates");
          expect(user).toContain("example-chart-side-claims");
          const names = examplesFor(deck).map((e) => e.name);
          expect(names).not.toContain("example-options-recommended");
          expect(names).toContain("example-cover-meta");
          expect(names).not.toContain("example-cover-split");
          // The row's section and piece are checked against the type.
          const row = {
            row: 1,
            job: "j",
            claim: "Prices rose",
            refs: [],
            example: "example-chart-side-claims",
            exhibit: "x",
          };
          expect(
            checkPlan(
              { rows: [{ ...row, section: "landscape", piece: "bars", layout: "main-side" }] },
              ROWS,
              FACTS
            ).problems
          ).toEqual([]);
          const bad = checkPlan(
            { rows: [{ ...row, section: "recommendation", piece: "gates" }] },
            ROWS,
            FACTS
          );
          expect(bad.problems.join(" ")).toMatch(/not one of the deck type's sections/);
          const plan = checkPlan(
            { rows: [{ ...row, section: "landscape", piece: "bars", layout: "main-side" }] },
            ROWS,
            FACTS
          ).plan;
          expect(plan.rows[0]).toMatchObject({
            section: "landscape",
            pieces: { main: "bars" },
            layout: "main-side",
          });
        });
      }
    );
  });

  it("the Board paper's planner reads every example, and its rows get section and piece from the example", () => {
    withDeckType(resolveDeckType("board-paper"), () => {
      // Every example but a Style's own (fix-charter-charts B: example-hero-exhibit-rail names no deck type).
      expect(examplesFor(deckNow())).toHaveLength(27);
      const r = checkPlan(
        {
          rows: [
            {
              row: 1,
              job: "j",
              claim: "Prices rose",
              refs: [],
              example: "example-decision-gates",
              exhibit: "x",
            },
          ],
        },
        ROWS,
        FACTS
      );
      expect(r.problems).toEqual([]);
      expect(r.plan.rows[0]).toMatchObject({
        section: "recommendation",
        pieces: { main: "gates" },
      });
    });
  });
});

describe("G2: the kit from the Bench", () => {
  const scope = (kit: unknown) => ({
    snap: EMPTY_SNAPSHOT,
    drafts: new Map([[SLIDES_KIT_KEY, kit]]),
    draftOf: "test",
  });

  it("defaults to sentence case: no small part is set in capitals", () => {
    const css = houseCss(paletteOf("classic"));
    expect(css).not.toContain("text-transform:uppercase");
    for (const sel of [
      ".ss-labelrow{",
      ".ss-kicker{",
      ".ss-chip{",
      ".ss-table th{",
      ".ss-date{",
      ".ss-meta dt{",
    ])
      expect(css.slice(css.indexOf(sel)).split("}")[0], sel).toContain("text-transform:none");
    expect(capsOf("Market size")).toBe("Market size");
    // Capitals are one kit setting away.
    withContentScope(scope({ caps: "upper" }), () => {
      expect(houseCss(paletteOf("classic"))).toContain("text-transform:uppercase");
      expect(capsOf("Market size")).toBe("MARKET SIZE");
    });
  });

  it("embeds today's faces by default, and only the faces the kit picks", () => {
    const css = houseCss(paletteOf("classic"));
    expect(css.startsWith(HOUSE_FONT_FACES)).toBe(true);
    expect(css).toContain('font-family:"Geist"');
    expect(css).not.toContain('font-family:"Inter"');
    withContentScope(scope({ font: "Inter", mono: "JetBrains Mono" }), () => {
      const k = houseCss(paletteOf("classic"));
      expect(k).toContain('@font-face{font-family:"Inter";font-style:normal;font-weight:300');
      expect(k).toContain('@font-face{font-family:"JetBrains Mono"');
      expect(k).not.toContain('@font-face{font-family:"Geist"');
      expect(k).toMatch(/src:url\(data:font\/woff2;base64,/);
      expect(fontStack()).toMatch(/^"Inter", Arial/);
    });
    for (const f of [
      "Geist",
      "Inter",
      "IBM Plex Sans",
      "Arimo",
      "Newsreader",
      "IBM Plex Mono",
      "JetBrains Mono",
    ])
      expect(FONT_FACES[f], f).toContain(`font-family:"${f}"`);
  });

  it("the kit's sizes and extra CSS reach the stylesheet the fit check reads", () => {
    withContentScope(
      scope({ title: { size: 34, weight: 400 }, css: ".ss-funnel{display:flex}" }),
      () => {
        const css = houseCss(paletteOf("classic"));
        expect(css).toContain("font-size:34px;line-height:1.12;font-weight:400");
        expect(css.endsWith(".ss-funnel{display:flex}")).toBe(true);
      }
    );
  });
});
