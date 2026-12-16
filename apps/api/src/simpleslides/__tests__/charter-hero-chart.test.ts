/**
 * fix-charter-charts (B): Charter's hero pages read a hero-and-chart example shaped for its rail
 * (example-hero-exhibit-rail, via forms.hero.example): the hero and takeaway lead and stand in the rail, the chart has
 * the column's full width. The house example-hero-exhibit sets its hero in a third of the column beside the chart,
 * which runs wide in the rail and sends the page to a fix round that steered the 6 Dec walk's slide off its chart. The
 * rail example is offered to no planner; the studio's publish check names the house examples the rail runs wide.
 * No database, no browser, no model.
 */
import { describe, expect, it } from "vitest";
import "../../moe-content/all-sites.js";
import { readFacts } from "../../slide-maker/facts.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { assemblePage, sendsRound } from "../assemble.js";
import { exampleNamed, examplesFor, type SlideExample } from "../examples.js";
import { writerExamples } from "../make.js";
import { lookRecord, withLook } from "../bench/looks.js";
import { exampleGuardProblems, lookSampleCheck } from "../bench/checks.js";
import { SEED_DECKS } from "../bench/seed.js";
import { rowOf } from "./fixtures/forms-look.js";

const CHARTER = lookRecord("charter")!;
const CLASSIC = lookRecord("classic")!;
const RAIL = "example-hero-exhibit-rail";

/** An example drawn with its own sample facts, as the guard draws it, in its type's form under the run's Style. */
function drawn(ex: SlideExample) {
  const f = JSON.parse(ex.facts) as { sources: { id: string }[] };
  const facts = readFacts({ title: ex.title, sources: f.sources, citations: [] } as never);
  return assemblePage(
    { label: ex.label, title: ex.title, html: ex.html, charts: JSON.parse(ex.charts) as unknown[] },
    {
      facts,
      palette: paletteOf("classic"),
      rowTitle: ex.title.replace(/<\/?em>/g, ""),
      sources: f.sources.map((s) => s.id),
      ...(ex.type ? { type: ex.type } : {}),
    }
  );
}

describe("fix-charter-charts B: Charter's rail-shaped hero-and-chart example", () => {
  it("is a published hero example that no deck type's planner is offered", () => {
    const rail = exampleNamed(RAIL)!;
    expect(rail).toMatchObject({ type: "hero", deckTypes: [] });
    expect(rail.pieces).toEqual({ main: "hero", companions: ["line", "notes"] });
    expect(examplesFor(null).map((e) => e.name)).not.toContain(RAIL);
    for (const deck of SEED_DECKS)
      expect(
        examplesFor(deck).map((e) => e.name),
        deck.id
      ).not.toContain(RAIL);
    // The house example stays offered as before.
    expect(examplesFor(null).map((e) => e.name)).toContain("example-hero-exhibit");
  });

  it("a hero page in Charter reads it in place of its row's; in Classic the row's own stands", () => {
    const row = { ...rowOf("hero"), example: "example-hero-exhibit" };
    expect(
      withLook(CHARTER, () => writerExamples(row), "charter").examples.map((e) => e.name)
    ).toEqual([RAIL]);
    expect(
      withLook(CLASSIC, () => writerExamples(row), "classic").examples.map((e) => e.name)
    ).toEqual(["example-hero-exhibit"]);
    // Only a hero row: a chart row that names the house example still reads it (the brief's C, open).
    const chart = { ...rowOf("chart"), example: "example-hero-exhibit" };
    expect(
      withLook(CHARTER, () => writerExamples(chart), "charter").examples.map((e) => e.name)
    ).toEqual(["example-hero-exhibit"]);
  });

  it("drawn in Charter, its hero and takeaway stand in the rail, its chart is drawn, and nothing sends a round", () => {
    const a = withLook(CHARTER, () => drawn(exampleNamed(RAIL)!), "charter");
    expect(a.form).toMatchObject({ frame: "rail", type: "hero" });
    expect(a.charts).toEqual(["c1"]);
    expect(a.fit.side).toBeGreaterThan(0);
    expect(a.fit.wide ?? 0).toBe(0);
    expect(a.fit.over ?? false).toBe(false);
    expect(a.fit.scale).toBe(1);
    // The chart has the column to itself: the page reads full, with no empty band the reviewer is told of.
    expect(a.fit.fill).toBeGreaterThan(0.8);
    expect(a.failures).toEqual([]);
    expect(a.failures.filter(sendsRound)).toEqual([]);
  });

  it("the house example it replaces sends a hero page in Charter to a fix round for its fit (the walk's route)", () => {
    const a = withLook(CHARTER, () => drawn(exampleNamed("example-hero-exhibit")!), "charter");
    expect(a.form).toMatchObject({ frame: "rail" });
    expect(a.failures.filter(sendsRound).map((f) => f.soft)).toContain("fit");
    // In Classic the same example passes first time.
    const c = withLook(CLASSIC, () => drawn(exampleNamed("example-hero-exhibit")!), "classic");
    expect(c.failures.filter(sendsRound)).toEqual([]);
  });

  it("the publish check passes Charter with a warning that names the house examples its rail runs wide", () => {
    const r = lookSampleCheck("charter", { ...CHARTER, draft: false });
    expect(r).toMatchObject({ id: "slides_look_samples", ok: true, warn: true });
    expect(r.why).toMatch(
      /^In this Style's rail, a figure runs wider than its box on \d+ house examples/
    );
    // The house example it replaces is named, with the Style's own for hero pages; the rail example is no hit.
    expect(r.why).toContain(`example-hero-exhibit (its hero pages read ${RAIL})`);
    expect(r.why).not.toMatch(/example-hero-exhibit-rail(?!\))/);
    expect(r.why).toContain(
      "where it carries a chart, name an example shaped for the rail for its type (forms.<type>.example)"
    );
  }, 60_000);

  it("a Style's own example no offered Style names is refused by the example guard, not passed unchecked", () => {
    const rail = exampleNamed(RAIL)!;
    expect(exampleGuardProblems(rail)).toEqual([]);
    const unnamed = { ...rail, name: "example-nobodys-own" };
    expect(exampleGuardProblems(unnamed)).toContain(
      "it names no deck type, so it is a Style's own example, and no offered Style names it for its type: give it deck types, or name it in a Style's forms"
    );
  }, 60_000);
});
