/**
 * Walk 23 Nov, 3.5.5: the deck's intended reader could not be changed on the outline card. Now the card saves the
 * reader the analyst changes it to (saveCard, lib/card-kept.ts `reader`), shows it, and Start carries it to the job,
 * whose plan (simpleslides/plan.ts) is made for it: changing the reader re-plans the deck before it is made.
 *
 * No database, no paid call.
 */
import { describe, expect, it } from "vitest";
import { fileOfferSchema, type FileOffer } from "@simplesurface/shared";
import {
  carriedHints,
  createOffer,
  saveCard,
  startJob,
  type FileServices,
} from "../../lib/file-jobs.js";
import { cardEdited } from "../../lib/card-kept.js";
import { cardText, type ArtefactRow } from "../../routes/moe/artefact-read.js";
import type { OutlineIn } from "../deck-material.js";
import { planMessages } from "../../simpleslides/plan.js";
import { readFacts } from "../../slide-maker/facts.js";
import { fakeModel } from "../../slide-maker/__tests__/fake-model.js";
import { DOC_ID, fakeServices, THREAD, USER, WS } from "./helpers.js";

const OUTLINE: OutlineIn[] = [
  { title: "The German pod market reached €1.9B in 2025", from: { answers: [1] } },
  { title: "Launch with one discounter first", from: { answers: [3] } },
];

const services = () =>
  fakeServices({
    model: fakeModel().model,
    material: async () => {
      throw new Error("a deck never reads the chat file material");
    },
  }).svc;

const offerFor = async (svc: FileServices, reader?: string) =>
  fileOfferSchema.parse(
    await createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: DOC_ID,
      format: "pptx",
      request: { what: "slides of the market answers" },
      hints: { outline: OUTLINE, ...(reader ? { reader } : {}) },
    })
  );

const kept = (o: FileOffer) => o.outline!.map((r) => ({ id: r.id, title: r.title }));
const readerOf = (o: FileOffer) => o.questions.find((q) => q.id === "reader")?.picked;

describe("3.5.5: the reader is changed on the card", () => {
  it("a changed reader is saved, and the card shows it in place of the offer's", async () => {
    const svc = services();
    const offer = await offerFor(svc, "the category director");
    expect(readerOf(offer)).toBe("the category director");
    const saved = fileOfferSchema.parse(
      await saveCard(svc, offer.offerId, {
        cardVersion: 0,
        outline: kept(offer),
        reader: "  the   investment committee ",
      })
    );
    expect(readerOf(saved)).toBe("the investment committee");
    // One reader line, never two.
    expect(saved.questions.filter((q) => q.id === "reader")).toHaveLength(1);
  });

  it("a card offered with no reader gets one when the analyst names it", async () => {
    const svc = services();
    const offer = await offerFor(svc);
    expect(offer.questions).toEqual([]);
    const saved = fileOfferSchema.parse(
      await saveCard(svc, offer.offerId, {
        cardVersion: 0,
        outline: kept(offer),
        reader: "the board",
      })
    );
    expect(readerOf(saved)).toBe("the board");
  });

  it("Make carries the card's reader to the job, and the plan is made for it", async () => {
    const svc = services();
    const offer = await offerFor(svc, "the category director");
    await saveCard(svc, offer.offerId, {
      cardVersion: 0,
      outline: kept(offer),
      reader: "the investment committee",
    });
    // A Start that sends no reader of its own (a typed go): the card's saved reader.
    const job = await startJob(svc, offer.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
      cardVersion: 1,
    });
    expect(job).toHaveProperty("id");
    const stored = (await svc.store.getJob((job as { id: string }).id))!;
    expect(stored.detail.answers.reader).toBe("the investment committee");
    // The plan reads the job's reader (simpleslides/make.ts answers.reader → planDeck): it is planned for the new one.
    const facts = readFacts({ title: "Pods", sources: [] });
    const user = planMessages(facts, stored.detail.answers.reader!, null, [], [])[1]!.content;
    expect(user).toContain("the investment committee");
    expect(user).not.toContain("the category director");
  });

  it("Make sends the reader the card shows, on a card offered with none", async () => {
    const svc = services();
    const offer = await offerFor(svc);
    const job = await startJob(svc, offer.offerId, {
      userId: USER,
      answers: { reader: "the board" },
      onlyPartsWithMaterial: false,
    });
    const stored = (await svc.store.getJob((job as { id: string }).id))!;
    expect(stored.detail.answers.reader).toBe("the board");
  });

  it("the reader the analyst set stays through research, over the one Moe names again", async () => {
    const svc = services();
    const first = await offerFor(svc, "the category director");
    await saveCard(svc, first.offerId, {
      cardVersion: 0,
      outline: kept(first),
      reader: "the investment committee",
    });
    const open = (await svc.store.getOffer(first.offerId))!;
    expect(carriedHints(open, { outline: OUTLINE, reader: "the category director" }).reader).toBe(
      "the investment committee"
    );
  });

  it("a changed reader is an edit Moe is told of", async () => {
    const svc = services();
    const offer = await offerFor(svc, "the category director");
    await saveCard(svc, offer.offerId, {
      cardVersion: 0,
      outline: kept(offer),
      reader: "the investment committee",
    });
    const o = (await svc.store.getOffer(offer.offerId))!;
    expect(
      cardEdited(o.detail.outline!, o.detail.kept, {
        title: o.detail.title ?? null,
        reader: o.detail.hints?.reader ?? null,
      })
    ).toBe(true);
    const row: ArtefactRow = {
      id: o.id,
      kind: o.kind,
      format: o.format,
      status: o.status,
      detail: o.detail,
      offerId: null,
      resultDocumentId: null,
    };
    expect(cardText(row)).toContain("the investment committee");
  });
});

