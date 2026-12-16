/**
 * Proof run 13 Oct (E, F, G): a one-slide edit wrote "share … reached 4,272,145" and was never looked at; a new deck's
 * price is 4¢ + 1.6¢ a slide, and a short file is billed for what it holds; the trace counts the visual review and the
 * source reads. A change to a deck is priced per slide it writes, from what that slide reads (4 Nov: the flat 2¢ stopped
 * a normal one-slide add once C3b gave it its material).
 */
import { describe, expect, it, vi } from "vitest";
import { fileJobSchema, fileOfferSchema, type FileJob } from "@simplesurface/shared";
import {
  chargeableUsd,
  createOffer,
  jobCapUsd,
  readJob,
  startJob,
  type FileServices,
} from "../../lib/file-jobs.js";
import {
  editQuote,
  estimateSlidesUsd,
  pptxAgent,
  writtenSlideCosts,
  writtenSlideUsd,
} from "../../document-agents/pptx.js";
import { wordsMessages } from "../prompts.js";
import { primaryPriceOf } from "../../moe-next/models.js";
import type { GatheredMaterial } from "../../file-maker/material.js";
import {
  fakeServices,
  outlineOfRows,
  REPORT_MD,
  THREAD,
  USER,
  WS,
} from "../../document-agents/__tests__/helpers.js";
import { factsDigest, readFacts } from "../facts.js";
import { addDigestChars, editSlide, SlideEditError } from "../edit.js";
import type { MakerDeps } from "../types.js";
import { fakeModel, sampleFacts, slidesXml, makeDeck } from "./fake-model.js";

const DATE = "13 October 2026";
const deps = (model: ReturnType<typeof fakeModel>["model"], extra: Partial<MakerDeps> = {}) => ({
  model,
  signal: new AbortController().signal,
  ...extra,
});
const render = async (pptx: Buffer) =>
  Array.from({ length: slidesXml(pptx).size }, (_, i) => ({ n: i + 1, png: Buffer.from("png") }));

