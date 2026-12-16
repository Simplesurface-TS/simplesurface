/**
 * A deck from its outline (decks S2), end to end through the job runner with the slide maker's fake model and the
 * chat's own answers as material: no database, no paid call, no page read. One price, the quote.
 */
import { describe, expect, it, vi } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { fileJobSchema, fileOfferSchema, type FileJob } from "@simplesurface/shared";
import {
  createOffer,
  offerShown,
  readJob,
  startJob,
  type FileServices,
} from "../../lib/file-jobs.js";
import { makeFileTool, offerLine } from "../make-file.js";
import { estimateSlidesUsd } from "../pptx.js";
import { planOf } from "../../slide-maker/plan-file.js";
import { pagesOf } from "../../slide-maker/make.js";
import { readFacts } from "../../slide-maker/facts.js";
import { fakeModel } from "../../slide-maker/__tests__/fake-model.js";
import type { OutlineIn } from "../deck-material.js";
import type { ThreadMessage } from "../../moe-next/update/material.js";
import {
  DECK_CHAT,
  DECK_SOURCES,
  DOC_ID,
  fakeServices,
  REPORT_MD,
  THREAD,
  USER,
  WS,
} from "./helpers.js";

/** Six slides: the cover and five rows over the three answers and one simpledoc part. */
const OUTLINE: OutlineIn[] = [
  { title: "The German pod market reached €1.9B in 2025", from: { answers: [1] } },
  { title: "Private label holds a fifth of pod sales", from: { answers: [1] } },
  {
    title: "Discounters sell private-label pods far below the leading brand",
    from: { answers: [2] },
  },
  { title: "Prices in the simpledoc agree", from: { parts: ["Pricing"] } },
  { title: "Launch with one discounter first", from: { answers: [3] } },
];

function services(over: Partial<FileServices> & { md?: string } = {}) {
  const fake = fakeModel();
  const material: string[] = [];
  const made = fakeServices({
    model: fake.model,
    // Never read for a deck: no page is read again and no upload is slide material.
    material: async (offer) => {
      material.push(offer.id);
      throw new Error("a deck never reads the chat file material");
    },
    ...over,
  });
  return { ...made, material };
}

async function settled(svc: FileServices, jobId: string): Promise<FileJob> {
  await vi.waitFor(
    async () => expect((await svc.store.getJob(jobId))!.status).not.toBe("running"),
    { timeout: 30_000, interval: 10 }
  );
  return fileJobSchema.parse(await readJob(svc, jobId));
}

const offerFor = async (
  svc: FileServices,
  documentId: string | null,
  hints: { outline?: OutlineIn[]; reader?: string; title?: string } = { outline: OUTLINE },
  request: { what: string; answers?: number[] } = { what: "slides of the market answers" }
) =>
  createOffer(svc, {
    threadId: THREAD,
    workspaceId: WS,
    userId: USER,
    documentId,
    format: "pptx",
    request,
    hints: { outline: OUTLINE, ...hints },
  });

