/**
 * C4b: one card per ask. An identical deck call makes no new card (the open one is given back, `same`); a different
 * one replaces every earlier open card of the chat (`replaced`, with `detail.replacedBy`), and a replaced card starts
 * nothing. No database: the in-memory store keeps dbFileJobStore's contract.
 */
import { describe, expect, it } from "vitest";
import { createOffer, startJob, type FileServices, type PlacedOffer } from "../file-jobs.js";
import { makeFileTool } from "../../document-agents/make-file.js";
import { fakeServices, THREAD, USER, WS } from "../../document-agents/__tests__/helpers.js";
import type { OutlineIn } from "../../document-agents/deck-material.js";

const DECK = "00000000-0000-4000-8000-0000000000f1";
const OUTLINE: OutlineIn[] = [
  { title: "The German pod market reached €1.9B in 2025", from: { answers: [1] } },
  { title: "Launch with one discounter first", from: { answers: [3] } },
];

const services = () =>
  fakeServices({ fileOf: async () => ({ title: "Coffee pods.pptx", format: "pptx" }) });

const deckOffer = (svc: FileServices, outline: OutlineIn[] = OUTLINE, title = "Coffee pods") =>
  createOffer(svc, {
    threadId: THREAD,
    workspaceId: WS,
    userId: USER,
    documentId: null,
    format: "pptx",
    request: { what: "slides on the market" },
    hints: { outline, title },
  }) as Promise<PlacedOffer>;

const editOffer = (svc: FileServices, change: string) =>
  createOffer(svc, {
    threadId: THREAD,
    workspaceId: WS,
    userId: USER,
    documentId: null,
    format: "pptx",
    request: { what: "fix slide 2" },
    hints: { edit: { fileId: DECK, changes: [{ kind: "change", slide: 2, change }] } },
  }) as Promise<PlacedOffer>;

describe("one card per ask (C4b)", () => {
  it("an identical outline call gives the open card back and stores nothing new", async () => {
    const { svc } = services();
    const first = await deckOffer(svc);
    const again = await deckOffer(svc);
    expect(first.same).toBeUndefined();
    expect(again.same).toBe(true);
    expect(again.offerId).toBe(first.offerId);
    const open = await svc.store.openOffers(THREAD, "pptx");
    expect(open.map((o) => o.id)).toEqual([first.offerId]);
  });

  it("a different outline is a new card, and the earlier one is replaced by it", async () => {
    const { svc } = services();
    const first = await deckOffer(svc);
    const second = await deckOffer(svc, [
      ...OUTLINE,
      { title: "Prices hold below the brand", from: { answers: [2] } },
    ]);
    expect(second.same).toBeUndefined();
    expect(second.offerId).not.toBe(first.offerId);
    const old = await svc.store.getOffer(first.offerId);
    expect(old?.status).toBe("replaced");
    expect(old?.detail.replacedBy).toBe(second.offerId);
    expect((await svc.store.getOffer(second.offerId))?.status).toBe("open");
    // A new title alone is a different card too.
    const third = await deckOffer(svc, OUTLINE, "Coffee pods 2027");
    expect(third.offerId).not.toBe(second.offerId);
    expect((await svc.store.getOffer(second.offerId))?.status).toBe("replaced");
  });

  it("a change card: the same change twice is one card; a different change replaces it", async () => {
    const { svc } = services();
    const first = await editOffer(svc, "a shorter headline");
    const again = await editOffer(svc, "a shorter headline");
    expect(again.same).toBe(true);
    expect(again.offerId).toBe(first.offerId);
    const other = await editOffer(svc, "add the 2024 figure");
    expect(other.offerId).not.toBe(first.offerId);
    expect((await svc.store.getOffer(first.offerId))?.status).toBe("replaced");
  });

  it("an open workbook card survives a deck card in the same chat: only deck cards replace deck cards", async () => {
    const { svc, mem } = services();
    // An Excel card stored as the chat's offer path stores it (createChatOffer): open, xlsx, in this chat.
    const xlsx = await mem.store.insertOffer({
      id: "00000000-0000-4000-8000-0000000000f9",
      kind: "offer",
      workspaceId: WS,
      userId: USER,
      threadId: THREAD,
      documentId: null,
      format: "xlsx",
      status: "open",
      estimateUsd: 0.1,
      quoteUsd: 0.12,
      detail: {
        documentTitle: "Pod prices",
        units: "a workbook",
        questions: [],
        partsWithMaterial: 0,
        partsTotal: 0,
        alternatives: [],
        blocked: null,
        balanceUsd: null,
        jobId: null,
      },
    });
    const deck = await deckOffer(svc);
    const change = await editOffer(svc, "a shorter headline");
    expect((await svc.store.getOffer(xlsx.id))?.status).toBe("open");
    // A change card replaces the open outline card (one live deck card at a time), not the workbook.
    expect((await svc.store.getOffer(deck.offerId))?.status).toBe("replaced");
    expect((await svc.store.getOffer(change.offerId))?.status).toBe("open");
  });

  it("a replaced card starts nothing", async () => {
    const { svc } = services();
    const first = await deckOffer(svc);
    await deckOffer(svc, [OUTLINE[0]!]);
    const out = await startJob(svc, first.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
    });
    expect(out).toMatchObject({ status: 409, error: "offer_closed" });
  });

  it("make_file says the card is already open, shows no second card, and the fact says it is still open", async () => {
    const { svc } = services();
    const tool = makeFileTool({
      offer: (format, request, hints) =>
        createOffer(svc, {
          threadId: THREAD,
          workspaceId: WS,
          userId: USER,
          documentId: null,
          ...(format ? { format } : {}),
          ...(request ? { request } : {}),
          ...(hints ? { hints } : {}),
        }) as Promise<PlacedOffer>,
    });
    const args = { what: "slides on the market", format: "pptx", outline: OUTLINE };
    const first = await tool(args);
    expect(first.segment).not.toBeNull();
    const again = await tool(args);
    expect(again.segment).toBeNull();
    // Where the card is, and what its button says, in words Moe can pass on (edit walk, 4 Nov).
    expect(again.text).toBe(
      `This card is already open: offer://${first.segment!.offerId}, under an earlier answer in this chat. Under this answer the analyst sees a link, "The card is above", that brings it into view; they start it with the "Make slides" button on that card. No second card was made.`
    );
    // The answer points to the card; it never carries a second copy of it.
    expect(again.pointer).toEqual({ type: "offer_pointer", offerId: first.segment!.offerId });
    expect(again.fact).toMatchObject({ format: "pptx", slides: 3, stillOpen: true });
  });

  it("the same change card again: the pointer, and the change card's own button", async () => {
    const { svc } = services();
    const tool = makeFileTool({
      offer: (format, request, hints) =>
        createOffer(svc, {
          threadId: THREAD,
          workspaceId: WS,
          userId: USER,
          documentId: null,
          ...(format ? { format } : {}),
          ...(request ? { request } : {}),
          ...(hints ? { hints } : {}),
        }) as Promise<PlacedOffer>,
    });
    const args = {
      what: "fix slide 2",
      format: "pptx",
      edit: { fileId: DECK, changes: [{ kind: "change", slide: 2, change: "Say the range" }] },
    };
    const first = await tool(args);
    expect(first.segment).not.toBeNull();
    expect(first.text).toContain('The analyst starts it with the "Change slides" button.');
    const again = await tool(args);
    expect(again.segment).toBeNull();
    expect(again.pointer).toEqual({ type: "offer_pointer", offerId: first.segment!.offerId });
    expect(again.text).toContain('they start it with the "Change slides" button on that card.');
  });
});
