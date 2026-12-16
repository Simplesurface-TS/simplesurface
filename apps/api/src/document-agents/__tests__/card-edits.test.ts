/**
 * S6 card edits are saved as they are made (lib/file-jobs.ts saveCard, lib/card-kept.ts). A card edit used to live only
 * on the analyst's screen, reaching Moe only through the sign-off link's message: a typed "go" lost it. Now the saved
 * card is what every later path reads: the card on any screen, Start (Make), the briefing's open-card block and
 * `read offer://`. Two saves on one version never overwrite each other unseen, and Moe's own calls never undo an edit.
 * No database (file-jobs-db.test.ts runs the save on Postgres under RLS), no paid call.
 */
import { describe, expect, it } from "vitest";
import { fileOfferSchema, type FileOffer } from "@simplesurface/shared";
import {
  createOffer,
  keepTurnCardFlags,
  saveCard,
  startJob,
  toFileOffer,
  type FileServices,
} from "../../lib/file-jobs.js";
import { cardEdited } from "../../lib/card-kept.js";
import { makeFileTool } from "../make-file.js";
import { openOfferLine } from "../../routes/moe/briefing.js";
import { cardText, type ArtefactRow } from "../../routes/moe/artefact-read.js";
import { openOffersBlock } from "../../moe-next/briefing.js";
import type { OutlineIn } from "../deck-material.js";
import type { ThreadMessage } from "../../moe-next/update/material.js";
import { fakeModel } from "../../slide-maker/__tests__/fake-model.js";
import { DECK_CHAT, DECK_SOURCES, DOC_ID, fakeServices, THREAD, USER, WS } from "./helpers.js";

const OUTLINE: OutlineIn[] = [
  { title: "The German pod market reached €1.9B in 2025", from: { answers: [1] } },
  { title: "Private label is gaining on the brands", from: { answers: [1] } },
  { title: "Launch with one discounter first", from: { answers: [1] } },
];

function services(over: Partial<FileServices> = {}) {
  return fakeServices({
    model: fakeModel().model,
    material: async () => {
      throw new Error("a deck never reads the chat file material");
    },
    ...over,
  }).svc;
}

const offerFor = async (
  svc: FileServices,
  hints: { outline?: OutlineIn[]; thesis?: string; title?: string } = {}
) =>
  (await createOffer(svc, {
    threadId: THREAD,
    workspaceId: WS,
    userId: USER,
    documentId: DOC_ID,
    format: "pptx",
    request: { what: "slides of the market answers" },
    hints: { outline: OUTLINE, thesis: "Moe's one sentence", ...hints },
  })) as FileOffer & { replacesEdited?: string; same?: true };

/** The analyst's card: row 2 removed, row 3 moved to the top, row 1 retitled, a new title and one sentence. */
const EDITED = {
  outline: [
    { id: "r3", title: "Launch with one discounter first" },
    { id: "r1", title: "  Pods reached   €1.9B " },
  ],
  title: "Pods, Germany",
  thesis: "Private label is where the growth is",
};

const rowOf = async (svc: FileServices, id: string): Promise<ArtefactRow> => {
  const o = (await svc.store.getOffer(id))!;
  return {
    id: o.id,
    kind: o.kind,
    format: o.format,
    status: o.status,
    detail: o.detail,
    offerId: null,
    resultDocumentId: null,
  };
};

