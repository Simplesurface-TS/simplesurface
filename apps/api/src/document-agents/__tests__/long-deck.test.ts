/**
 * 3.5.16: a long deck from one question, on the HTML deck path (simpleslides), with fake models and the chat's own
 * answers as material: no database, no paid call. The outline in sections, from 20 slides, gets an opener before each
 * section and a summary at the end, in the room the rows leave under the 40 (never displacing a row asked for); the
 * card, its cap and the sign-off count them, from the deck's own estimate; the maker writes them as pages with their
 * Bench lines, an opener in words with no source foot; a shorter deck in sections is made as its rows (walk 5 Dec);
 * and a long deck's storyline is the analyst's to edit, a colleague's save refused.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fileJobSchema,
  fileOfferSchema,
  readSimpleDeck,
  type FileJob,
} from "@simplesurface/shared";
import {
  capShownFor,
  createOffer,
  readJob,
  saveCard,
  startJob,
  type FileServices,
} from "../../lib/file-jobs.js";
import { EMPTY_SNAPSHOT, setSnapshot, type Snapshot } from "../../moe-content/store.js";
import { estimateSimpleSlidesUsd } from "../../simpleslides/switch.js";
import { planSystem } from "../../simpleslides/plan.js";
import { longDeckLines } from "../../simpleslides/words.js";
import { withLongDeckPages } from "../../simpleslides/long-deck.js";
import type { CallResult } from "../../moe-next/llm.js";
import { openOffersBlock, type BriefingInput } from "../../moe-next/briefing.js";
import { openOfferLine } from "../../routes/moe/briefing.js";
import { cardText } from "../../routes/moe/artefact-read.js";
import { makeFileTool, offerLine } from "../make-file.js";
import type { FileHints } from "../types.js";
import type { OutlineIn } from "../deck-material.js";
import type { AgentResult } from "../types.js";
import { fakeServices, THREAD, USER, WS } from "./helpers.js";

/** The switch on, the editor off (these tests count the writer's calls). */
const switchOn = () => {
  const on: [string, unknown][] = [
    ["setting:slides.simpleslides", 1],
    ["setting:slides.edit.casual", 0],
    ["setting:slides.edit.serious", 0],
  ];
  const snap: Snapshot = {
    version: 99,
    values: new Map<string, unknown>(on),
    hashes: new Map(on.map(([k, v]) => [k, String(v)])),
  };
  setSnapshot(snap);
};

afterEach(() => setSnapshot(EMPTY_SNAPSHOT));

/** `n` rows in sections of `per` ("Section 1", …), each drawing on one of the chat's three answers. */
const sectioned = (n: number, per: number): OutlineIn[] =>
  Array.from({ length: n }, (_, i) => ({
    title: `Point ${i + 1} of the deck, as a sentence`,
    from: { answers: [(i % 3) + 1] },
    section: `Section ${Math.floor(i / per) + 1}`,
  }));

type Opts = { model: string; messages: { role: string; content: unknown }[] };

function callOf(data: unknown): CallResult {
  return {
    message: { role: "assistant", content: JSON.stringify(data) },
    finish: "stop",
    host: "openai",
    model: "gpt-6.1-sol",
    ms: 1,
    inTok: 1000,
    cachedTok: 0,
    outTok: 500,
    thinkTok: 0,
    usd: 0.01,
  } as CallResult;
}

const isPlan = (o: Opts) => o.messages[0]?.content === planSystem();

