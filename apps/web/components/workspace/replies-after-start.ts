/**
 * "Reply with" chips under an answer answer what Moe asked with it, and when the answer carries a file card that is
 * mostly "Looks right, make it". Once the analyst has pressed the card's button the file is being made, so those chips
 * would only start it again in words: they go as soon as the card's job starts (walk 11 Nov), and stay gone after a
 * reload (the offer is read back with its job). Pure, so it is unit-tested without a screen.
 */
export function offerStartedIn(
  msg: { fileOfferIds?: readonly string[]; offerPointerIds?: readonly string[] },
  jobOfOffer: (offerId: string) => string | null
): boolean {
  return [...(msg.fileOfferIds ?? []), ...(msg.offerPointerIds ?? [])].some(
    (id) => jobOfOffer(id) !== null
  );
}