describe("a card edit is saved when it is made, and every later path reads it", () => {
  it("the saved card is the card: on any screen, after a reload, on another device", async () => {
    const svc = services();
    const offer = fileOfferSchema.parse(await offerFor(svc));
    expect(offer.cardVersion).toBe(0);
    const saved = fileOfferSchema.parse(
      await saveCard(svc, offer.offerId, { cardVersion: 0, ...EDITED })
    );
    expect(saved.cardVersion).toBe(1);
    expect(saved.outline!.map((r) => [r.id, r.title])).toEqual([
      ["r3", "Launch with one discounter first"],
      ["r1", "Pods reached €1.9B"],
    ]);
    expect(saved.title).toBe("Pods, Germany");
    expect(saved.thesis).toBe("Private label is where the growth is");
    // Read again from the store (a reload, another device, a collaborator): the same card.
    const again = toFileOffer((await svc.store.getOffer(offer.offerId))!);
    expect(again.outline!.map((r) => r.id)).toEqual(["r3", "r1"]);
    expect(again.cardVersion).toBe(1);
    // Moe's own rows are untouched: the edits sit beside them.
    expect((await svc.store.getOffer(offer.offerId))!.detail.outline!.map((r) => r.id)).toEqual([
      "r1",
      "r2",
      "r3",
    ]);
  });

  it("Moe's view shows the edited rows: the briefing's open-card block and read offer://", async () => {
    const svc = services();
    const offer = fileOfferSchema.parse(await offerFor(svc));
    await saveCard(svc, offer.offerId, { cardVersion: 0, ...EDITED });
    const row = await rowOf(svc, offer.offerId);
    const line = openOfferLine(row);
    expect(line.card?.edited).toBe(true);
    expect(line.card?.rows?.map((r) => r.title)).toEqual([
      "Launch with one discounter first",
      "Pods reached €1.9B",
    ]);
    const block = openOffersBlock({ openOffers: [line] } as never)!;
    expect(block).toContain("The analyst changed this card");
    expect(block).toContain("3 slides with the cover");
    expect(block).toContain('2 "Launch with one discounter first" ✓');
    expect(block).toContain('3 "Pods reached €1.9B" ✓');
    expect(block).not.toContain("Private label is gaining");
    const read = cardText(row);
    expect(read).toContain('2 · "Launch with one discounter first"');
    expect(read).toContain('3 · "Pods reached €1.9B"');
    expect(read).not.toContain("Private label is gaining");
    expect(read).toContain("The analyst changed this card");
    expect(read).toContain('Their title for the deck: "Pods, Germany".');
    expect(read).toContain('Their one sentence: "Private label is where the growth is".');
  });

  it("an unedited card reads as before: no edited line, Moe's rows", async () => {
    const svc = services();
    const offer = fileOfferSchema.parse(await offerFor(svc));
    const row = await rowOf(svc, offer.offerId);
    expect(openOfferLine(row).card?.edited).toBeUndefined();
    expect(cardText(row)).not.toContain("The analyst changed");
    // A save that puts everything back is no edit.
    await saveCard(svc, offer.offerId, {
      cardVersion: 0,
      outline: offer.outline!.map((r) => ({ id: r.id, title: r.title })),
      title: offer.title!,
      thesis: offer.thesis!,
    });
    expect(openOfferLine(await rowOf(svc, offer.offerId)).card?.edited).toBeUndefined();
  });

  it("Make (or a typed go that leads to it) starts from the saved card, with nothing sent but the version", async () => {
    const svc = services();
    const offer = fileOfferSchema.parse(await offerFor(svc));
    await saveCard(svc, offer.offerId, { cardVersion: 0, ...EDITED });
    const job = await startJob(svc, offer.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
      cardVersion: 1,
    });
    expect(job).toHaveProperty("id");
    const stored = (await svc.store.getJob((job as { id: string }).id))!;
    const rows = JSON.parse(stored.detail.answers.outline!) as OutlineIn[];
    expect(rows.map((r) => r.title)).toEqual([
      "Launch with one discounter first",
      "Pods reached €1.9B",
    ]);
    expect(stored.detail.answers.title).toBe("Pods, Germany");
    expect(stored.detail.answers.thesis).toBe("Private label is where the growth is");
  });

  it("a Start with no version (the bench, a screen from before) starts from the saved card too", async () => {
    const svc = services();
    const offer = fileOfferSchema.parse(await offerFor(svc));
    await saveCard(svc, offer.offerId, { cardVersion: 0, ...EDITED });
    const job = await startJob(svc, offer.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
    });
    const stored = (await svc.store.getJob((job as { id: string }).id))!;
    expect((JSON.parse(stored.detail.answers.outline!) as OutlineIn[]).length).toBe(2);
  });
});

