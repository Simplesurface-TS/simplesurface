/**
 * Phase 1 S6, the outline card: what stands behind each row (row-material.ts), the quiet note, a first outline awaiting
 * sign-off, the order the card keeps, and the deck's one sentence on the cover. No database, no paid call.
 */
import { describe, expect, it, vi } from "vitest";
import { fileJobSchema, fileOfferSchema, type DeckOutlineRow } from "@simplesurface/shared";
import {
  cardRowsNow,
  createOffer,
  keepTurnCardFlags,
  keptOutline,
  offerShown,
  startJob,
  type FileServices,
} from "../../lib/file-jobs.js";
import { makeFileTool, offerLine } from "../make-file.js";
import { planOf } from "../../slide-maker/plan-file.js";
import { pagesOf } from "../../slide-maker/make.js";
import { readFacts, type FactsInput } from "../../slide-maker/facts.js";
import { fakeModel } from "../../slide-maker/__tests__/fake-model.js";
import { figuresInReach, rowMaterial, rowNote, rowsMaterial } from "../row-material.js";
import type { OutlineIn } from "../deck-material.js";
import type { ThreadMessage } from "../../moe-next/update/material.js";
import { DECK_CHAT, DECK_SOURCES, DOC_ID, fakeServices, THREAD, USER, WS } from "./helpers.js";
import { briefingAtLevels, type BriefingInput } from "../../moe-next/briefing.js";
import { openOfferLine } from "../../routes/moe/briefing.js";
import { cardText } from "../../routes/moe/artefact-read.js";

const OUTLINE: OutlineIn[] = [
  { title: "The German pod market reached €1.9B in 2025", from: { answers: [1] } },
  { title: "Private label is gaining on the brands", from: { answers: [1] }, message: "change" },
  { title: "Launch with one discounter first", from: { answers: [3] } },
];

function services(over: Partial<FileServices> = {}) {
  const fake = fakeModel();
  return fakeServices({
    model: fake.model,
    material: async () => {
      throw new Error("a deck never reads the chat file material");
    },
    ...over,
  }).svc;
}

const offerFor = (
  svc: FileServices,
  hints: { outline?: OutlineIn[]; thesis?: string; firstOutline?: true; title?: string } = {}
) =>
  createOffer(svc, {
    threadId: THREAD,
    workspaceId: WS,
    userId: USER,
    documentId: DOC_ID,
    format: "pptx",
    request: { what: "slides of the market answers" },
    hints: { outline: OUTLINE, ...hints },
  });

/** The made deck's plan, once the job has ended. */
async function madePlan(svc: FileServices, files: Map<string, Buffer>, jobId: string) {
  await vi.waitFor(
    async () => expect((await svc.store.getJob(jobId))!.status).not.toBe("running"),
    { timeout: 30_000, interval: 10 }
  );
  expect((await svc.store.getJob(jobId))!.status).toBe("done");
  const pptx = [...files.entries()].find(([p]) => p.endsWith(".pptx"))![1];
  return planOf(pptx)!;
}

