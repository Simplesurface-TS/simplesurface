/**
 * The fix round for the slide maker (19 Oct): no planned slide and no section is left out for a call that failed,
 * long fact lists are planned a section at a time from that section's own facts, the cost and time limits hand over
 * what is written, and a clash between two slides keeps the earlier one and says so. Fake model, no cost.
 */
import { describe, expect, it } from "vitest";
import { outcomeLine } from "../../document-agents/pptx.js";
import { removedNote } from "../causes.js";
import { factsDigest, readFacts } from "../facts.js";
import { makeSlides } from "../make.js";
import type { MakerDeps } from "../types.js";
import { fakeModel, makeDeck, outlineFor, sampleFacts } from "./fake-model.js";

const DATE = "19 October 2026";
const deps = (model: ReturnType<typeof fakeModel>["model"], extra: Partial<MakerDeps> = {}) => ({
  model,
  signal: new AbortController().signal,
  ...extra,
});

describe("a planning call that fails (SL-08, SL-09)", () => {
  it("is tried again once, and its rows stay in the deck", async () => {
    // 39 rows: three runs of 13.
    const fake = fakeModel({ failSection: { index: [2], times: 1 } });
    const r = await makeDeck(sampleFacts(), { pages: 40, date: DATE }, deps(fake.model));
    expect(fake.log.filter((l) => l.purpose === "plan" && l.run === 2)).toHaveLength(2);
    expect(r.pages).toHaveLength(40);
    expect(r.plan.countNote).toBeNull();
  }, 60_000);

  it("a run that fails twice is planned by code from its rows, and the count holds", async () => {
    const fake = fakeModel({ failSection: { index: [1, 2], times: 9 } });
    const outline = outlineFor(sampleFacts(), 40);
    const r = await makeDeck(sampleFacts(), { pages: 40, date: DATE }, deps(fake.model));
    expect(fake.log.filter((l) => l.purpose === "plan" && l.run === 1)).toHaveLength(2);
    expect(r.pages).toHaveLength(40);
    // Each of those rows is a slide with its row's title, drawn from its row's own sources.
    expect(r.plan.slides.map((s) => s.planned.headline)).toEqual(outline.map((o) => o.title));
    expect(r.plan.slides[20]!.planned.from.length).toBeGreaterThan(0);
    expect(r.plan.countNote ?? "").not.toMatch(/distinct points|facts carry/);
  }, 60_000);

  it("a run that comes back empty twice is planned by code too", async () => {
    const fake = fakeModel({ emptySection: { index: [1], times: 9 } });
    const r = await makeDeck(sampleFacts(), { pages: 40, date: DATE }, deps(fake.model));
    expect(r.pages).toHaveLength(40);
  }, 60_000);

  it("a planned slide with no block names is kept (drawn as points), not discarded", async () => {
    const fake = fakeModel({ blocklessPlan: true });
    const r = await makeDeck(sampleFacts(), { pages: 12, date: DATE }, deps(fake.model));
    expect(r.pages).toHaveLength(12);
    expect(r.plan.slides).toHaveLength(11);
  }, 60_000);

  it("an outline with no rows is refused before any call", async () => {
    const fake = fakeModel();
    await expect(
      makeSlides(sampleFacts(), { outline: [], date: DATE }, deps(fake.model))
    ).rejects.toThrow(/outline has no rows/);
    expect(fake.log).toHaveLength(0);
  }, 60_000);

  it("six pages: the cover and the five rows, exactly", async () => {
    const r = await makeDeck(sampleFacts(), { pages: 6, date: DATE }, deps(fakeModel().model));
    expect(r.pages.length).toBe(6);
  }, 60_000);
});

describe("a long fact list is planned from each section's own facts (SL-12)", () => {
  const para = (topic: string, n: number) =>
    `## ${topic} ${n}\n\nThe ${topic} market grew ${n + 10}% in 2025 on strong ${topic} demand across ${topic} buyers.`;
  const big = (): ReturnType<typeof readFacts> =>
    readFacts({
      title: "Big",
      question: "What happened to the market?",
      sources: [
        {
          id: "S1",
          title: "Coffee report",
          text: Array.from({ length: 120 }, (_, i) => para("coffee", i)).join("\n\n"),
        },
        {
          id: "S2",
          title: "Matcha report",
          text: Array.from({ length: 120 }, (_, i) => para("matcha", i)).join("\n\n"),
        },
      ],
    });

  it("a source cannot push another out of the digest", () => {
    const facts = big();
    const budget = 12_000;
    const ids = new Set(factsDigest(facts, budget).map((i) => i.sourceId));
    expect([...ids].sort()).toEqual(["S1", "S2"]);
  });

  it("a section's focus pulls its own facts to the front", () => {
    const facts = big();
    const budget = 6_000;
    const tea = factsDigest(facts, budget, "Matcha demand");
    expect(tea.some((i) => i.sourceId === "S2")).toBe(true);
    // The focus words decide which items of a source are kept.
    const only = readFacts({
      title: "One",
      sources: [
        {
          id: "S1",
          title: "Mixed",
          text: [
            ...Array.from({ length: 80 }, (_, i) => para("coffee", i)),
            ...Array.from({ length: 80 }, (_, i) => para("matcha", i)),
          ].join("\n\n"),
        },
      ],
    });
    const picked = factsDigest(only, 4_000, "matcha");
    const teaShare = picked.filter((i) => /matcha/.test(i.plain)).length / picked.length;
    expect(teaShare).toBeGreaterThan(0.8);
  });

  it("nothing changes when all the facts fit", () => {
    const facts = readFacts(sampleFacts());
    expect(factsDigest(facts, 1_000_000, "anything")).toBe(facts.items);
  });
});

