"use client";

/**
 * The file offers under one answer (edit walk, 4 Nov: "the card is up", and no card showed).
 *
 * - Every offer the answer holds is drawn, in order. A correction round can store a second card that replaces the
 *   first (lib/file-jobs.ts placeOffer): the first then draws nothing (it is `replaced`) and the second is the live one.
 *   Drawing only the first left the answer with no card while its offer was open.
 * - A pointer is an open card an earlier answer holds, which make_file found again (`same`): a link that brings that
 *   card into view, never a second copy of it. With no answer drawing that card, the card is drawn here instead, so an
 *   open offer is never left without a card.
 */

import { useEffect } from "react";
import { useFileJobsStore } from "@/lib/file-jobs-store";
import { LINK, QUIET } from "@/components/moe/lead/styles";
import { FileOfferView } from "./file-offer";

/** The link under an answer that points to the open card above it. */
export const CARD_ABOVE = "The card is above";

/** The attribute the card's place carries, so a pointer finds it. */
const ANCHOR = "data-offer-id";

type Shared = {
  onOpen: (documentId: string) => void;
  /** A newer answer holds an offer: an unanswered one here shows nothing (FileOfferView). */
  superseded: boolean;
  reportEmptied: boolean;
  chatId: string | null;
  /** Send a message in this chat as the analyst: a first outline's sign-off (S6). */
  onSend?: (text: string) => boolean;
};

/** Brings the card for `offerId` into view, where an answer draws it. */
function showCard(offerId: string): void {
  document
    .querySelector(`[${ANCHOR}="${offerId}"]`)
    ?.scrollIntoView({ behavior: "smooth", block: "center" });
}

function OfferPointer({
  offerId,
  cardShown,
  ...shared
}: Shared & { offerId: string; cardShown: boolean }) {
  const entry = useFileJobsStore((s) => s.offers[offerId]);
  const loadOffer = useFileJobsStore((s) => s.loadOffer);
  useEffect(() => {
    void loadOffer(offerId);
  }, [offerId, loadOffer]);
  const offer = entry?.offer;
  // Only a card still waiting on its button is pointed to: a started one is followed where it was started.
  if (!offer || offer.jobId || offer.status !== "open" || entry.dismissed) return null;
  if (!cardShown) return <FileOfferView offerId={offerId} {...shared} />;
  return (
    <p data-testid="moe-offer-pointer" className={QUIET}>
      <button type="button" className={LINK} onClick={() => showCard(offerId)}>
        {CARD_ABOVE}
      </button>
    </p>
  );
}

export function MessageOffers({
  offerIds,
  pointerIds,
  cardShown,
  ...shared
}: Shared & {
  /** The offers this answer holds, in the order it got them. */
  offerIds: readonly string[];
  /** Open cards of earlier answers this answer points to. */
  pointerIds: readonly string[];
  /** Whether another answer draws the card for an offer (it holds the offer and is not superseded). */
  cardShown: (offerId: string) => boolean;
}) {
  return (
    <>
      {offerIds.map((id) => (
        <div key={id} {...{ [ANCHOR]: id }}>
          <FileOfferView offerId={id} {...shared} />
        </div>
      ))}
      {pointerIds
        .filter((id) => !offerIds.includes(id))
        .map((id) => (
          <OfferPointer key={`pointer-${id}`} offerId={id} cardShown={cardShown(id)} {...shared} />
        ))}
    </>
  );
}