describe("a deck from its outline", () => {
  it("offers the outline's rows, priced for rows plus the cover, and says so to Moe", async () => {
    const { svc, mem } = services();
    const offer = fileOfferSchema.parse(await offerFor(svc, DOC_ID));
    expect(offer).toMatchObject({
      format: "pptx",
      // A deck's simpledoc is material its rows name, never the deck's own report.
      documentId: null,
      title: "Coffee pods, Germany",
      units: "6 slides",
      blocked: null,
    });
    expect(offer.outline!.map((r) => r.title)).toEqual(OUTLINE.map((r) => r.title));
    expect(offer.outline!.map((r) => r.id)).toEqual(["r1", "r2", "r3", "r4", "r5"]);
    expect(offer.outline![0]!.fromLabel).toBe("From: the answer “The market”");
    expect(offer.outline![3]!.fromLabel).toBe("From: simpledoc part “Pricing”");
    expect(offer.outline!.every((r) => !r.flag)).toBe(true);
    // No count to pick: the count is the rows.
    expect(offer.questions.some((q) => q.id === "slides")).toBe(false);
    expect(offer).not.toHaveProperty("quoteUsd");
    expect(mem.offers.get(offer.offerId)!.quoteUsd).toBe(
      Math.round(estimateSlidesUsd(6) * 1.2 * 1e6) / 1e6
    );
    expect(mem.offers.get(offer.offerId)!.detail.deckDocumentId).toBe(DOC_ID);
    expect(offerLine(offer)).toMatch(
      /^Card shown \(offer:\/\/[0-9a-f-]+\): Slides "Coffee pods, Germany", 6 slides with the cover\.\n2 "The German pod market reached €1\.9B in 2025" · From: the answer “The market”\n/
    );
  });

  it("the offer stores the outline and gives it back as it was", async () => {
    const { svc } = services();
    const offer = fileOfferSchema.parse(await offerFor(svc, DOC_ID));
    const { toFileOffer } = await import("../../lib/file-jobs.js");
    const again = fileOfferSchema.parse(toFileOffer((await svc.store.getOffer(offer.offerId))!));
    expect(again.outline).toEqual(offer.outline);
    expect(again.outline!.map((r) => r.from)).toEqual(OUTLINE.map((r) => r.from));
  });

  it("make_file reads the parts of answers a row names (walk 5 Nov), and the card keeps them", async () => {
    let got: OutlineIn[] | undefined;
    const tool = makeFileTool({
      offer: async (_format, _request, hints) => {
        got = hints?.outline;
        return { status: 422, error: "x", message: "x" } as never;
      },
    });
    await tool({
      what: "slides",
      format: "pptx",
      outline: [
        {
          title: "The market",
          from: {
            answerParts: [
              { answer: 1, part: "  The   market " },
              { answer: 1, part: "The market" },
              { answer: 0, part: "Nothing" },
              { answer: 2, part: "" },
              "junk",
            ],
          },
        },
      ],
    });
    expect(got![0]!.from).toEqual({ answerParts: [{ answer: 1, part: "The market" }] });
    const { svc } = services();
    const offer = fileOfferSchema.parse(
      await offerFor(svc, DOC_ID, {
        outline: [
          { title: "The market", from: { answerParts: [{ answer: 1, part: "The market" }] } },
        ],
      })
    );
    expect(offer.outline![0]).toMatchObject({
      from: { answerParts: [{ answer: 1, part: "The market" }] },
      fromLabel: "From: answer 1’s “The market”",
    });
    expect(offer.outline![0]!.flag).toBeUndefined();
  });

  it("make_file carries a row's message and files, and the deck's thesis (Phase 1 S1); an unknown message is dropped", async () => {
    let got: { outline?: OutlineIn[]; thesis?: string } | undefined;
    const tool = makeFileTool({
      offer: async (_format, _request, hints) => {
        got = hints;
        return { status: 422, error: "x", message: "x" } as never;
      },
    });
    await tool({
      what: "slides",
      format: "pptx",
      thesis: "  Pods   will pass 2B by 2030 ",
      outline: [
        {
          title: "a",
          message: "ranking",
          from: { answers: [1], files: [" report.pdf ", "report.pdf", ""] },
        },
        { title: "b", message: "poetry", from: { answers: [1] } },
        { title: "c", from: { answers: [1] } },
      ],
    });
    expect(got!.thesis).toBe("Pods will pass 2B by 2030");
    expect(got!.outline![0]).toEqual({
      title: "a",
      message: "ranking",
      from: { answers: [1], files: ["report.pdf"] },
    });
    // An unknown message is dropped; absent fields leave the row exactly as before.
    expect(got!.outline![1]).toEqual({ title: "b", from: { answers: [1] } });
    expect(got!.outline![2]).toEqual({ title: "c", from: { answers: [1] } });
  });

  it("an answer past the chat's count or a part the simpledoc lacks makes no card; Moe gets the lists to fix it", async () => {
    const { svc, mem } = services();
    const out = await offerFor(svc, DOC_ID, {
      outline: [
        ...OUTLINE.slice(0, 2),
        { title: "Decisions for the first 90 days", from: { parts: ["90-day decisions"] } },
        { title: "What the board asked", from: { answers: [9] } },
        { title: "", from: { answers: [1] } },
      ],
    });
    expect(out).toMatchObject({ status: 422, error: "bad_reference" });
    expect(mem.offers.size).toBe(0);
    const tool = makeFileTool({ offer: async () => out as never });
    const said = await tool({
      what: "slides",
      format: "pptx",
      outline: [{ title: "x", from: {} }],
    });
    expect(said.segment).toBeNull();
    expect(said.text).toBe(
      'No card was made: slide 4 names the simpledoc part "90-day decisions"; slide 5 names answer 9; slide 6 has no title. ' +
        'This chat has answers 1–3: 1 "The market", 2 "Prices", 3 "Who to launch with". ' +
        `The simpledoc's parts: "1 · Market size", "2 · Suppliers", "3 · Pricing". Call make_file again with these.`
    );
  });

  it("a row with nothing usable behind it is flagged; Moe is told, and Start refuses it in plain words", async () => {
    const { svc } = services();
    const offer = fileOfferSchema.parse(
      await offerFor(svc, DOC_ID, {
        outline: [
          ...OUTLINE.slice(0, 2),
          { title: "Suppliers", from: { parts: ["2 · Suppliers"] } },
          { title: "Nothing named", from: {} },
        ],
      })
    );
    const flags = offer.outline!.map((r) => r.flag ?? null);
    expect(flags[0]).toBeNull();
    expect(flags[2]).toBe(
      "Nothing to draw on yet for simpledoc part “2 · Suppliers”: remove it, or ask Moe to write it."
    );
    // A row that names nothing is a slide in words: it holds nothing.
    expect(flags[3]).toBeNull();
    expect(offerLine(offer)).toMatch(/1 of the 5 slides have nothing behind them yet \(4\)/);
    const refused = await startJob(svc, offer.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
    });
    expect(refused).toMatchObject({
      status: 422,
      error: "outline_flagged",
      message:
        "Slide 4 has nothing to draw on yet. Remove it from the outline, or ask Moe to write it.",
    });
    // With the flagged rows removed on the card, it starts.
    const job = await startJob(svc, offer.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
      outline: [
        { id: "r1", title: "" },
        { id: "r2", title: "" },
      ],
    });
    expect(job).toMatchObject({ status: "running" });
    await settled(svc, (job as FileJob).id);
  }, 60_000);

  it("a part not written yet in the simpledoc is flagged; a row naming nothing is a slide in words", async () => {
    const { svc } = services();
    const offer = fileOfferSchema.parse(
      await offerFor(svc, DOC_ID, {
        outline: [
          { title: "Suppliers", from: { parts: ["2 · Suppliers"] } },
          { title: "Nothing named", from: {} },
        ],
      })
    );
    expect(offer.outline![0]!.flag).toMatch(/^Nothing to draw on yet for simpledoc part/);
    expect(offer.outline![1]!.flag).toBeUndefined();
  });

  it("a deck whose last row is in words (names nothing) starts: it is not held, and asking again can't loop", async () => {
    const { svc } = services();
    const offer = fileOfferSchema.parse(
      await offerFor(svc, DOC_ID, {
        outline: [...OUTLINE.slice(0, 2), { title: "What we'd do next", from: {} }],
      })
    );
    expect(offer.outline!.map((r) => r.flag ?? null)).toEqual([null, null, null]);
    const job = await startJob(svc, offer.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
    });
    expect(job).toMatchObject({ status: "running" });
    await settled(svc, (job as FileJob).id);
  }, 60_000);

  it("a deck needs no simpledoc: its rows draw on the chat's answers", async () => {
    const { svc } = services();
    const offer = fileOfferSchema.parse(
      await offerFor(svc, null, { outline: OUTLINE.filter((r) => r.from.answers) })
    );
    expect(offer.outline!.every((r) => !r.flag)).toBe(true);
    expect(offer.units).toBe("5 slides");
  });

  it("the title field starts as Moe's title, else the simpledoc's name, else the first answer the outline names", async () => {
    const headings: (number[] | null)[] = [];
    const { svc } = services({
      answerHeading: async (_thread, answers) => {
        headings.push(answers);
        return "How enterprises buy inference";
      },
    });
    // With no simpledoc, the outline names the chat's answers only (a part it lacks would make no card).
    const fromChat = OUTLINE.filter((r) => r.from.answers);
    const moes = fileOfferSchema.parse(
      await offerFor(
        svc,
        null,
        { outline: fromChat, title: "The inference market" },
        { what: "15 slides on this" }
      )
    );
    expect(moes).toMatchObject({
      title: "The inference market",
      documentTitle: "The inference market",
    });
    const named = fileOfferSchema.parse(await offerFor(svc, DOC_ID));
    expect(named.title).toBe("Coffee pods, Germany");
    const heading = fileOfferSchema.parse(
      await offerFor(
        svc,
        null,
        { outline: [OUTLINE[2]!, OUTLINE[4]!] },
        { what: "Fix the 15-slide deck for the review" }
      )
    );
    expect(heading.title).toBe("How enterprises buy inference");
    expect(headings).toEqual([[2]]);
    // A change to slides made earlier has no title field and no outline.
    const edit = fileOfferSchema.parse(
      await createOffer(svc, {
        threadId: THREAD,
        workspaceId: WS,
        userId: USER,
        documentId: DOC_ID,
        format: "pptx",
        hints: { edit: { fileId: "f1", changes: [{ slide: 2, change: "shorter" }] } },
      })
    );
    expect(edit).not.toHaveProperty("title");
    expect(edit).not.toHaveProperty("outline");
  });

  it("slides with no outline: no offer, in plain words", async () => {
    const { svc } = services();
    const out = await createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: DOC_ID,
      format: "pptx",
    });
    expect(out).toMatchObject({ status: 422, error: "outline_needed" });
  });

  it("the edited title is the cover, every eyebrow and footer, and the file's name; the slides follow the kept rows", async () => {
    const files = new Map<string, Buffer>();
    const { svc, material } = services({
      putFile: async (path, bytes) => {
        files.set(path, bytes);
      },
    });
    const offer = fileOfferSchema.parse(
      await offerFor(
        svc,
        DOC_ID,
        { title: "Inference pricing" },
        { what: "Fix the 15-slide deck on inference pricing for the review" }
      )
    );
    // The analyst removes row 4 and retitles row 2 on the card.
    const job = fileJobSchema.parse(
      await startJob(svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: false,
        title: "Test Title 2027 – Inference",
        outline: [
          { id: "r1", title: "" },
          { id: "r2", title: "Private label is a fifth of the market" },
          { id: "r3", title: "" },
          { id: "r5", title: "" },
        ],
      })
    );
    const done = await settled(svc, job.id);
    expect(done.status).toBe("done");
    expect(done.fileName).toBe("Test Title 2027 – Inference.pptx");
    expect(material).toEqual([]);
    const pptx = [...files.entries()].find(([p]) => p.endsWith(".pptx"))![1];
    const file = planOf(pptx)!;
    expect(file.plan.title).toBe("Test Title 2027 – Inference");
    expect(file.facts.title).toBe("Test Title 2027 – Inference");
    // Moe's own writing only: answers (A…) and simpledoc parts (R…), never a page (S…) or an upload (F…).
    expect(file.facts.sources.map((s) => s.id).sort()).toEqual(["A1", "A2", "A3"]);
    // The outline the analyst kept is the storyline, in order, with the edited row.
    expect(file.facts.answer).toBe(
      [
        "1. The German pod market reached €1.9B in 2025",
        "2. Private label is a fifth of the market",
        "3. Discounters sell private-label pods far below the leading brand",
        "4. Launch with one discounter first",
      ].join("\n")
    );
    const pages = pagesOf(file.plan, readFacts(file.facts));
    expect(pages.length).toBe(5);
    const text = (p: (typeof pages)[number]) => JSON.stringify(p.layout);
    for (const p of pages) {
      expect(text(p)).toContain("Test Title 2027 – Inference");
      expect(text(p)).not.toMatch(/Fix the|15-slide|for the review/);
    }
  }, 60_000);

  it("makes the deck, charges what it cost, and the record's line says what was made", async () => {
    const { svc, calls, mem } = services();
    const offer = fileOfferSchema.parse(await offerFor(svc, DOC_ID));
    const job = fileJobSchema.parse(
      await startJob(svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: false,
      })
    );
    const done = await settled(svc, job.id);
    expect(done.status).toBe("done");
    expect(done.resultLine).toBe("6 slides made, as asked.");
    expect(calls.settle).toHaveLength(1);
    const row = mem.jobs.get(job.id)!;
    expect(calls.settle[0]!.billedUsd).toBeCloseTo(row.spentUsd, 9);
    expect(calls.settle[0]!.billedUsd).toBeLessThanOrEqual(1.5 * estimateSlidesUsd(6));
    // No "read sources" step: a deck reads no page again.
    expect(row.detail.trace.map((t) => t.step)).not.toContain("read sources");
  }, 60_000);

  it("a second click while it runs makes no second job", async () => {
    const { svc } = services();
    const offer = fileOfferSchema.parse(await offerFor(svc, DOC_ID));
    const req = { userId: USER, answers: {}, onlyPartsWithMaterial: false };
    const first = fileJobSchema.parse(await startJob(svc, offer.offerId, req));
    const again = await startJob(svc, offer.offerId, req);
    expect(again).toMatchObject({ status: 409 });
    await settled(svc, first.id);
  }, 60_000);

  it("removing every row is refused in plain words", async () => {
    const { svc } = services();
    const offer = fileOfferSchema.parse(await offerFor(svc, DOC_ID));
    expect(
      await startJob(svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: false,
        outline: [],
      })
    ).toMatchObject({ status: 422, error: "outline_empty" });
  });

  it("a deck offer from before the outline is closed: Moe offers again", async () => {
    const { svc } = services();
    await svc.store.insertOffer({
      id: "old-deck",
      kind: "offer",
      tier: "casual",
      workspaceId: WS,
      userId: USER,
      threadId: THREAD,
      documentId: null,
      format: "pptx",
      status: "open",
      estimateUsd: 0.1,
      quoteUsd: 0.12,
      detail: {
        documentTitle: "Slides from the chat",
        units: "45 slides",
        questions: [
          { id: "slides", label: "How many slides", options: ["9", "40", "45"], picked: "45" },
        ],
        partsWithMaterial: 0,
        partsTotal: 0,
        alternatives: [],
        blocked: null,
        balanceUsd: 4.1,
        jobId: null,
        fromChat: true,
      },
    });
    const { toFileOffer } = await import("../../lib/file-jobs.js");
    // The card offers no count to pick (never 45).
    expect(toFileOffer((await svc.store.getOffer("old-deck"))!).questions).toEqual([]);
    expect(
      await startJob(svc, "old-deck", {
        userId: USER,
        answers: { slides: "45" },
        onlyPartsWithMaterial: false,
      })
    ).toMatchObject({ status: 409, error: "offer_closed" });
  });
});