describe("what stands behind a row (row-material.ts)", () => {
  it("a researched row carries its figures and the kind of point it makes; a title naming none gets the quiet note", async () => {
    const svc = services();
    const offer = fileOfferSchema.parse(await offerFor(svc));
    const [r1, r2, r3] = offer.outline!;
    // Answer 1 cites €1.9B and 21%: two figures in reach. Its first title names one, so no note.
    // €1.9B and 21%: one figure per measure, so the first stated is the key; as the source wrote it, with its year.
    expect(r1!.material).toMatchObject({ figures: 2, tables: 0, series: 0 });
    expect(r1!.material!.key).toMatchObject({ unit: "€" });
    expect(r1!.material!.key!.written).toContain("1.9");
    expect(r1!.note).toBeUndefined();
    // The same material under a title that names no figure: a note, never a flag.
    expect(r2!.material).toMatchObject({ figures: 2, tables: 0, series: 0 });
    expect(r2!.message).toBe("change");
    expect(r2!.note).toBe("Its title states none of the figures its sources give.");
    expect(r2!.flag).toBeUndefined();
    // The recommendation has words only.
    expect(r3!.material).toEqual({ figures: 0, tables: 0, series: 0 });
    expect(r3!.note).toBeUndefined();
  });

  it("years are words: a title that says 2025 and no figure still gets the note", () => {
    const m = { figures: 3, tables: 0, series: 0 };
    expect(rowNote("Storage grew fastest in 2025", m)).toBe(
      "Its title states none of the figures its sources give."
    );
    expect(rowNote("Storage reached €4.2B in 2025", m)).toBeNull();
    expect(rowNote("Storage grew 14% a year", m)).toBeNull();
    // Fewer than two figures behind it: nothing to say.
    expect(rowNote("Storage grew fastest in 2025", { ...m, figures: 1 })).toBeNull();
  });

  it("a cited table of one measure is a series code can chart; the count is the deck measures' own", () => {
    const input: FactsInput = {
      title: "t",
      sources: [
        {
          id: "A1",
          title: "Growth",
          publisher: "",
          text: [
            "## Growth",
            "",
            "| Year | Chargers |",
            "| --- | --- |",
            "| 2022 | 1,800 [1] |",
            "| 2023 | 9,000 [1] |",
            "| 2025 | 25,000 [1] |",
          ].join("\n"),
        },
        { id: "A2", title: "Words", publisher: "", text: "Highways stay thin [1]." },
      ],
      citations: [{ n: 1, title: "Ministry of Power" }],
    };
    const facts = readFacts(input);
    const m = rowMaterial(facts, ["A1"]);
    expect(m.tables).toBe(1);
    expect(m.series).toBe(1);
    expect(m.figures).toBe(3);
    // The key figure: of the one measure, the latest year, not the first stated.
    // Pass 2 (item 7): a plain count in a table says what it counts by its column.
    expect(m.key).toEqual({ written: "25,000 chargers", unit: null, period: "2025" });
    // One function counts figures in reach, for the card and for slide-maker/measures.ts.
    const items = new Set(facts.items.filter((i) => i.sourceId === "A1").map((i) => i.id));
    expect(figuresInReach(facts, items)).toBe(3);
    expect(rowMaterial(facts, ["A2"])).toEqual({ figures: 0, tables: 0, series: 0 });
  });

  it("rows with nothing to draw on read nothing and carry nothing", () => {
    const input: FactsInput = { title: "t", sources: [] };
    expect(rowsMaterial(input, [{ title: "a", sources: [] }])).toEqual([{}]);
  });
});

