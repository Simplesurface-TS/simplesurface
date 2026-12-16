/**
 * The fix round, slides side: the record's count line, "40 is the most in one set", a removal always said in the record
 * (even when the count is as asked), and a figure the report marks as having no source left out with its sentence.
 */
import { describe, expect, it } from "vitest";
import { fileOfferSchema } from "@simplesurface/shared";
import { createOffer, startJob } from "../../lib/file-jobs.js";
import { fakeModel, sampleFacts, makeDeck } from "../../slide-maker/__tests__/fake-model.js";
import { makeFileTool, offerLine } from "../make-file.js";
import { outcomeLine, slidesLimitNote } from "../pptx.js";
import { leaveOutUnsourced } from "../unsourced.js";
import { DOC_ID, fakeServices, outlineOfRows, THREAD, USER, WS } from "./helpers.js";

const DATE = "19 October 2026";
const abort = new AbortController().signal;

describe("the record's count line (the bench reads it; the card never shows it)", () => {
  it("says the count made against the count asked, and a removal even when the count is as asked", async () => {
    const r = await makeDeck(
      sampleFacts(),
      { pages: 8, date: DATE },
      { model: fakeModel().model, signal: abort }
    );
    const clean = { ...r.plan, untraced: [], countNote: null };
    expect(outcomeLine(clean, 0, "report")).toBe("8 slides made, as asked.");
    const noted = {
      ...clean,
      countNote: "One figure on slide 4 had no source, so I left it out.",
    };
    expect(outcomeLine(noted, 0, "report")).toContain("I left it out");
    const short = { ...clean, asked: 10 };
    expect(outcomeLine(short, 0, "report")).toBe("8 slides made of 10 asked.");
    expect(outcomeLine({ ...clean, unreviewed: true }, 0, "report")).toBe(
      "8 slides made, as asked. Not looked over for layout."
    );
  });

  it("an agreed outline is its count: the offer and the job carry its rows, and no storyline flag", async () => {
    const { svc, mem } = fakeServices({ model: fakeModel().model });
    const out = await createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: DOC_ID,
      format: "pptx",
      hints: { outline: outlineOfRows(7) },
    });
    const offer = fileOfferSchema.parse(out);
    expect(offer).not.toHaveProperty("storyline");
    expect(offer.units).toBe("8 slides");
    expect(offer.outline).toHaveLength(7);
    const job = await startJob(svc, offer.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: true,
    });
    expect(job).not.toMatchObject({ status: expect.any(Number) });
    const row = [...mem.jobs.values()][0]!;
    expect(JSON.parse(row.detail.answers.outline!)).toHaveLength(7);
    expect(row.detail.answers).not.toHaveProperty("slides");
    expect(row.detail.answers).not.toHaveProperty("storyline");
  });
});

describe("more than 40 slides asked", () => {
  it('the offer says "40 is the most in one set" and is for 40', async () => {
    const seen: unknown[] = [];
    const tool = makeFileTool({
      offer: async (_f, _r, hints) => {
        seen.push(hints);
        return { message: "No offer." };
      },
    });
    await tool({ what: "slides", format: "pptx", outline: outlineOfRows(40) });
    expect(seen[0]).toMatchObject({ slidesAsked: 41 });
    expect((seen[0] as { outline: unknown[] }).outline).toHaveLength(39);
    expect(slidesLimitNote({ slidesAsked: 41 })).toBe(
      "40 is the most in one set, so this offer is for 40."
    );
    expect(slidesLimitNote({})).toBeNull();
  });

  it("Moe is told to say it plainly", async () => {
    const { svc } = fakeServices({ model: fakeModel().model });
    const offer = fileOfferSchema.parse(
      await createOffer(svc, {
        threadId: THREAD,
        workspaceId: WS,
        userId: USER,
        documentId: DOC_ID,
        format: "pptx",
        hints: { outline: outlineOfRows(74), slidesAsked: 75 },
      })
    );
    expect(offer.limit?.text).toContain("40 is the most in one set");
    expect(offerLine(offer)).toContain("Say this plainly");
  });
});

describe("a figure the report marks as having no source is left out with its smallest unit", () => {
  it("takes the sentence, not the paragraph, and counts the figure", () => {
    const r = leaveOutUnsourced(
      "Sales rose 8% in 2025 [1]. Private label holds 21% of sales (to check: the source says 19%). Prices are steady."
    );
    expect(r.markdown).toBe("Sales rose 8% in 2025 [1]. Prices are steady.");
    expect(r.left).toBe(1);
  });

  it("takes a table row whole", () => {
    const r = leaveOutUnsourced(
      "| Brand | Price |\n| --- | --- |\n| A | 4.20 (no source) |\n| B | 3.90 [2] |"
    );
    expect(r.markdown).toBe("| Brand | Price |\n| --- | --- |\n| B | 3.90 [2] |");
    expect(r.left).toBe(1);
  });

  it('leaves an estimate and a "search result" mark alone (they are not "no source")', () => {
    const text = "Sales may reach $5m (estimate). Share is 12% (source not read).";
    expect(leaveOutUnsourced(text)).toEqual({ markdown: text, left: 0 });
  });
});