describe("the figure check's notes never reach a slide", () => {
  const NOTED = REPORT_MD.replace(
    "Discounters sell private-label pods at €2.49 for ten [1], against €4.20 for the leading brand [2].",
    // €2.49 cites the price check [2], the page that states it (Phase 1 S2: a part's figures pass the figure check).
    "Discounters sell private-label pods at €2.49 for ten [2]. The leading brand sells at €4.20 (no source)."
  );

  it("a deck of a simpledoc part with notes: no note on any slide, and the card's line never names them", async () => {
    const files = new Map<string, Buffer>();
    const { svc } = services({
      md: NOTED,
      putFile: async (path, bytes) => {
        files.set(path, bytes);
      },
    });
    const offer = fileOfferSchema.parse(
      await offerFor(svc, DOC_ID, {
        outline: [{ title: "Prices", from: { parts: ["Pricing"] } }],
      })
    );
    const job = fileJobSchema.parse(
      await startJob(svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: false,
      })
    );
    const done = await settled(svc, job.id);
    expect(done.status).toBe("done");
    const pptx = [...files.entries()].find(([p]) => p.endsWith(".pptx"))![1];
    const zip = unzipSync(new Uint8Array(pptx));
    const slideXml = Object.keys(zip)
      .filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
      .map((k) => strFromU8(zip[k]!))
      .join("\n");
    expect(slideXml).not.toMatch(/to check:|no source|€4\.20/);
    expect(done.resultLine ?? "").not.toMatch(/no source|traced|figure check/);
  }, 60_000);
});