describe("the cost and time limits (SL-17, C3)", () => {
  it("at the cost limit the maker stops calling, keeps the count, and the card says so", async () => {
    const fake = fakeModel();
    let calls = 0;
    const model = {
      chatJSON: ((o: unknown) => {
        calls++;
        return (fake.model.chatJSON as unknown as (o: unknown) => Promise<unknown>)(o);
      }) as never,
    };
    const limitAt = 8; // the storyline and a handful of fills
    const r = await makeDeck(
      sampleFacts(),
      { pages: 15, date: DATE },
      deps(model, { overBudget: () => calls >= limitAt })
    );
    // No call after the limit (in-flight ones finish: the pool is 12 wide, so allow what was already out).
    expect(calls).toBeLessThanOrEqual(limitAt + 12);
    // The count is kept: the slides not written show their part's own sentences.
    expect(r.pages.length).toBeGreaterThanOrEqual(13);
    expect(r.plan.countNote).toMatch(/I stopped at the cost limit, so slides? .* show/);
    expect(outcomeLine(r.plan, 0, "report")).toMatch(/cost limit/);
    expect(r.plan.countNote ?? "").not.toMatch(/typed|support|check|traced|dropped/i);
    expect(r.plan.dropped.some((d) => d.cause === "cost_limit")).toBe(true);
  }, 60_000);

  it("at the time limit the maker stops calling and hands over what is written", async () => {
    const fake = fakeModel();
    let clock = 0;
    const model = {
      chatJSON: ((o: unknown) => {
        clock += 60_000; // every call takes a minute
        return (fake.model.chatJSON as unknown as (o: unknown) => Promise<unknown>)(o);
      }) as never,
    };
    const r = await makeDeck(
      sampleFacts(),
      { pages: 15, date: DATE },
      deps(model, { now: () => clock })
    );
    expect(r.pages.length).toBeGreaterThanOrEqual(13);
    expect(r.plan.countNote).toMatch(/I stopped at the time limit/);
  }, 60_000);
});

describe("one figure two slides gave differently (SL-W3)", () => {
  it("is kept on the plan and never said on the card (CEO, 22 Oct)", () => {
    const note = removedNote([
      {
        slide: 7,
        element: "figure",
        how: "left_out",
        cause: "inconsistent",
        headline: "h",
        why: "w",
        label: "Orders received",
        kept: 3,
      },
    ]);
    expect(note).toBeNull();
  });
});

describe("two slides giving one figure differently, end to end", () => {
  const para = (n: number, orders: string) =>
    `Orders received reached ${orders} million units in 2025, deliveries reached ${n + 1}.5 million units in 2025, and returns reached ${n + 2}.1 million units in 2025.`;
  const facts = {
    title: "Orders",
    question: "How many orders?",
    sources: [
      {
        id: "S1",
        title: "Orders survey",
        url: "https://example.com/orders",
        text: [para(1, "3.2"), para(2, "3.3"), para(3, "3.4"), para(4, "3.9"), para(5, "3.5")].join(
          "\n\n"
        ),
      },
    ],
  };
  const slide = (refs: string[], headline: string) => ({
    skeleton: "panel",
    headline,
    takeaways: [
      { lead: "Orders", text: "Orders kept climbing through the year." },
      { lead: "Deliveries", text: "Deliveries followed the same path." },
    ],
    blocks: [
      {
        type: "kpi_tiles",
        title: "Order economics",
        tiles: [
          { value: { ref: refs[0] }, label: "Orders received" },
          { value: { ref: refs[1] }, label: "Deliveries made" },
          { value: { ref: refs[2] }, label: "Returns taken" },
        ],
      },
    ],
  });

  it("keeps the earlier slide's figure, takes it off the later slide, silently", async () => {
    const fake = fakeModel({
      override: (c) =>
        c.planned.skeleton === "panel" && c.planned.blocks[0] === "kpi_tiles" && c.refs.length >= 3
          ? { ...slide(c.refs, c.planned.headline), from: c.planned.from }
          : undefined,
    });
    const r = await makeDeck(facts, { pages: 8, date: DATE }, deps(fake.model));
    const clash = r.plan.dropped.find((d) => d.label === "Orders received");
    expect(clash).toBeDefined();
    expect(clash!.label).toBe("Orders received");
    expect(clash!.kept).toBeLessThan(clash!.slide);
    expect(r.plan.countNote ?? "").not.toContain("gave different figures");
    // The slide that gave way keeps its other figures; both slides are still in the set.
    expect(Math.abs(r.pages.length - 8)).toBeLessThanOrEqual(1);
    expect(outcomeLine(r.plan, 0, "report")).not.toContain("I kept the one on slide");
  }, 60_000);
});
