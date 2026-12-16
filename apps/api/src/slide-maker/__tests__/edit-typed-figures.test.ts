/**
 * A change, an add and a words-only change repair a figure the model TYPED, as a new deck's build does (4 Nov: the
 * decks eval d3 t3 and the staging walk were refused "Takeaway 2 types a figure" though the material held the figure):
 * a typed figure the slide's facts state becomes that fact's ref, printed from it with its source line; one the facts
 * don't hold is still refused.
 */
import { describe, expect, it } from "vitest";
import { editSlides } from "../edit.js";
import { editWords } from "../edit-words.js";
import { readFacts, type FactsInput } from "../facts.js";
import { fakeModel, makeDeck, slidesXml } from "./fake-model.js";
import type { CallOpts } from "../../moe-next/llm.js";
import type { MakerDeps } from "../types.js";

const DATE = "5 November 2026";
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

/** The fill for a change or an add: a panel whose takeaway types `typed`. */
const typing = (typed: string) =>
  fakeModel({
    override: ({ edit, planned, refs }) =>
      edit
        ? {
            skeleton: "panel",
            headline: "Each order now pays for itself",
            takeaways: [
              { lead: "Margin", text: `An order now earns ${typed} after costs.` },
              { lead: "Volume", text: "Stores keep a steady daily flow." },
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

async function deck() {
  const made = await makeDeck(input(), { pages: 4, date: DATE }, deps(fakeModel().model));
  return made.plan;
}

/** The takeaway as the slide prints it: the fact's own figure, with the "$" its source wrote, in its place. */
const PRINTED = /An order now earns\s+\$23\.28\s+after costs\./;

const text = (pptx: Buffer, n: number) =>
  [
    ...slidesXml(pptx)
      .get(n)!
      .matchAll(/<a:t>([^<]*)<\/a:t>/g),
  ]
    .map((m) => m[1])
    .join(" ");

describe("a change repairs a figure the model typed", () => {
  it("a figure the material holds is printed from its ref, with its source line", async () => {
    const r = await editSlides(
      { plan: await deck(), facts: input() },
      [{ row: 0, page: 2, change: "Lead with the margin per order" }],
      deps(typing("$23.28").model)
    );
    expect(r.declined).toEqual([]);
    expect(r.changed).toEqual([{ row: 0, page: 2 }]);
    const words = text(r.pptx, 2);
    expect(words).toMatch(PRINTED);
    expect(words).toContain("Mordor Intelligence");
    // The file's plan holds the ref, not the typed figure.
    const ref = [...readFacts(input()).figures.values()].find((f) => f.written === "$23.28")!.key;
    const held = JSON.stringify(r.plan.slides[0]!.slide);
    expect(held).toContain(`An order now earns {${ref}} after costs.`);
    expect(held).not.toContain("now earns $23.28");
  });

  it("a figure the facts don't hold is still refused", async () => {
    await expect(
      editSlides(
        { plan: await deck(), facts: input() },
        [{ row: 0, page: 2, change: "Lead with the margin per order" }],
        deps(typing("$99.99").model)
      )
    ).rejects.toThrow(/types a figure.*\$99\.99.*so slide 2 wasn't changed\.$/);
  });
});

describe("an added slide repairs a figure the model typed", () => {
  const add = { afterRow: 0, after: 2, ask: "Show the margin per order" };

  it("a figure the material holds is printed from its ref, with its source line", async () => {
    const r = await editSlides(
      { plan: await deck(), facts: input() },
      [],
      deps(typing("$23.28").model),
      { adds: [add] }
    );
    expect(r.declined).toEqual([]);
    expect(r.added).toEqual([{ row: 1, after: 2 }]);
    const words = text(r.pptx, 3);
    expect(words).toMatch(PRINTED);
    expect(words).toContain("Mordor Intelligence");
  });

  it("a figure the facts don't hold goes with its sentence, and the slide is added (never drop a slide)", async () => {
    const r = await editSlides(
      { plan: await deck(), facts: input() },
      [],
      deps(typing("$99.99").model),
      { adds: [add] }
    );
    expect(r.declined).toEqual([]);
    expect(r.added).toEqual([{ row: 1, after: 2 }]);
    const words = text(r.pptx, 3);
    expect(words).not.toContain("99.99");
    expect(words).not.toContain("An order now earns");
    expect(words).toContain("Earned per order");
  });
});

describe("a words-only change keeps its rule: a typed figure stands only if the slide shows it", () => {
  const facts = () => readFacts(input());
  const model = (paragraph: string): MakerDeps["model"] =>
    ({
      chatJSON: async (o: CallOpts) => {
        const data = { paragraphs: [{ n: 1, text: paragraph }] };
        void o;
        return {
          data,
          calls: [
            {
              message: { role: "assistant", content: JSON.stringify(data) },
              finish: "stop",
              host: "together",
              model: "deepseek-v4-pro",
              ms: 1,
              inTok: 100,
              cachedTok: 0,
              outTok: 50,
              thinkTok: 0,
              usd: 0.001,
            },
          ],
        };
      },
    }) as never;
  const target = { page: 3, change: "Give the margin", paragraphs: ["Margin per order"] };

  it("a figure the facts state, typed, is printed from its ref", async () => {
    // Typed as "USD 23.28"; the fact writes it "$23.28", and that is what the paragraph prints.
    const r = await editWords(facts(), [target], deps(model("Each order earns USD 23.28")));
    expect(r.declined).toEqual([]);
    expect(r.done.get(3)).toEqual(["Each order earns $23.28"]);
  });

  it("a figure the facts don't state is declined, and one the slide already shows stays as typed", async () => {
    const no = await editWords(facts(), [target], deps(model("Each order earns $99.99")));
    expect(no.done.size).toBe(0);
    expect(no.declined[0]!.why).toMatch(/types "\$99\.99"/);
    const own = { ...target, paragraphs: ["Margin was $77.10 last year"] };
    const keep = await editWords(facts(), [own], deps(model("Margin was $77.10 in total")));
    expect(keep.done.get(3)).toEqual(["Margin was $77.10 in total"]);
  });
});