/** A plan that passes (one row per outline row) and a page that fills its box, for every call. */
function htmlModel() {
  const plans: string[] = [];
  const pages: string[] = [];
  const chatJSON = async (o: Opts) => {
    const user = String(o.messages.find((m) => m.role === "user")?.content ?? "");
    if (isPlan(o)) {
      plans.push(user);
      const n = Number(/THE OUTLINE \((\d+) rows/.exec(user)?.[1] ?? 0);
      const plan = {
        cover: "",
        rows: Array.from({ length: n }, (_, i) => ({
          row: i + 1,
          job: `Job ${i + 1}`,
          claim: `Claim ${i + 1}`,
          refs: [],
          example: i % 2 ? "example-bluf" : "example-kpi-band",
          exhibit: "A chart of the point",
        })),
      };
      return { data: plan, calls: [callOf(plan)] };
    }
    pages.push(user);
    const data = {
      label: "Market",
      title: "The market is growing",
      html: '<p>Private label leads the growth.</p><div style="height:340px"></div>',
      charts: [],
      facts: [],
    };
    return { data, calls: [callOf(data)] };
  };
  return { model: { chatJSON: chatJSON as never }, plans, pages };
}

function services(model: FileServices["model"]) {
  const made: AgentResult[] = [];
  const s = fakeServices({
    model,
    putFile: async () => undefined,
    addDocument: async (_job, m) => {
      made.push(m);
      return "00000000-0000-4000-8000-0000000000e1";
    },
  });
  return { ...s, made };
}

async function settled(svc: FileServices, jobId: string): Promise<FileJob> {
  await vi.waitFor(
    async () => expect((await svc.store.getJob(jobId))!.status).not.toBe("running"),
    { timeout: 60_000, interval: 10 }
  );
  return fileJobSchema.parse(await readJob(svc, jobId));
}

const offerOf = (svc: FileServices, outline: OutlineIn[], sectionsAsked = false) =>
  createOffer(svc, {
    threadId: THREAD,
    workspaceId: WS,
    userId: USER,
    documentId: null,
    format: "pptx",
    request: { what: "a long deck on the market" },
    hints: { outline, ...(sectionsAsked ? { sectionsAsked: true as const } : {}) },
  });

describe("3.5.16: the maker's own pages for a long deck", () => {
  it("an opener before each section, in words and from no source, and the summary last, drawing on every row", () => {
    const { rows, extras, split } = withLongDeckPages(sectioned(20, 10), 40);
    expect(split.total).toBe(24);
    expect(rows.map((r) => r.extra ?? r.title.slice(0, 8))).toEqual([
      "opener",
      ...Array.from({ length: 10 }, (_, i) => `Point ${i + 1}`.padEnd(8, " ")),
      "opener",
      ...Array.from({ length: 10 }, (_, i) => `Point ${i + 11}`.padEnd(8, " ")),
      "summary",
    ]);
    expect(rows[0]!.title).toBe("Section 1");
    // Walk 5 Dec: an opener names no source, so it has no figure and no source foot.
    expect(rows[0]!.from).toEqual({});
    expect(rows[11]!.from).toEqual({});
    expect(rows[22]!.title).toBe(longDeckLines().summary_title);
    expect(rows[22]!.from).toEqual({ answers: [1, 2, 3] });
    expect(extras[11]).toEqual({
      kind: "opener",
      section: "Section 2",
      count: 10,
      from: 14,
      to: 23,
    });
  });

  it("walk 5 Dec: a deck in sections under 20 slides is made as its rows: a 10-slide ask stays 10", () => {
    const outline = sectioned(9, 3);
    const { rows, extras, split } = withLongDeckPages(outline, 40);
    expect(split).toMatchObject({ total: 10, openers: 0, summary: false });
    expect(rows).toEqual(outline);
    expect(extras.every((x) => x === null)).toBe(true);
  });

  it("never in place of a row asked for: 39 rows in sections are made as they are", () => {
    const { rows, split } = withLongDeckPages(sectioned(39, 8), 40);
    expect(rows).toHaveLength(39);
    expect(rows.every((r) => !r.extra)).toBe(true);
    expect(split).toMatchObject({ total: 40, openers: 0, summary: false });
  });

  it("an outline with no sections is made as it was", () => {
    const plain = sectioned(15, 15).map(({ section: _s, ...r }) => r);
    expect(withLongDeckPages(plain, 40).rows).toEqual(plain);
  });
});

describe("3.5.16: a long deck from one question, end to end", () => {
  it("the offer: 33 rows in five sections are 40 slides; the cap is the deck's own estimate for 40, and the 40 needs its sign-off", async () => {
    switchOn();
    const { svc, mem } = services(htmlModel().model);
    const offer = fileOfferSchema.parse(await offerOf(svc, sectioned(33, 7)));
    expect(offer.units).toBe("40 slides");
    expect(offer.deckMax).toBe(40);
    expect(offer.outline!.map((r) => r.section)).toEqual(sectioned(33, 7).map((r) => r.section));
    // The estimate is the HTML deck's own for every page it writes (openers and summary included), with the margin.
    expect(mem.offers.get(offer.offerId)!.estimateUsd).toBeCloseTo(estimateSimpleSlidesUsd(40), 9);
    expect(offer.signOff).toEqual({ ...capShownFor(40, 1.2), required: true });
    expect(offer.signOff!.estimateUsd).toBeCloseTo(estimateSimpleSlidesUsd(40) * 1.2, 2);
    // Nothing starts without the analyst's OK on that cap.
    const refused = await startJob(svc, offer.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
    });
    expect(refused).toMatchObject({
      status: 422,
      error: "sign_off_required",
      extra: { signOff: offer.signOff },
    });
    expect(await svc.store.countRunning(USER)).toBe(0);
  });

  it("walk 5 Dec: a 10-slide deck in three sections: the card, its cost and the deck are 10, and nothing is added", async () => {
    switchOn();
    const writer = htmlModel();
    const { svc, mem, made } = services(writer.model);
    const offer = fileOfferSchema.parse(await offerOf(svc, sectioned(9, 3)));
    expect(offer.units).toBe("10 slides");
    expect(mem.offers.get(offer.offerId)!.estimateUsd).toBeCloseTo(estimateSimpleSlidesUsd(10), 9);
    const job = await startJob(svc, offer.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
    });
    const done = await settled(svc, (job as FileJob).id);
    expect(done.status).toBe("done");
    expect(writer.plans[0]).toContain("THE OUTLINE (9 rows");
    expect(writer.plans[0]).not.toContain("a section opener: it opens");
    expect(writer.plans[0]).not.toContain("its last page before the sources");
    expect(writer.pages).toHaveLength(9);
    const deck = readSimpleDeck(JSON.parse(made[0]!.bytes.toString("utf8")))!;
    expect(deck.slides.filter((s) => !s.end)).toHaveLength(10);
    expect(done.units).toMatch(/^10 slides \+ \d+ source pages?$/);
  }, 60_000);

  it("the deck: the plan and the writer read each opener's and the summary's line; the deck has every page, numbered", async () => {
    switchOn();
    const writer = htmlModel();
    const { svc, made } = services(writer.model);
    const offer = fileOfferSchema.parse(await offerOf(svc, sectioned(20, 10)));
    expect(offer.units).toBe("24 slides");
    expect(offer.signOff?.required).toBeUndefined();
    const job = await startJob(svc, offer.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
    });
    expect(job).toMatchObject({ status: "running" });
    // The section goes to the job with each row.
    const row = (await svc.store.getJob((job as FileJob).id))!;
    expect(JSON.parse(row.detail.answers.outline!)[0]).toMatchObject({ section: "Section 1" });
    const done = await settled(svc, (job as FileJob).id);
    expect(done.status).toBe("done");
    // One plan of 23 rows (two openers, 20 rows, the summary), with each own page's line.
    expect(writer.plans).toHaveLength(1);
    expect(writer.plans[0]).toContain("THE OUTLINE (23 rows");
    expect(writer.plans[0]).toContain(
      "a section opener: it opens the section Section 1 (10 slides, 3 to 12)"
    );
    expect(writer.plans[0]).toContain(
      "a section opener: it opens the section Section 2 (10 slides, 14 to 23)"
    );
    expect(writer.plans[0]).toContain("the deck's summary, its last page before the sources");
    // 23 pages written, the openers and the summary told what they are.
    expect(writer.pages).toHaveLength(23);
    expect(writer.pages.filter((p) => p.includes("THIS SLIDE OPENS A SECTION"))).toHaveLength(2);
    expect(writer.pages.filter((p) => p.includes("THIS SLIDE IS THE DECK'S SUMMARY"))).toHaveLength(
      1
    );
    const deck = readSimpleDeck(JSON.parse(made[0]!.bytes.toString("utf8")))!;
    // The cover, 23 pages and the Sources page code draws last.
    const pages = deck.slides.filter((s) => !s.end);
    expect(pages).toHaveLength(24);
    expect(done.units).toMatch(/^24 slides \+ \d+ source pages?$/);
    // Walk 5 Dec: the openers (pages 2 and 13) carry no source foot; the rows and the summary do.
    const foot = (n: number) =>
      /<div class="ss-source">([^<]*)<\/div>/.exec(pages[n - 1]!.html)?.[1];
    expect(foot(2)).toBe("");
    expect(foot(13)).toBe("");
    expect(foot(3)).toMatch(/\S/);
    expect(foot(24)).toMatch(/\S/);
  }, 60_000);

  it("a long deck's storyline is the analyst's to edit: a colleague's save is refused, theirs is kept; a short deck's card is as before", async () => {
    switchOn();
    const { svc } = services(htmlModel().model);
    const long = fileOfferSchema.parse(await offerOf(svc, sectioned(20, 5)));
    const keep = long.outline!.slice(1).map((r) => ({ id: r.id, title: r.title }));
    expect(
      await saveCard(svc, long.offerId, { cardVersion: 0, outline: keep }, "a-colleague")
    ).toMatchObject({
      status: 409,
      error: "storyline_theirs",
    });
    const saved = fileOfferSchema.parse(
      await saveCard(svc, long.offerId, { cardVersion: 0, outline: keep }, USER)
    );
    expect(saved.outline).toHaveLength(19);
    const short = fileOfferSchema.parse(await offerOf(svc, sectioned(5, 5)));
    const kept = short.outline!.slice(1).map((r) => ({ id: r.id, title: r.title }));
    expect(
      fileOfferSchema.parse(
        await saveCard(svc, short.offerId, { cardVersion: 0, outline: kept }, "a-colleague")
      ).outline
    ).toHaveLength(4);
  });
});

