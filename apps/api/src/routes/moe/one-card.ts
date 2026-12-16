/**
 * One action card per turn (live chat, 20 Nov: one answer showed three offer cards at once). A turn may call make_file
 * more than once (a correction round, a deck and a workbook asked in one breath) or hand a workflow its Start card; the
 * answer carries only the latest of them. A same-format offer already replaces the one before it (lib/file-jobs.ts
 * placeOffer); this holds for every kind, so the analyst always has one thing to press under an answer.
 *
 * Pure: the orchestrator keeps the turn's cards with it and marks the offers it puts away as replaced.
 */
import type { MessageSegmentFileOffer, MessageSegmentWorkflowJob } from "./persistence.js";

/** A card an answer can carry: a file offer or a workflow job's Start card. */
export type TurnCard = MessageSegmentFileOffer | MessageSegmentWorkflowJob;

const idOf = (c: TurnCard) => (c.type === "file_offer" ? `o:${c.offerId}` : `w:${c.jobId}`);

/**
 * Adds `next` to the turn's cards, in place, keeping at most one: the latest. Returns the cards it put away (none when
 * `next` is the card already kept, e.g. a correction round offering the same card again).
 */
export function keepLatestCard(cards: TurnCard[], next: TurnCard): TurnCard[] {
  const dropped = cards.filter((c) => idOf(c) !== idOf(next));
  cards.splice(0, cards.length, next);
  return dropped;
}

/** The offer ids among cards put away: their offers become `replaced` by the card kept. */
export const droppedOfferIds = (dropped: readonly TurnCard[]): string[] =>
  dropped.flatMap((c) => (c.type === "file_offer" ? [c.offerId] : []));