describe("a first outline awaiting sign-off (CEO 6 Nov)", () => {
  const EMPTY: OutlineIn[] = [
    { title: "Public chargers have multiplied since 2022", from: {} },
    { title: "Five states hold most of the network", from: {} },
  ];

  it("make_file reads firstOutline only on a new deck's outline", async () => {
    const got: unknown[] = [];
    const tool = makeFileTool({
      offer: async (_format, _request, hints) => {
        got.push(hints?.firstOutline);
        return { status: 422, error: "x", message: "x" } as never;
      },
    });
    await tool({ what: "slides", format: "pptx", firstOutline: true, outline: EMPTY });
    await tool({ what: "slides", format: "pptx", firstOutline: "yes", outline: EMPTY });
    // Without an outline there is no card to sign off: the call never reaches an offer with the field.
    await tool({ what: "slides", format: "pptx", firstOutline: true });
    expect(got.slice(0, 2)).toEqual([true, undefined]);
    expect(got.slice(2).every((x) => x === undefined)).toBe(true);
  });

  it("its empty rows carry no flag and Moe hears the sign-off, not a flag; Start still refuses an empty row", async () => {
    const svc = services();
    const offer = fileOfferSchema.parse(
      await offerFor(svc, {
        firstOutline: true,
        outline: [...EMPTY, { title: "Suppliers", from: { parts: ["2 · Suppliers"] } }],
      })
    );
    expect(offer.firstOutline).toBe(true);
    expect(offer.outline![0]!.flag).toBeUndefined();
    expect(offer.outline![1]!.flag).toBeUndefined();
    // A row that names something missing is still marked: only an empty row is correct before research.
    expect(offer.outline![2]!.flag).toMatch(/^Nothing to draw on yet for simpledoc part/);
    const line = offerLine(offer);
    expect(line).toContain("This is the first outline, before any research");
    expect(line).toContain("“Looks right, research it”");
    expect(line).not.toContain("The analyst starts it with");
    const refused = await startJob(svc, offer.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
    });
    expect(refused).toMatchObject({ status: 422, error: "outline_flagged" });
  });

  /** The open card as Moe sees it: the briefing's block at level 1, and `read offer://`. */
  const moeSees = async (svc: FileServices, offerId: string) => {
    const row = (await svc.store.getOffer(offerId))!;
    const input: BriefingInput = {
      files: [],
      report: null,
      lastAddedTo: null,
      lastFiledAt: null,
      attention: null,
      canvas: { open: false, blockCount: 0, titles: [] },
      thread: { exploring: false, answers: 2, nudges: [], questionPending: null },
      openOffers: [openOfferLine({ id: row.id, format: row.format, detail: row.detail })],
    };
    const block = briefingAtLevels(input)[0]!
      .split("OPEN FILE OFFER\n")[1]!
      .split("\nA file starts")[0]!;
    const read = cardText({
      id: row.id,
      kind: "offer",
      format: row.format,
      status: row.status,
      detail: row.detail,
      offerId: null,
      resultDocumentId: null,
    });
    return { row, block, read };
  };

  it("Moe's own view says each empty row has nothing to draw on, as Start reads it; the card still shows no flag", async () => {
    const svc = services();
    const offer = fileOfferSchema.parse(
      await offerFor(svc, { firstOutline: true, outline: EMPTY })
    );
    // The analyst's card: no flag before sign-off (CEO 6 Nov), unchanged.
    expect(offer.outline!.map((r) => r.flag)).toEqual([undefined, undefined]);
    const { row, block, read } = await moeSees(svc, offer.offerId);
    // The briefing (8 Nov, W1 D2: it said "none waiting" with every row ✓ while the grader and Start flagged 5 of 5).
    expect(block).toContain("3 slides with the cover, 2 waiting:");
    expect(block).toContain(
      '2 "Public chargers have multiplied since 2022" ✗ Nothing to draw on yet'
    );
    expect(block).toContain('3 "Five states hold most of the network" ✗ Nothing to draw on yet');
    expect(block).not.toContain("✓");
    // read offer:// agrees, and Start refuses the unresearched rows (a first outline's empty row is research to do;
    // on a researched card the same row would be a slide in words).
    const flag = "Nothing to draw on yet: remove it, or ask Moe to write it.";
    expect(read).toContain(
      `2 · "Public chargers have multiplied since 2022" · Nothing named yet · waiting: ${flag}`
    );
    expect(read).toContain(
      `3 · "Five states hold most of the network" · Nothing named yet · waiting: ${flag}`
    );
    expect(row.detail.outline!.every((r) => !r.flag)).toBe(true);
    expect(
      await startJob(svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: false,
      })
    ).toMatchObject({ status: 422, error: "outline_flagged" });
  });

  it("once the parts are written and the card offered again, each row pointing at its part, Moe's view marks them ✓", async () => {
    const svc = services();
    const again = fileOfferSchema.parse(
      await offerFor(svc, {
        outline: [
          {
            title: "The German pod market reached €1.9B in 2025",
            from: { parts: ["1 · Market size"] },
          },
          { title: "Discounters sell at half the brand's price", from: { parts: ["3 · Pricing"] } },
        ],
      })
    );
    expect(again.outline!.map((r) => r.flag)).toEqual([undefined, undefined]);
    const { row, block, read } = await moeSees(svc, again.offerId);
    expect(block).toContain(
      `3 slides with the cover, none waiting: 2 "The German pod market reached €1.9B in 2025" ✓ · 3 "Discounters sell at half the brand's price" ✓`
    );
    expect(read).not.toContain("waiting:");
    // Start reads them the same way: nothing flagged.
    expect(
      (await cardRowsNow(svc, row, row.detail.outline!)).rows.map((r) => r.flag ?? null)
    ).toEqual([null, null]);
  });

  it("a card that differs only in its one sentence or its sign-off is a new card, not the same one", async () => {
    const svc = services();
    const a = await offerFor(svc, { thesis: "Pods pass €2B by 2027" });
    const same = await offerFor(svc, { thesis: "Pods pass €2B by 2027" });
    const other = await offerFor(svc, { thesis: "Private label wins" });
    expect(same).toMatchObject({ same: true });
    expect(other).not.toHaveProperty("same");
    expect((other as { offerId: string }).offerId).not.toBe((a as { offerId: string }).offerId);
  });
});