describe("two saves on one version never overwrite each other unseen", () => {
  it("a save on an older version is refused card_changed and changes nothing; the next on the new version lands", async () => {
    const svc = services();
    const offer = fileOfferSchema.parse(await offerFor(svc));
    await saveCard(svc, offer.offerId, { cardVersion: 0, ...EDITED });
    // A second tab, or a collaborator, still on version 0: it removes row 3.
    const late = await saveCard(svc, offer.offerId, {
      cardVersion: 0,
      outline: [
        { id: "r1", title: "" },
        { id: "r2", title: "" },
      ],
    });
    expect(late).toMatchObject({ status: 409, error: "card_changed" });
    expect((late as { message: string }).message).toMatch(/changed somewhere else/);
    expect(
      toFileOffer((await svc.store.getOffer(offer.offerId))!).outline!.map((r) => r.id)
    ).toEqual(["r3", "r1"]);
    // Read again, it saves on version 1.
    const next = fileOfferSchema.parse(
      await saveCard(svc, offer.offerId, { cardVersion: 1, outline: [{ id: "r1", title: "" }] })
    );
    expect(next.cardVersion).toBe(2);
    expect(next.outline!.map((r) => r.id)).toEqual(["r1"]);
  });

  it("Start from a screen that saw an older version is refused card_changed and starts nothing", async () => {
    const svc = services();
    const offer = fileOfferSchema.parse(await offerFor(svc));
    await saveCard(svc, offer.offerId, { cardVersion: 0, ...EDITED });
    const refused = await startJob(svc, offer.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
      cardVersion: 0,
      outline: offer.outline!.map((r) => ({ id: r.id, title: r.title })),
    });
    expect(refused).toMatchObject({ status: 409, error: "card_changed" });
    expect((await svc.store.getOffer(offer.offerId))!.status).toBe("open");
  });

  it("only rows Moe made: an unknown or repeated id is dropped, never added", async () => {
    const svc = services();
    const offer = fileOfferSchema.parse(await offerFor(svc));
    const saved = fileOfferSchema.parse(
      await saveCard(svc, offer.offerId, {
        cardVersion: 0,
        outline: [
          { id: "r9", title: "A row Moe never made" },
          { id: "r2", title: "" },
          { id: "r2", title: "twice" },
        ],
      })
    );
    expect(saved.outline!.map((r) => [r.id, r.title])).toEqual([
      ["r2", "Private label is gaining on the brands"],
    ]);
  });

  it("a card that was started, replaced or put away can't be changed", async () => {
    const svc = services();
    const offer = fileOfferSchema.parse(await offerFor(svc));
    await startJob(svc, offer.offerId, { userId: USER, answers: {}, onlyPartsWithMaterial: false });
    expect(
      await saveCard(svc, offer.offerId, { cardVersion: 0, outline: [{ id: "r1", title: "" }] })
    ).toMatchObject({ status: 409, error: "card_closed" });
    expect(await saveCard(svc, "no-such-card", { cardVersion: 0, outline: [] })).toBeNull();
  });
});

