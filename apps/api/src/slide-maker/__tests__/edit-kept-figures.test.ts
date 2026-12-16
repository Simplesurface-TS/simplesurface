/**
 * Walk 5 Nov, Check B: a change asking to add "post-harvest losses are above US$13 billion a year" to slide 2 was
 * declined with "The words give US$26.60 billion for 2024; its fact is for no period": a figure Moe had written on the
 * slide when the deck was made (a fallback slide's sentences are never checked), which the change left as it was. A check
 * judges only the words the change writes: a figure the slide already showed, with the period it already gave, never
 * decides whether the change lands (the card names it once, plainly). Every figure the change adds is checked in full,
 * and a change declined names what was asked.
 */
import { describe, expect, it } from "vitest";
import { editSlides } from "../edit.js";
import { readFacts, type FactsInput } from "../facts.js";
import { fakeModel, makeDeck } from "./fake-model.js";
import type { MakerDeps } from "../types.js";

const DATE = "5 November 2026";
const SENTENCE =
  "India's cold chain market stood at Rs 2,28,700 crore (US$26.60 billion) in 2024, and post-harvest losses are above US$13 billion a year [1].";
const input = (): FactsInput => ({
  title: "The Indian Cold-Chain Logistics Market",
  sources: [{ id: "A1", title: "Cold chain answer", text: SENTENCE, publisher: "" }],
  citations: [{ n: 1, title: "IMARC" }],
});

const deps = (model: MakerDeps["model"]): MakerDeps => ({
  model,
  signal: new AbortController().signal,
});

const refOf = (written: string) =>
  [...readFacts(input()).figures.values()].find((f) => f.written === written)!.key;
const MARKET = () => refOf("US$26.60 billion");
const LOSSES = () => refOf("US$13 billion");

/** The slide 2 the file holds: the market figure Moe wrote when the deck was made, "in 2024" after it. */
const CURRENT = ["India's cold chain market stood at USD 26.60 billion in 2024."];
const ASK = "Add to the takeaway that post-harvest losses are above US$13 billion a year";

/**
 * The fill: the market figure kept with "in 2024" after it, its fact declared with no period (as the walk's fill did),
 * and the losses figure the change asks for, with `losses` after it.
 */
const filling = (o: { market?: string; losses?: string } = {}) =>
  fakeModel({
    override: ({ edit, planned }) =>
      edit
        ? {
            skeleton: "panel",
            headline: "India's cold chain market is large, and losses are high",
            takeaways: [
              { lead: "Size", text: `The market stood at {${MARKET()}} ${o.market ?? "in 2024"}.` },
              {
                lead: "Losses",
                text: `Post-harvest losses are above {${LOSSES()}} ${o.losses ?? "a year"}.`,
              },
            ],
            blocks: [
              {
                type: "kpi_tiles",
                title: "The market",
                tiles: [
                  { value: { ref: MARKET() }, label: "Market size" },
                  { value: { ref: LOSSES() }, label: "Post-harvest losses" },
                ],
              },
            ],
            from: planned.from,
            facts: [
              {
                ref: MARKET(),
                label: "Market size",
                quote:
                  "India's cold chain market stood at Rs 2,28,700 crore (US$26.60 billion) in 2024",
              },
              {
                ref: LOSSES(),
                label: "Post-harvest losses",
                quote: "post-harvest losses are above US$13 billion a year",
              },
            ],
          }
        : undefined,
  });

async function deck() {
  const made = await makeDeck(input(), { pages: 3, date: DATE }, deps(fakeModel().model));
  return made.plan;
}

const change = () => [{ row: 0, page: 2, change: ASK, current: CURRENT }];