/**
 * #1220 meets #1223 (24 Nov merge): the reader set on the card re-plans the deck before the storyline is approved, and
 * never unsettles what was approved. Before sign-off it carries into the researched card beside the analyst's titles;
 * after sign-off a reader-only change goes to the job's plan and leaves the approved titles as they are.
 */
describe("3.5.5 with the signed-off storyline (#1223)", () => {
  const SIGNED = ["Germany is the largest pod market", "One discounter opens the market"];
  const FIRST: OutlineIn[] = SIGNED.map((title) => ({ title, from: {} }));
  const RESEARCHED: OutlineIn[] = [
    { title: "The German pod market reached €1.9B in 2025", from: { answers: [1] } },
    { title: "Launch with one discounter first", from: { answers: [3] } },
  ];
  const offerWith = async (svc: FileServices, hints: Record<string, unknown>) =>
    fileOfferSchema.parse(
      await createOffer(svc, {
        threadId: THREAD,
        workspaceId: WS,
        userId: USER,
        documentId: DOC_ID,
        format: "pptx",
        request: { what: "slides of the market answers" },
        hints: hints as never,
      })
    );

  it("before sign-off: a reader changed on the first outline carries into the researched card, titles held", async () => {
    const svc = services();
    const first = await offerWith(svc, {
      outline: FIRST,
      firstOutline: true,
      reader: "the category director",
    });
    const mine = "Germany buys more pods than any market in Europe";
    await saveCard(svc, first.offerId, {
      cardVersion: 0,
      outline: first.outline!.map((r, i) => ({ id: r.id, title: i === 0 ? mine : r.title })),
      reader: "the investment committee",
    });
    // Research runs; Moe offers the card again with his own titles and his reader.
    const researched = await offerWith(svc, {
      outline: RESEARCHED,
      reader: "the category director",
    });
    expect(researched.outline!.map((r) => r.title)).toEqual([mine, SIGNED[1]]);
    expect(researched.outline![0]!.retitled).toBe(RESEARCHED[0]!.title);
    expect(readerOf(researched)).toBe("the investment committee");
  });

  it("after sign-off: a reader-only change goes to the plan and leaves the approved titles", async () => {
    const svc = services();
    await offerWith(svc, { outline: FIRST, firstOutline: true, reader: "the category director" });
    const researched = await offerWith(svc, {
      outline: RESEARCHED,
      reader: "the category director",
    });
    const approved = researched.outline!.map((r) => r.title);
    expect(approved).toEqual(SIGNED);
    const saved = fileOfferSchema.parse(
      await saveCard(svc, researched.offerId, {
        cardVersion: 0,
        outline: kept(researched),
        reader: "the investment committee",
      })
    );
    expect(saved.outline!.map((r) => r.title)).toEqual(approved);
    // Moe's suggestions stay suggestions: the reader change takes none of them.
    expect(saved.outline!.map((r) => r.retitled ?? null)).toEqual(
      researched.outline!.map((r) => r.retitled ?? null)
    );
    const job = await startJob(svc, researched.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
      cardVersion: 1,
    });
    expect(job).toHaveProperty("id");
    const stored = (await svc.store.getJob((job as { id: string }).id))!;
    expect(stored.detail.answers.reader).toBe("the investment committee");
  });
});