describe("Moe's calls and the analyst's edits (the replace rule unchanged)", () => {
  it("Moe's same call gives the open card back with the analyst's edits as they are", async () => {
    const svc = services();
    const offer = fileOfferSchema.parse(await offerFor(svc));
    await saveCard(svc, offer.offerId, { cardVersion: 0, ...EDITED });
    const same = await offerFor(svc);
    expect(same.same).toBe(true);
    expect(same.offerId).toBe(offer.offerId);
    expect(same.outline!.map((r) => r.id)).toEqual(["r3", "r1"]);
    expect(same).not.toHaveProperty("replacesEdited");
  });

  it("a different call replaces the edited card, and Moe is told which card of the analyst's it replaced", async () => {
    const svc = services();
    const offer = fileOfferSchema.parse(await offerFor(svc));
    await saveCard(svc, offer.offerId, { cardVersion: 0, ...EDITED });
    const next = await offerFor(svc, { thesis: "A new one sentence" });
    expect(next.offerId).not.toBe(offer.offerId);
    expect(next.replacesEdited).toBe(offer.offerId);
    expect(next.cardVersion).toBe(0);
    // The replaced card keeps the analyst's edits, for Moe to read.
    const old = await svc.store.getOffer(offer.offerId);
    expect(old!.status).toBe("replaced");
    expect(cardText(await rowOf(svc, offer.offerId))).toContain("The analyst changed this card");
    // make_file says so in Moe's tool result.
    const tool = makeFileTool({ offer: async () => next });
    const out = await tool({ what: "slides", format: "pptx", outline: OUTLINE });
    expect(out.text).toContain(`This card replaces offer://${offer.offerId}`);
    expect(out.text).toContain("which the analyst had changed on the card");
  });

  it("replacing an unedited card says nothing about edits", async () => {
    const svc = services();
    await offerFor(svc);
    const next = await offerFor(svc, { thesis: "A new one sentence" });
    expect(next).not.toHaveProperty("replacesEdited");
  });

  it("Research's replacement keeps lab skillMarkdown from the seeded firstOutline card", async () => {
    const svc = services();
    const seeded = await createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: null,
      format: "pptx",
      request: { what: "slides" },
      hints: {
        outline: OUTLINE.slice(0, 2),
        firstOutline: true,
        title: "Lab skill ON",
        skillMarkdown: "# Template skill\n\nKeep claims denser than Classic.",
      },
    });
    const prior = fileOfferSchema.parse(seeded);
    const researched = await createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: null,
      format: "pptx",
      request: { what: "slides" },
      hints: {
        outline: OUTLINE.slice(0, 2).map((r) => ({ ...r, from: { answers: [1] as number[] } })),
        title: "Lab skill ON",
        thesis: "Inference spend needs its own rulebook",
      },
    });
    const next = fileOfferSchema.parse(researched);
    expect(next.offerId).not.toBe(prior.offerId);
    const stored = await svc.store.getOffer(next.offerId);
    expect(stored!.detail.hints?.skillMarkdown).toContain("Keep claims denser than Classic");
  });

  it("Research's replacement keeps labTemplate from the seeded firstOutline card", async () => {
    const svc = services();
    const labTemplate = {
      name: "Brief",
      slides: [
        { i: 1, title: "Spend", skeleton: "full" as const, blocks: ["table" as const] },
        { i: 2, title: "Tiles", skeleton: "panel" as const, blocks: ["kpi_tiles" as const] },
      ],
    };
    const seeded = await createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: null,
      format: "pptx",
      request: { what: "slides" },
      hints: {
        outline: OUTLINE.slice(0, 2).map((r, i) => ({
          ...r,
          ...(i === 0
            ? { labSkeleton: "full" as const, labBlocks: ["table" as const] }
            : { labSkeleton: "panel" as const, labBlocks: ["kpi_tiles" as const] }),
        })),
        firstOutline: true,
        title: "Lab template carry",
        skillClear: true,
        labTemplate,
      },
    });
    fileOfferSchema.parse(seeded);
    const researched = await createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: null,
      format: "pptx",
      request: { what: "slides" },
      hints: {
        outline: OUTLINE.slice(0, 2).map((r) => ({ ...r, from: { answers: [1] as number[] } })),
        title: "Lab template carry",
        skillClear: true,
      },
    });
    const next = fileOfferSchema.parse(researched);
    const stored = await svc.store.getOffer(next.offerId);
    expect(stored!.detail.hints?.labTemplate?.name).toBe("Brief");
    expect(stored!.detail.hints?.outline?.[0]?.labSkeleton).toBe("full");
  });

  it("lab skillClear refuses to inherit prior skillMarkdown on Research replacement", async () => {
    const svc = services();
    const seeded = await createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: null,
      format: "pptx",
      request: { what: "slides" },
      hints: {
        outline: OUTLINE.slice(0, 2),
        firstOutline: true,
        title: "Lab skill OFF",
        skillMarkdown: "# Template skill\n\nShould not carry to clear arm.",
      },
    });
    fileOfferSchema.parse(seeded);
    const researched = await createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: null,
      format: "pptx",
      request: { what: "slides" },
      hints: {
        outline: OUTLINE.slice(0, 2).map((r) => ({ ...r, from: { answers: [1] as number[] } })),
        title: "Inference procurement brief",
        skillClear: true,
      },
    });
    const next = fileOfferSchema.parse(researched);
    const stored = await svc.store.getOffer(next.offerId);
    expect(stored!.detail.hints?.skillClear).toBe(true);
    expect(stored!.detail.hints?.skillMarkdown).toBeUndefined();
  });

  it("the end of the turn re-flagging Moe's rows keeps the analyst's edits, and its flags follow their rows", async () => {
    const ROWS: OutlineIn[] = [
      { title: "Nespresso leads the market", from: { answers: [4] } },
      { title: "Private label is gaining", from: {} },
    ];
    let chat: ThreadMessage[] = DECK_CHAT;
    const svc = services({
      deckSources: async () => ({
        messages: chat,
        sessionSources: DECK_SOURCES,
        report: null,
        turnRunning: chat === DECK_CHAT,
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
    // The analyst reorders the card while Moe is still writing.
    await saveCard(svc, offer.offerId, {
      cardVersion: 0,
      outline: [
        { id: "r2", title: "" },
        { id: "r1", title: "Nespresso still leads" },
      ],
    });
    chat = [
      ...DECK_CHAT,
      { sequenceNum: 7, role: "user", segments: [{ type: "text", text: "Slides" }], toolCalls: [] },
      {
        sequenceNum: 8,
        role: "assistant",
        segments: [{ type: "file_offer", offerId: offer.offerId }],
        toolCalls: [],
      },
    ];
    await keepTurnCardFlags(svc, [offer.offerId]);
    const stored = (await svc.store.getOffer(offer.offerId))!;
    expect(stored.detail.kept?.v).toBe(1);
    const shown = toFileOffer(stored);
    expect(shown.outline!.map((r) => [r.id, r.title])).toEqual([
      ["r2", "Private label is gaining"],
      ["r1", "Nespresso still leads"],
    ]);
    // Moe's row 1 named answer 4, which the turn never wrote: its flag is on it, wherever the analyst moved it.
    expect(shown.outline![1]!.flag).toMatch(/^Nothing to draw on yet/);
    expect(shown.outline![0]!.flag).toBeUndefined();
  });
});

describe("cardEdited", () => {
  const stored = [
    { id: "r1", title: "a" },
    { id: "r2", title: "b" },
  ];
  it("is a change only when a row, the order, a title or the one sentence differs", () => {
    expect(cardEdited(stored, undefined, {})).toBe(false);
    expect(cardEdited(stored, { v: 1, outline: stored }, {})).toBe(false);
    expect(cardEdited(stored, { v: 1, outline: [stored[1]!, stored[0]!] }, {})).toBe(true);
    expect(cardEdited(stored, { v: 1, outline: [stored[0]!] }, {})).toBe(true);
    expect(cardEdited(stored, { v: 1, outline: stored, title: "T" }, { title: "T" })).toBe(false);
    expect(cardEdited(stored, { v: 1, outline: stored, thesis: "x" }, { thesis: "y" })).toBe(true);
  });
});
