/**
 * An added slide keeps the rule a new deck's slides keep (CEO, 19 Oct: never drop a slide). The decks eval d3 ("Add one
 * more slide with the top players in the market.") failed every round: the job finished with the deck one slide short,
 * the add declined whole ("Takeaway 3 types a figure: "₹500", "1,000", "18%", so the slide after 5 wasn't added.", or
 * the fill's own decline). Now an add goes through the same salvage a new deck's slide does (salvage.ts salvageSlide):
 * the failing figure goes with its sentence and the slide stays; a fill that declines leaves the slide as its own
 * material's sentences; only an add with nothing at all that can stand is declined, its reason naming the ask.
 */
import { describe, expect, it } from "vitest";
import { editSlides, SlideEditError } from "../edit.js";
import type { FactsInput } from "../facts.js";
import { fakeModel, makeDeck, slidesXml } from "./fake-model.js";
import type { MakerDeps } from "../types.js";

const DATE = "5 November 2026";
const ASK = "Add one more slide with the top players in the market.";
const input = (): FactsInput => ({
  title: "Unit economics",
  sources: [
    {
      id: "A1",
      title: "Unit economics report",
      text: "Each order earns $23.28 after delivery costs [1].\n\nStores handle 8,200 orders a day [1].",
      publisher: "",
    },
  ],
  citations: [{ n: 1, title: "Mordor Intelligence" }],
});

const deps = (model: MakerDeps["model"]): MakerDeps => ({
  model,
  signal: new AbortController().signal,
});

/** A 5-slide deck: the cover and four rows (d3's deck before its add). */
async function deck() {
  return (await makeDeck(input(), { pages: 5, date: DATE }, deps(fakeModel().model))).plan;
}

const pages = (pptx: Buffer) => slidesXml(pptx).size;
const text = (pptx: Buffer, n: number) =>
  [
    ...slidesXml(pptx)
      .get(n)!
      .matchAll(/<a:t>([^<]*)<\/a:t>/g),
  ]
    .map((m) => m[1])
    .join(" ");

/** d3's fill, every round alike: a panel whose third takeaway types figures no source gives. */
const typesFigures = fakeModel({
  override: ({ edit, planned, refs }) =>
    edit
      ? {
          skeleton: "panel",
          headline: "The top players lead the market",
          takeaways: [
            { lead: "Margin", text: "Each order pays for its delivery run." },
            { lead: "Volume", text: "Stores keep a steady daily flow." },
            {
              lead: "Leaders",
              text: "The big six bill ₹500 crore across 1,000 lawyers, 18% of the market.",
            },
          ],
          blocks: [
            {
              type: "kpi_tiles",
              title: "Order economics",
              tiles: refs.slice(0, 2).map((ref, i) => ({
                value: { ref },
                label: i ? "Orders a day" : "Earned per order",
              })),
            },
          ],
          from: planned.from,
        }
      : undefined,
});

/** A fill that declines the new slide, as the fill's prompt allows it to. */
const declines = fakeModel({
  override: ({ edit }) =>
    edit
      ? { decline: "The facts name six firms as the big six but give no league table" }
      : undefined,
});

const add = { afterRow: 3, after: 5, ask: ASK, headline: "The top players in the market" };

describe("d3: an add whose fill types a figure no source gives", () => {
  it("lands: the figure goes with its sentence, the slide stays, and the deck has 6 slides", async () => {
    const plan = await deck();
    const r = await editSlides({ plan, facts: input() }, [], deps(typesFigures.model), {
      adds: [add],
    });
    expect(r.declined).toEqual([]);
    expect(r.added).toEqual([{ row: 4, after: 5 }]);
    expect(r.plan.slides).toHaveLength(plan.slides.length + 1);
    expect(pages(r.pptx)).toBe(6);
    const words = text(r.pptx, 6);
    // The takeaway that typed the figures is gone, whole; the others and the sourced tiles stay.
    expect(words).not.toMatch(/₹500|1,000 lawyers|18%|big six/);
    expect(words).toContain("Each order pays for its delivery run.");
    expect(words).toContain("Stores keep a steady daily flow.");
    expect(words).toContain("Earned per order");
    // A figure taken off a slide is said nowhere on the card (CEO, 22 Oct), as in a new deck.
    expect(r.added[0]!.note).toBeUndefined();
  });
});

describe("an add whose fill declines it", () => {
  it("lands as its own material's sentences, says so once, and the count is honest", async () => {
    const plan = await deck();
    const r = await editSlides({ plan, facts: input() }, [], deps(declines.model), {
      adds: [add],
    });
    expect(r.declined).toEqual([]);
    expect(r.added).toEqual([
      {
        row: 4,
        after: 5,
        note: `The slide added after 5 shows its sources' own sentences: Moe couldn't write “${ASK}” with every figure on its source.`,
      },
    ]);
    expect(pages(r.pptx)).toBe(6);
    const words = text(r.pptx, 6);
    expect(words).toContain("The top players in the market");
    expect(words).toMatch(/orders a day|after delivery costs/);
    // The sentences carry their source, as any slide's figures do.
    expect(words).toContain("Mordor Intelligence");
  });

  it("is declined only when nothing at all of its material can stand, naming the ask", async () => {
    const plan = await deck();
    const none = { ...add, sources: ["E9"] };
    const run = editSlides({ plan, facts: input() }, [], deps(declines.model), { adds: [none] });
    await expect(run).rejects.toThrow(SlideEditError);
    await expect(run).rejects.toThrow(
      `Moe has nothing with a source behind it that shows “${ASK}”, so the slide after 5 wasn't added.`
    );
  });
});

describe("a change keeps its own rule", () => {
  it("a change whose fill declines it is still declined: the slide keeps its bytes", async () => {
    const plan = await deck();
    await expect(
      editSlides(
        { plan, facts: input() },
        [{ row: 0, page: 2, change: "Name the big six" }],
        deps(declines.model)
      )
    ).rejects.toThrow(/so slide 2 wasn't changed\.$/);
  });
});