describe("editing one slide", () => {
  it("declines in plain words when the facts can't support the change; the file is not touched", async () => {
    const made = await makeDeck(sampleFacts(), { pages: 6, date: DATE }, deps(fakeModel().model));
    const fake = fakeModel({
      override: ({ edit }) =>
        edit ? { decline: "the sources give 11 million, not 15 million (R3:n1)" } : undefined,
    });
    await expect(
      editSlide(
        { plan: made.plan, facts: sampleFacts() },
        3,
        "Lead with China's share",
        deps(fake.model)
      )
    ).rejects.toThrow(
      new SlideEditError("The sources give 11 million, not 15 million, so slide 3 wasn't changed.")
    );
  });

  it("never makes content false: a count called a share is refused, round after round", async () => {
    const made = await makeDeck(sampleFacts(), { pages: 6, date: DATE }, deps(fakeModel().model));
    const facts = readFacts(sampleFacts());
    const count = [...facts.figures.values()].find((f) => f.written === "8,500")!;
    const fake = fakeModel({
      override: ({ edit, planned }) =>
        edit || !edit
          ? {
              skeleton: "full",
              headline: `Blinkit's share reached {${count.key}}`,
              blocks: [
                {
                  type: "points",
                  title: "What moved",
                  items: [
                    {
                      icon: "target",
                      heading: "Density",
                      text: "More stores per area shortened every trip.",
                    },
                    {
                      icon: "truck",
                      heading: "Delivery",
                      text: "Riders finished more runs each hour.",
                    },
                  ],
                },
              ],
              from: [...planned.from, count.itemId],
              // The model reads 8,500 as a share; code checks that against the source's own words.
              facts: [
                {
                  ref: count.key,
                  label: "Blinkit's share",
                  unit: "%",
                  quote: "| Blinkit | 8,500 | 15,200 | 24,800 |",
                },
              ],
            }
          : undefined,
    });
    await expect(
      editSlide(
        { plan: made.plan, facts: sampleFacts() },
        3,
        "Lead with Blinkit's share",
        deps(fake.model)
      )
    ).rejects.toThrow(
      // Declined naming what was asked (walk 5 Nov, Check B), with the check that stood.
      /^Moe couldn't make the change “Lead with Blinkit's share” with every figure on its source \(the sources don't give 8,500 in %\), so slide 3 wasn't changed\.$/
    );
  });

  it("the changed slide is rendered and reviewed like the others, and only it", async () => {
    const made = await makeDeck(sampleFacts(), { pages: 6, date: DATE }, deps(fakeModel().model));
    const reviewed: number[][] = [];
    const r = await editSlide(
      { plan: made.plan, facts: sampleFacts() },
      3,
      "Plainer",
      deps(fakeModel().model, {
        render,
        review: async (images, onUsd) => {
          reviewed.push(images.map((i) => i.n));
          onUsd?.(0.002);
          return { flags: [] };
        },
      })
    );
    expect(reviewed).toEqual([[3]]);
    expect(r.timings.find((t) => t.step === "render + review")!.usd).toBeCloseTo(0.002, 9);
  });

  it("the edit gets its own card line, and is priced as one slide written", async () => {
    const fake = fakeModel();
    const made = await makeDeck(sampleFacts(), { pages: 6, date: DATE }, deps(fake.model));
    const { withPlan } = await import("../plan-file.js");
    const bytes = withPlan(made.pptx, { plan: made.plan, facts: sampleFacts() });
    const edit = { fileId: "f1", slide: 3, change: "Say it more plainly" };
    const res = await pptxAgent.make(
      {
        title: "t",
        aim: null,
        parts: [],
        leftOut: [],
        figures: [],
        sources: [],
        markdown: "",
        plainMarkdown: "",
        text: "",
        words: 0,
        tables: 0,
      },
      { edit: JSON.stringify(edit) },
      {
        onStep: () => {},
        onSpend: () => {},
        signal: new AbortController().signal,
        model: fake.model,
        readDocument: async () => bytes,
      }
    );
    // An older job's one-slide change is read too; the card's line says what changed, from code.
    expect(res.resultLine).toBe("Slide 3 changed; the other 5 are as they were.");
    expect(res.replaces?.documentId).toBe("f1");
    expect(
      pptxAgent.quote(
        {
          documentId: "d",
          title: "t",
          aim: null,
          headMarkdown: "",
          parts: [],
          sourcesMarkdown: "",
          sources: [],
          takenAt: "",
        },
        { edit: { fileId: edit.fileId, changes: [{ slide: edit.slide, change: edit.change }] } }
      ).usd
    ).toBe(editQuote({ fileId: edit.fileId, changes: [{ slide: 3, change: edit.change }] }).usd);
  });
});

/**
 * Evals 4 Nov (decks d3 t3, "Add one more slide"): on DeepSeek V4 Pro (casual) the one-slide add spent $0.02795 in its
 * write step before C3b (job abeedd3a) and $0.03484 after (job e09c72a8), against a flat 2¢ price and so a $0.03 cap:
 * the job was stopped mid-write. Its material was the chat's first answer (536 words, about 3,400 characters).
 */
const EVAL = {
  flatUsd: 0.02,
  writeBeforeC3b: 0.02795,
  writeAfterC3b: 0.03484,
  materialChars: 3_400,
};
const CAP_FACTOR = 1.5;
const addOne = {
  fileId: "f1",
  changes: [{ kind: "add" as const, slide: 5, change: "the top firms by deal value" }],
};

describe("a change to a deck is priced from what it writes", () => {
  it("the eval's add, at its real material, stays under its cap; the flat price's cap did not", () => {
    const quote = editQuote(addOne, "casual", new Map([[0, EVAL.materialChars]]));
    expect(CAP_FACTOR * EVAL.flatUsd).toBeLessThan(EVAL.writeAfterC3b);
    expect(CAP_FACTOR * quote.usd).toBeGreaterThan(EVAL.writeAfterC3b * 1.2);
    // Honest, not padded: about what the add really spends. Its write step (between the two runs'), then the look a
    // change runs at the finished slide (walk 10 Nov: a look, a visual fix and a second look), priced by its own parts.
    const c = writtenSlideCosts(EVAL.materialChars, "casual");
    const look = c.visualFix + 2 * c.look;
    expect(quote.usd).toBeGreaterThan(EVAL.writeBeforeC3b + look);
    expect(quote.usd).toBeLessThan(EVAL.writeAfterC3b + look);
    // Pinned: the eval's add on DeepSeek V4 Pro prices at $0.0441 (it was $0.0320 before the look was counted).
    expect(quote.usd).toBeCloseTo(0.0441, 4);
    // Never a new deck's price for one slide: no planning is paid for.
    expect(quote.usd).toBeLessThan(estimateSlidesUsd(1, "casual"));
    expect(quote.units).toBe("1 slide added");
  });

  it("more material costs more, up to what a new slide reads; material not known yet is priced at that most", () => {
    const at = (chars: number) => editQuote(addOne, "casual", new Map([[0, chars]])).usd;
    expect(at(500)).toBeLessThan(at(EVAL.materialChars));
    expect(at(EVAL.materialChars)).toBeLessThan(at(addDigestChars()));
    expect(at(addDigestChars() * 3)).toBe(at(addDigestChars()));
    expect(editQuote(addOne, "casual").usd).toBe(at(addDigestChars()));
    // A one-slide add pays for its own look at the finished slide, which a new deck shares across its set (walk 10 Nov):
    // at the most material it can pass a one-slide deck's share, and stays under a two-slide deck's price.
    expect(at(addDigestChars())).toBeLessThan(estimateSlidesUsd(2, "casual"));
  });

  it("changed slides take the same formula: each slide once, a removal or a title alone nothing", () => {
    const changeOne = editQuote({ fileId: "f1", changes: [{ slide: 3, change: "plainer" }] });
    expect(changeOne.usd).toBeGreaterThan(EVAL.flatUsd);
    expect(changeOne.usd).toBeLessThan(writtenSlideUsd(EVAL.materialChars));
    const same = editQuote({
      fileId: "f1",
      changes: [
        { slide: 3, change: "plainer" },
        { slide: 3, change: "and shorter" },
        { kind: "remove", slide: 4, change: "" },
      ],
    });
    expect(same.usd).toBe(changeOne.usd);
    expect(editQuote({ fileId: "f1", changes: [], title: "New name" }).usd).toBe(0);
    const both = editQuote(
      {
        fileId: "f1",
        changes: [{ slide: 3, change: "plainer" }, ...addOne.changes],
      },
      "casual",
      new Map([[1, EVAL.materialChars]])
    );
    expect(both.usd).toBeCloseTo(changeOne.usd + writtenSlideUsd(EVAL.materialChars), 12);
  });

  it("a slide changed by its words alone (added by hand) runs inside a changed slide's cap, at the most facts it reads", () => {
    // The words route is decided in the job, after the file is read: the card prices it as any changed slide.
    const facts = readFacts(sampleFacts());
    const items = factsDigest(facts, addDigestChars(), "lead with the margin");
    expect(items.reduce((n, i) => n + i.text.length, 0)).toBeGreaterThan(addDigestChars() * 0.9);
    const asked = wordsMessages(facts, {
      page: 6,
      change: "lead with the margin",
      paragraphs: ["Margins turn", "Stores got denser", "Riders do more runs"],
      items,
    });
    const chars = asked.reduce(
      (n, m) => n + (typeof m.content === "string" ? m.content.length : 0),
      0
    );
    // Three calls, each with a full slide's reply (its paragraphs are fewer words), on the casual slides model.
    const p = primaryPriceOf("deepseek-v4-pro");
    const wordsUsd = (3 * ((chars / 3.2) * p.in + 1_200 * p.out)) / 1e6;
    const priced = editQuote({
      fileId: "f1",
      changes: [{ slide: 6, change: "lead with the margin" }],
    });
    expect(wordsUsd).toBeLessThan(CAP_FACTOR * priced.usd);
  });

  it("the serious tier's slides model prices its slides, as its spend runs", () => {
    const casual = editQuote(
      { fileId: "f1", changes: [{ slide: 3, change: "plainer" }] },
      "casual"
    );
    const serious = editQuote(
      { fileId: "f1", changes: [{ slide: 3, change: "plainer" }] },
      "serious"
    );
    expect(serious.usd).toBeGreaterThan(2 * casual.usd);
  });
});

describe("one price, and less when the file comes back short", () => {
  it("the quote is 4¢ + 1.6¢ a slide", () => {
    expect(estimateSlidesUsd(15)).toBeCloseTo(0.28, 9);
    expect(estimateSlidesUsd(40)).toBeCloseTo(0.68, 9);
  });

  const SOURCE = REPORT_MD.split("## Sources")[0]!;
  const MATERIAL: GatheredMaterial = {
    answer: `## Answer 2\n\n${SOURCE}`,
    answerNumbers: [2],
    sources: [{ n: 1, title: "Market study", url: "https://x.test/m", text: SOURCE }],
    uploads: [],
    notes: [],
    usd: 0.003,
  };
  async function run(model: ReturnType<typeof fakeModel>["model"], slides: number) {
    const made = fakeServices({ model, material: async () => MATERIAL });
    const svc: FileServices = made.svc;
    const offer = fileOfferSchema.parse(
      await createOffer(svc, {
        threadId: THREAD,
        workspaceId: WS,
        userId: USER,
        documentId: null,
        format: "pptx",
        request: { what: "slides of the market answer" },
        hints: { outline: outlineOfRows(slides - 1) },
      })
    );
    const job = fileJobSchema.parse(
      await startJob(svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: false,
      })
    );
    await vi.waitFor(
      async () => expect((await svc.store.getJob(job.id))!.status).not.toBe("running"),
      {
        timeout: 30_000,
        interval: 10,
      }
    );
    const done: FileJob = fileJobSchema.parse(await readJob(svc, job.id));
    // The quote stays on the stored offer (the start charges it); the offer sent carries no price.
    const quoteUsd = (await svc.store.getOffer(offer.offerId))!.quoteUsd;
    return { done, quoteUsd, calls: made.calls, row: (await svc.store.getJob(job.id))! };
  }

  // Every file is charged what it spent, never above its hard budget (jobCapUsd), plus the 20% margin settle() adds.
  const margined = (usd: number) => Math.round(usd * 1.2 * 1e6) / 1e6;

  it("delivered as asked: billed the real spend (under the cap), not the quote", async () => {
    const { done, quoteUsd, calls, row } = await run(fakeModel().model, 8);
    const cap = jobCapUsd(row);
    expect(cap).toBeCloseTo(1.5 * estimateSlidesUsd(8), 9);
    const { billedUsd, spentUsd } = calls.settle[0]!;
    expect(spentUsd).toBeGreaterThan(0);
    expect(spentUsd).toBeLessThan(cap);
    expect(billedUsd).toBeCloseTo(chargeableUsd(spentUsd, cap), 9);
    expect(billedUsd).toBeCloseTo(spentUsd, 9);
    expect(row.spentUsd).toBeCloseTo(spentUsd, 9);
    expect(done.chargedUsd).toBeCloseTo(margined(billedUsd), 9);
    expect(done.chargedUsd).toBeLessThan(quoteUsd);
  }, 60_000);

  it("the trace counts the model calls and no source read (a deck reads no page again); the row keeps the true spend", async () => {
    const { row } = await run(fakeModel().model, 6);
    const trace = row.detail.trace;
    expect(trace.map((t) => t.step)).not.toContain("read sources");
    const traced = trace.reduce((n, t) => n + t.usd, 0);
    expect(row.spentUsd).toBeCloseTo(traced, 9);
  }, 60_000);
});