describe("a figure the slide already showed never decides whether the change lands", () => {
  it("the change lands; the old figure's period is named once on the card's notes", async () => {
    const r = await editSlides(
      { plan: await deck(), facts: input() },
      change(),
      deps(filling().model)
    );
    expect(r.declined).toEqual([]);
    expect(r.changed).toEqual([{ row: 0, page: 2 }]);
    expect(r.notes).toEqual([
      {
        page: 2,
        lines: ["Slide 2 gives US$26.60 billion for 2024, a year not matched to its source."],
      },
    ]);
    // The figure asked for is on the slide, from its ref.
    expect(JSON.stringify(r.plan.slides[0]!.slide)).toContain(`{${LOSSES()}}`);
  });

  it("the old figure given a new period by the change is judged: declined, naming the ask", async () => {
    await expect(
      editSlides(
        { plan: await deck(), facts: input() },
        change(),
        deps(filling({ market: "in 2025" }).model)
      )
    ).rejects.toThrow(
      /^Moe couldn't make the change “Add to the takeaway that post-harvest losses are above US\$13 billion a year” with every figure on its source \(the words give US\$26\.60 billion for 2025; its fact is for no period\), so slide 2 wasn't changed\.$/
    );
  });

  it("re-dated to a year another figure on the slide gives (2033): judged per figure, so declined", async () => {
    // The slide gives 26.60 billion for 2024 and another figure for 2033; the fill moves 26.60 billion to 2033. The
    // 2033 on the slide is the other figure's, never this one's, so the change can't land.
    const current = [
      "India's cold chain market stood at USD 26.60 billion in 2024, and IMARC projects USD 70.50 billion by 2033.",
    ];
    await expect(
      editSlides(
        { plan: await deck(), facts: input() },
        [{ row: 0, page: 2, change: ASK, current }],
        deps(filling({ market: "in 2033" }).model)
      )
    ).rejects.toThrow(
      /^Moe couldn't make the change “Add to the takeaway.*\(the words give US\$26\.60 billion for 2033; its fact is for no period\), so slide 2 wasn't changed\.$/
    );
    // As it was ("in 2024", its own clause), the same slide's change lands, the figure named once.
    const r = await editSlides(
      { plan: await deck(), facts: input() },
      [{ row: 0, page: 2, change: ASK, current }],
      deps(filling().model)
    );
    expect(r.changed).toEqual([{ row: 0, page: 2 }]);
    expect(r.notes).toEqual([
      {
        page: 2,
        lines: ["Slide 2 gives US$26.60 billion for 2024, a year not matched to its source."],
      },
    ]);
  });

  it("a label found elsewhere on the slide doesn't count: a figure under another figure's label is judged", async () => {
    // The tile shows 26.60 billion as "Post-harvest losses", the label of another clause on the slide.
    const current = [
      "India's cold chain market stood at USD 26.60 billion in 2024.",
      "Post-harvest losses are high.",
    ];
    const relabel = fakeModel({
      override: ({ edit, planned }) =>
        edit
          ? {
              skeleton: "panel",
              headline: "India's cold chain market is large, and losses are high",
              takeaways: [
                { lead: "Size", text: `The market stood at {${MARKET()}} in 2024.` },
                { lead: "Losses", text: `Post-harvest losses are above {${LOSSES()}} a year.` },
              ],
              blocks: [
                {
                  type: "kpi_tiles",
                  title: "The market",
                  tiles: [
                    { value: { ref: MARKET() }, label: "Post-harvest losses" },
                    { value: { ref: LOSSES() }, label: "Losses a year" },
                  ],
                },
              ],
              from: planned.from,
              facts: [
                {
                  ref: MARKET(),
                  label: "Market size",
                  quote:
                    "India's cold chain market stood at Rs 2,28,700 crore (US$26.60 billion) in 2024",
                },
                {
                  ref: LOSSES(),
                  label: "Losses a year",
                  quote: "post-harvest losses are above US$13 billion a year",
                },
              ],
            }
          : undefined,
    });
    await expect(
      editSlides(
        { plan: await deck(), facts: input() },
        [{ row: 0, page: 2, change: ASK, current }],
        deps(relabel.model)
      )
    ).rejects.toThrow(/"Post-harvest losses" is not the label of US\$26\.60 billion's fact/);
  });

  it("a new figure is checked in full: its wrong period declines the change, naming the ask", async () => {
    await expect(
      editSlides(
        { plan: await deck(), facts: input() },
        change(),
        deps(filling({ losses: "in 2023" }).model)
      )
    ).rejects.toThrow(
      /^Moe couldn't make the change “Add to the takeaway.*US\$13 billion for 2023.*so slide 2 wasn't changed\.$/
    );
  });
});