describe("the card's order and the deck's one sentence", () => {
  it("keptOutline honours the order the card sent (drag)", () => {
    const stored: DeckOutlineRow[] = ["a", "b", "c"].map((t, i) => ({
      id: `r${i + 1}`,
      title: t,
      from: { answers: [1] },
      fromLabel: "From: answer 1",
    }));
    const kept = keptOutline(stored, [
      { id: "r3", title: "" },
      { id: "r1", title: "A, retitled" },
      { id: "r2", title: "" },
    ]);
    expect(kept.map((r) => [r.id, r.title])).toEqual([
      ["r3", "c"],
      ["r1", "A, retitled"],
      ["r2", "b"],
    ]);
  });

  it("the one sentence, as the card left it, is the cover's subtitle", async () => {
    const files = new Map<string, Buffer>();
    const svc = services({
      putFile: async (path, bytes) => {
        files.set(path, bytes);
      },
    });
    const offer = fileOfferSchema.parse(await offerFor(svc, { thesis: "Moe's one sentence" }));
    expect(offer.thesis).toBe("Moe's one sentence");
    const job = fileJobSchema.parse(
      await startJob(svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: false,
        thesis: "  Private label   is where the growth is ",
      })
    );
    const file = await madePlan(svc, files, job.id);
    expect(file.plan.thesis).toBe("Private label is where the growth is");
    const cover = pagesOf(file.plan, readFacts(file.facts))[0]!;
    expect(JSON.stringify(cover.layout)).toContain("Private label is where the growth is");
  }, 60_000);

  it("with no one sentence the plan carries none and the cover is as before", async () => {
    const files = new Map<string, Buffer>();
    const svc = services({
      putFile: async (path, bytes) => {
        files.set(path, bytes);
      },
    });
    const offer = fileOfferSchema.parse(await offerFor(svc));
    expect(offer).not.toHaveProperty("thesis");
    const job = fileJobSchema.parse(
      await startJob(svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: false,
      })
    );
    const file = await madePlan(svc, files, job.id);
    expect(file.plan).not.toHaveProperty("thesis");
    // The subtitle is the question, as before; a one sentence would change it.
    const facts = readFacts(file.facts);
    const cover = JSON.stringify(pagesOf(file.plan, facts)[0]!.layout);
    if (file.plan.question) expect(cover).toContain(file.plan.question);
    expect(
      JSON.stringify(pagesOf({ ...file.plan, thesis: "A one sentence" }, facts)[0]!.layout)
    ).not.toBe(cover);
  }, 60_000);
});