describe("a change to a deck: the file named must be a deck here (C3)", () => {
  const DECK = "00000000-0000-4000-8000-0000000000d1";
  const DOCX = "00000000-0000-4000-8000-0000000000d2";
  const files: Record<string, { title: string; format: string }> = {
    [DECK]: { title: "Law firms.pptx", format: "pptx" },
    [DOCX]: { title: "Brief.docx", format: "docx" },
  };
  const editServices = () =>
    services({
      fileOf: async (_ws, id) => files[id] ?? null,
      decksOf: async () => [{ fileId: DECK, title: "Law firms", madeAt: "2026-11-03" }],
    });
  const editOffer = (svc: FileServices, edit: { fileId: string; changes: unknown[] }) =>
    createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: null,
      format: "pptx",
      hints: { edit: edit as never },
    });

  it("a DOCX's id makes no card, and Moe is given the chat's decks", async () => {
    const { svc, mem } = editServices();
    const out = await editOffer(svc, { fileId: DOCX, changes: [{ slide: 2, change: "x" }] });
    expect(out).toMatchObject({
      status: 404,
      error: "bad_file",
      fix: { of: "file", fileId: DOCX, decks: [{ fileId: DECK, title: "Law firms" }] },
    });
    expect(mem.offers.size).toBe(0);
  });

  it("an id that is no file id, or a read that fails, is no deck: Moe gets the list, the turn goes on", async () => {
    const asked: string[] = [];
    const { svc } = services({
      fileOf: async (_ws, id) => {
        asked.push(id);
        throw new Error("invalid input syntax for type uuid");
      },
      decksOf: async () => [{ fileId: DECK, title: "Law firms", madeAt: "2026-11-03" }],
    });
    for (const fileId of ["the slides file", DECK])
      expect(await editOffer(svc, { fileId, changes: [{ slide: 2, change: "x" }] })).toMatchObject({
        error: "bad_file",
        fix: { of: "file", fileId, decks: [{ fileId: DECK }] },
      });
    expect(asked).toEqual([DECK]);
  });

  it("the deck's document:// address finds the file", async () => {
    const { svc } = editServices();
    const offer = fileOfferSchema.parse(
      await editOffer(svc, { fileId: `document://${DECK}`, changes: [{ slide: 2, change: "x" }] })
    );
    expect(offer.edit!.fileId).toBe(DECK);
    expect(offer.documentTitle).toBe("Law firms");
    expect(offer).not.toHaveProperty("note");
  });

  it("more changes asked than one card holds: 40 on the card, and the card says so", async () => {
    const { svc } = editServices();
    const offer = fileOfferSchema.parse(
      await createOffer(svc, {
        threadId: THREAD,
        workspaceId: WS,
        userId: USER,
        documentId: null,
        format: "pptx",
        hints: {
          edit: {
            fileId: DECK,
            changes: Array.from({ length: 40 }, (_, i) => ({ slide: i + 2, change: "x" })),
          },
          changesAsked: 41,
        },
      })
    );
    expect(offer.edit!.changes).toHaveLength(40);
    expect(offer.note).toBe("Only the first 40 changes are on this card.");
  });
});