describe("walk 5 Dec: what Moe is told about a card counts the pages the maker adds", () => {
  it("the offer's line, the briefing and the card read: 24 with the cover, two openers and a summary, rows numbered as the deck", async () => {
    switchOn();
    const { svc, mem } = services(htmlModel().model);
    const offer = fileOfferSchema.parse(await offerOf(svc, sectioned(20, 10)));
    expect(offer.units).toBe("24 slides");
    // make_file's result: the count, what the maker adds and where, and each row by its page.
    const line = offerLine(offer);
    expect(line).toContain("24 slides with the cover.");
    expect(line).toContain(
      "The 24 include 2 section openers and a summary that the slide maker adds (slides 2, 13, 24)"
    );
    expect(line).toContain('\n3 "Point 1 of the deck, as a sentence"');
    expect(line).toContain('\n14 "Point 11 of the deck, as a sentence"');
    expect(line).not.toContain('\n2 "Point 1');
    // The briefing's open card and `read offer://…`, from the stored card.
    const rec = mem.offers.get(offer.offerId)!;
    const open = openOfferLine({ id: rec.id, format: "pptx", detail: rec.detail });
    const block = openOffersBlock({ openOffers: [open] } as BriefingInput)!;
    expect(block).toContain(
      "The slide maker adds 2 section openers and a summary (slides 2, 13, 24)"
    );
    expect(block).toContain("24 slides with the cover");
    expect(block).toContain('3 "Point 1 of the deck');
    const read = cardText({
      id: rec.id,
      kind: "offer",
      format: "pptx",
      status: "open",
      detail: rec.detail,
      offerId: null,
      resultDocumentId: null,
    });
    expect(read).toContain("On the card: 24 slides.");
    expect(read).toContain(
      "The card's 24 slides include 2 section openers and a summary that the slide maker adds (slides 2, 13, 24)"
    );
    expect(read).toContain('\n3 · "Point 1 of the deck, as a sentence"');
  });

  it("a deck the maker adds nothing to reads as before: rows plus the cover, slides 2 on", async () => {
    switchOn();
    const { svc, mem } = services(htmlModel().model);
    const offer = fileOfferSchema.parse(await offerOf(svc, sectioned(9, 3)));
    const line = offerLine(offer);
    expect(line).toContain("10 slides with the cover.");
    expect(line).not.toContain("slide maker adds");
    expect(line).toContain('\n2 "Point 1 of the deck, as a sentence"');
    const rec = mem.offers.get(offer.offerId)!;
    const block = openOffersBlock({
      openOffers: [openOfferLine({ id: rec.id, format: "pptx", detail: rec.detail })],
    } as BriefingInput)!;
    expect(block).not.toContain("slide maker adds");
    expect(block).toContain("10 slides with the cover");
  });
});

