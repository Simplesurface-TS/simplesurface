/**
 * One action card per turn (live chat, 20 Nov: one answer showed three offer cards). The turn keeps the latest card; an
 * offer it puts away becomes `replaced`, so its card draws nothing and no briefing lists it as open.
 */
import { describe, expect, it } from "vitest";
import { createOffer, replaceTurnOffers } from "../../../lib/file-jobs.js";
import {
  DOC_ID,
  fakeServices,
  THREAD,
  USER,
  WS,
} from "../../../document-agents/__tests__/helpers.js";
import { droppedOfferIds, keepLatestCard, type TurnCard } from "../one-card.js";

describe("keepLatestCard", () => {
  it("keeps at most one card, the latest, whatever its kind", () => {
    const cards: TurnCard[] = [];
    expect(keepLatestCard(cards, { type: "file_offer", offerId: "o1" })).toEqual([]);
    const second = keepLatestCard(cards, { type: "file_offer", offerId: "o2" });
    const third = keepLatestCard(cards, { type: "workflow_job", jobId: "j1" });
    expect(cards).toEqual([{ type: "workflow_job", jobId: "j1" }]);
    expect(droppedOfferIds(second)).toEqual(["o1"]);
    expect(droppedOfferIds(third)).toEqual(["o2"]);
  });

  it("the same card offered again (a correction round) puts nothing away", () => {
    const cards: TurnCard[] = [{ type: "file_offer", offerId: "o1" }];
    expect(keepLatestCard(cards, { type: "file_offer", offerId: "o1" })).toEqual([]);
    expect(cards).toEqual([{ type: "file_offer", offerId: "o1" }]);
  });
});

describe("replaceTurnOffers", () => {
  const offer = (svc: ReturnType<typeof fakeServices>["svc"], format: "docx" | "xlsx") =>
    createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: DOC_ID,
      format,
      request: { what: `a ${format} of the report` },
    });

  it("an earlier offer of another format in the turn becomes replaced by the latest; the latest stays open", async () => {
    const { svc } = fakeServices();
    const word = await offer(svc, "docx");
    const book = await offer(svc, "xlsx");
    if (!("offerId" in word) || !("offerId" in book)) throw new Error("no offer");
    // Different formats never replace each other on their own (placeOffer): both are open before the turn keeps one.
    expect((await svc.store.getOffer(word.offerId))?.status).toBe("open");
    const cards: TurnCard[] = [];
    keepLatestCard(cards, { type: "file_offer", offerId: word.offerId });
    const dropped = keepLatestCard(cards, { type: "file_offer", offerId: book.offerId });
    expect(await replaceTurnOffers(svc, droppedOfferIds(dropped), book.offerId)).toEqual([
      word.offerId,
    ]);
    const put = await svc.store.getOffer(word.offerId);
    expect(put?.status).toBe("replaced");
    expect(put?.detail.replacedBy).toBe(book.offerId);
    expect((await svc.store.getOffer(book.offerId))?.status).toBe("open");
    // Asked again, nothing more changes.
    expect(await replaceTurnOffers(svc, [word.offerId], book.offerId)).toEqual([]);
  });
});