describe("write, then offer, in one turn: a row names the answer being written by its number-to-be", () => {
  /** The answer this turn writes, stored at its end under the card (or with no text: a turn that wrote none). */
  const answered = (offerId: string, text: string | null): ThreadMessage[] => [
    ...DECK_CHAT,
    {
      sequenceNum: 7,
      role: "user",
      segments: [{ type: "text", text: "Write the players, then the slides" }],
      toolCalls: [],
    },
    {
      sequenceNum: 8,
      role: "assistant",
      segments: [
        ...(text
          ? [
              { type: "text", text },
              { type: "cite", sourceIds: ["s1"] },
            ]
          : []),
        { type: "file_offer", offerId },
      ],
      toolCalls: [],
    },
  ];
  const PLAYERS = "## The players\n\nNespresso holds 38% of the German pod market";
  const ROWS: OutlineIn[] = [
    { title: "The German pod market reached €1.9B in 2025", from: { answers: [1] } },
    { title: "Nespresso leads with 38%", from: { answers: [4] } },
  ];
  /**
   * Services whose chat is `messages()` at each read (the turn stores its answer after the card), and whose run record
   * says the card's turn is still running while `running()`.
   */
  const turnServices = (messages: () => ThreadMessage[], running: () => boolean = () => true) =>
    services({
      deckSources: async () => ({
        messages: messages(),
        sessionSources: DECK_SOURCES,
        report: null,
        turnRunning: running(),
      }),
    });
  const offerWriting = (svc: FileServices, answerToCome: boolean) =>
    createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: null,
      format: "pptx",
      request: { what: "slides" },
      hints: { outline: ROWS },
      answerToCome,
    });

  it("mid-turn, answer 4 (the one being written) makes a card: the row is from this answer and waits on nothing", async () => {
    let chat: ThreadMessage[] = DECK_CHAT;
    const { svc, mem } = turnServices(() => chat);
    const offer = fileOfferSchema.parse(await offerWriting(svc, true));
    expect(offer.outline![1]).toMatchObject({
      from: { answers: [4] },
      fromLabel: "From: the answer this card is under",
    });
    expect(offer.outline!.every((r) => !r.flag)).toBe(true);
    expect(mem.offers.get(offer.offerId)!.detail.answerToCome).toBe(4);
    // The turn ends: its answer is stored under the card, so answer 4 is it, read like any other.
    chat = answered(offer.offerId, PLAYERS);
    const job = await startJob(svc, offer.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
    });
    expect(job).toMatchObject({ status: "running" });
    const done = await settled(svc, (job as FileJob).id);
    expect(done.status).toBe("done");
  }, 60_000);

  it("walk 5 Nov: a row naming a part of the answer being written is made from that part, through Start to the deck", async () => {
    let chat: ThreadMessage[] = DECK_CHAT;
    const { svc, mem } = turnServices(() => chat);
    const offer = fileOfferSchema.parse(
      await createOffer(svc, {
        threadId: THREAD,
        workspaceId: WS,
        userId: USER,
        documentId: null,
        format: "pptx",
        request: { what: "slides" },
        hints: {
          outline: [
            { title: "The German pod market reached €1.9B in 2025", from: { answers: [1] } },
            {
              title: "Nespresso leads with 38%",
              from: { answerParts: [{ answer: 4, part: "The players" }] },
            },
          ],
        },
        answerToCome: true,
      })
    );
    expect(offer.outline![1]).toMatchObject({
      from: { answerParts: [{ answer: 4, part: "The players" }] },
      fromLabel: "From: this answer’s “The players”",
    });
    expect(offer.outline![1]!.flag).toBeUndefined();
    chat = answered(offer.offerId, PLAYERS);
    const shown = await offerShown(svc, mem.offers.get(offer.offerId)!);
    expect(shown.outline![1]).toMatchObject({ fromLabel: "From: answer 4’s “The players”" });
    expect(shown.outline![1]!.flag).toBeUndefined();
    const job = await startJob(svc, offer.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
    });
    expect(job).toMatchObject({ status: "running" });
    const done = await settled(svc, (job as FileJob).id);
    expect(done.status).toBe("done");
  }, 60_000);

  it("the card read again once the answer has landed names it by its heading; before, it is the answer still to come", async () => {
    let chat: ThreadMessage[] = DECK_CHAT;
    const { svc, mem } = turnServices(() => chat);
    const offer = fileOfferSchema.parse(await offerWriting(svc, true));
    const stored = () => mem.offers.get(offer.offerId)!;
    const during = await offerShown(svc, stored());
    expect(during.outline![1]!.fromLabel).toBe("From: the answer this card is under");
    // Walk 5 Nov: read while its turn runs (the card is on no stored message yet), the row waits on the answer being
    // written; it is never flagged as if that answer had never come.
    expect(during.outline!.map((r) => r.flag)).toEqual([undefined, undefined]);
    // Start, though, never makes a slide from an answer that is not there yet.
    const early = await startJob(svc, offer.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
    });
    expect(early).toMatchObject({ status: 422, error: "outline_flagged" });
    chat = answered(offer.offerId, PLAYERS);
    const now = await offerShown(svc, stored());
    expect(now.outline![1]!.fromLabel).toBe("From: the answer “The players”");
    expect(now.outline![1]!.flag).toBeUndefined();
    // Nothing is stored: the card is read again each time it is shown.
    expect(stored().detail.outline![1]!.fromLabel).toBe("From: the answer this card is under");
  });

  it("a turn that ended without storing its card (crashed, timed out, stopped) leaves the row flagged, never waiting", async () => {
    let running = true;
    const { svc, mem } = turnServices(
      () => DECK_CHAT,
      () => running
    );
    const offer = fileOfferSchema.parse(await offerWriting(svc, true));
    const stored = () => mem.offers.get(offer.offerId)!;
    // While the turn runs, the row waits on the answer being written.
    expect((await offerShown(svc, stored())).outline![1]!.flag).toBeUndefined();
    // The turn ends with the card on no message: on every later read, a reload included, the row says so.
    running = false;
    const after = await offerShown(svc, stored());
    expect(after.outline![1]).toMatchObject({
      fromLabel: "From: the answer this card is under",
      flag: "Nothing to draw on yet for the answer this card is under: remove it, or ask Moe to write it.",
    });
    const refused = await startJob(svc, offer.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
    });
    expect(refused).toMatchObject({ status: 422, error: "outline_flagged" });
  });

  it("a turn that ended with no answer text leaves the row naming nothing: flagged at Start, never another answer", async () => {
    let chat: ThreadMessage[] = DECK_CHAT;
    const { svc, mem } = turnServices(() => chat);
    const offer = fileOfferSchema.parse(await offerWriting(svc, true));
    // The turn stored the card alone; a later turn's answer then took number 4.
    chat = [
      ...answered(offer.offerId, null),
      {
        sequenceNum: 9,
        role: "user",
        segments: [{ type: "text", text: "Something else" }],
        toolCalls: [],
      },
      {
        sequenceNum: 10,
        role: "assistant",
        segments: [{ type: "text", text: PLAYERS }],
        toolCalls: [],
      },
    ];
    // The card is stored, with no answer text: shown, the row is flagged (only a card on no message yet waits).
    const shown = await offerShown(svc, mem.offers.get(offer.offerId)!);
    expect(shown.outline![1]!.flag).toBe(
      "Nothing to draw on yet for the answer this card is under: remove it, or ask Moe to write it."
    );
    const refused = await startJob(svc, offer.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
    });
    expect(refused).toMatchObject({ status: 422, error: "outline_flagged" });
    expect((refused as { message: string }).message).toMatch(/^Slide 3 has nothing to draw on yet/);
  });

  it("d6: an empty chat, research then a 3-row outline all from answer 1 in the same turn: one card, no refusal", async () => {
    const ask: ThreadMessage = {
      sequenceNum: 1,
      role: "user",
      segments: [{ type: "text", text: "Make me a deck on Atlas Copco" }],
      toolCalls: [],
    };
    const { svc } = turnServices(() => [ask]);
    const rows = Array.from({ length: 3 }, (_, i) => ({
      title: `Point ${i + 1}`,
      from: { answers: [1] },
    }));
    const base = {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: null,
      format: "pptx" as const,
    };
    const offer = fileOfferSchema.parse(
      await createOffer(svc, { ...base, hints: { outline: rows }, answerToCome: true })
    );
    expect(offer.outline!.map((r) => r.flag ?? null)).toEqual([null, null, null]);
    // Naming a number past the one being written: the refusal says which number this answer is.
    const wrong = await createOffer(svc, {
      ...base,
      hints: { outline: [{ title: "x", from: { answers: [2] } }] },
      answerToCome: true,
    });
    const said = await makeFileTool({ offer: async () => wrong as never })({
      what: "slides",
      outline: [{ title: "x", from: { answers: [2] } }],
    });
    expect(said.text).toBe(
      "No card was made: slide 2 names answer 2. This chat has no answers yet. The answer you are writing now, in this turn, can be named as answer 1: a row that names it is made from it once it is written. This chat has no simpledoc. Call make_file again with these."
    );
  });

  it("outside a turn still writing (or a number past the next), answer 4 names nothing: no card, and the list", async () => {
    const { svc, mem } = turnServices(() => DECK_CHAT);
    expect(await offerWriting(svc, false)).toMatchObject({ status: 422, error: "bad_reference" });
    const past = await createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: null,
      format: "pptx",
      hints: { outline: [{ title: "x", from: { answers: [5] } }] },
      answerToCome: true,
    });
    expect(past).toMatchObject({ error: "bad_reference", fix: { toCome: 4, answerCount: 3 } });
    expect(mem.offers.size).toBe(0);
    const said = await makeFileTool({ offer: async () => past as never })({
      what: "slides",
      outline: [{ title: "x", from: { answers: [5] } }],
    });
    expect(said.text).toContain(
      'This chat has answers 1–3: 1 "The market", 2 "Prices", 3 "Who to launch with". The answer you are writing now, in this turn, can be named as answer 4: a row that names it is made from it once it is written.'
    );
  });
});