describe("a first outline read again (S6): its empty rows stay unflagged", () => {
  const ROWS: OutlineIn[] = [
    { title: "Nespresso leads the market", from: { answers: [4] } },
    { title: "Private label is gaining", from: {} },
  ];
  /** The turn ended with no answer text: answer 4 names nothing, so its row is flagged; the empty row is not. */
  const ended = (offerId: string): ThreadMessage[] => [
    ...DECK_CHAT,
    {
      sequenceNum: 7,
      role: "user",
      segments: [{ type: "text", text: "Slides on the players" }],
      toolCalls: [],
    },
    {
      sequenceNum: 8,
      role: "assistant",
      segments: [{ type: "file_offer", offerId }],
      toolCalls: [],
    },
  ];

  it("on the card read again and when the turn ends, only the row that named something is flagged", async () => {
    let chat: ThreadMessage[] = DECK_CHAT;
    let running = true;
    const svc = services({
      deckSources: async () => ({
        messages: chat,
        sessionSources: DECK_SOURCES,
        report: null,
        turnRunning: running,
      }),
    });
    const offer = fileOfferSchema.parse(
      await createOffer(svc, {
        threadId: THREAD,
        workspaceId: WS,
        userId: USER,
        documentId: null,
        format: "pptx",
        request: { what: "slides" },
        hints: { outline: ROWS, firstOutline: true },
        answerToCome: true,
      })
    );
    expect(offer.outline!.map((r) => r.flag ?? null)).toEqual([null, null]);
    chat = ended(offer.offerId);
    running = false;
    const shown = await offerShown(svc, (await svc.store.getOffer(offer.offerId))!);
    expect(shown.outline![0]!.flag).toMatch(/^Nothing to draw on yet/);
    expect(shown.outline![1]!.flag).toBeUndefined();
    await keepTurnCardFlags(svc, [offer.offerId]);
    const stored = (await svc.store.getOffer(offer.offerId))!.detail.outline!;
    expect(stored[0]!.flag).toMatch(/^Nothing to draw on yet/);
    expect(stored[1]!.flag).toBeUndefined();
  });

  it("a researched first outline row keeps its kind of point through Start, for Try again", async () => {
    const svc = services();
    const offer = fileOfferSchema.parse(await offerFor(svc));
    const job = await startJob(svc, offer.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
    });
    const stored = (await svc.store.getJob((job as { id: string }).id))!;
    const rows = JSON.parse(stored.detail.answers.outline!) as OutlineIn[];
    expect(rows[1]!.message).toBe("change");
    expect(rows[0]).not.toHaveProperty("message");
  });
});

describe("the key figure (keyFigure): one literal rule, no model", () => {
  const factsOf = (text: string) =>
    readFacts({
      title: "t",
      sources: [{ id: "A1", title: "x", publisher: "", text }],
      citations: [{ n: 1, title: "Src" }],
    });
  const keyOf = (text: string) => {
    const facts = factsOf(text);
    return rowMaterial(facts, ["A1"]).key;
  };

  it("takes the measure most figures share, then its latest year", () => {
    const key = keyOf(
      "Sales were €2.1B in 2022 [1]. Sales reached €2.9B in 2024 [1]. Margins held at 14% [1]."
    );
    expect(key?.written).toContain("2.9");
    expect(key?.unit).toBe("€");
  });

  it("with no year among them, the first stated", () => {
    const key = keyOf(
      "A reefer truck costs USD 9,000 a year to run [1], against more than USD 60,000 to buy [1]."
    );
    expect(key?.written).toBe("USD 9,000");
    expect(key?.period).toBeNull();
  });

  it("a plain count in words is no key (pass 2: '4,000' alone told the analyst nothing)", () => {
    expect(
      keyOf("About 9,000 reefer trucks run [1], against more than 600,000 needed [1].")
    ).toBeUndefined();
  });

  it("no figure, no key", () => {
    expect(keyOf("Highways stay thin [1].")).toBeUndefined();
  });
});