describe("CTO 5 Dec: the analyst asked for sections", () => {
  it("make_file's `sections` is kept on the HTML deck path only", async () => {
    const hintsOf = async () => {
      let got: FileHints | undefined;
      await makeFileTool({
        offer: async (_f, _r, hints) => {
          got = hints;
          return { message: "no" };
        },
      })({
        format: "pptx",
        what: "a deck",
        sections: true,
        outline: sectioned(9, 3),
      });
      return got;
    };
    expect((await hintsOf())?.sectionsAsked).toBeUndefined();
    switchOn();
    expect((await hintsOf())?.sectionsAsked).toBe(true);
  });

  it("a 9-row deck in three sections asked for: the card, its cost, Moe's line and the deck are 14, openers and summary included", async () => {
    switchOn();
    const writer = htmlModel();
    const { svc, mem, made } = services(writer.model);
    const offer = fileOfferSchema.parse(await offerOf(svc, sectioned(9, 3), true));
    expect(offer).toMatchObject({ units: "14 slides", deckMax: 40, sectionsAsked: true });
    expect(mem.offers.get(offer.offerId)!.estimateUsd).toBeCloseTo(estimateSimpleSlidesUsd(14), 9);
    expect(offerLine(offer)).toContain(
      "The 14 include 3 section openers and a summary that the slide maker adds (slides 2, 6, 10, 14)"
    );
    const job = await startJob(svc, offer.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
    });
    const done = await settled(svc, (job as FileJob).id);
    expect(done.status).toBe("done");
    expect(writer.plans[0]).toContain("THE OUTLINE (13 rows");
    expect(writer.pages.filter((p) => p.includes("THIS SLIDE OPENS A SECTION"))).toHaveLength(3);
    const deck = readSimpleDeck(JSON.parse(made[0]!.bytes.toString("utf8")))!;
    expect(deck.slides.filter((s) => !s.end)).toHaveLength(14);
    expect(done.units).toMatch(/^14 slides \+ \d+ source pages?$/);
  }, 60_000);
});
