import type { MoeQuotePlace } from "@simplesurface/shared";

const PART_WORD = { title: "title", words: "words", figure: "figure", chart: "chart" } as const;

/**
 * How a passage's card names where it came from: the file, and for a slide of a deck (3.5.12) the slide as the deck
 * shows it and the part selected ("UAE market entry, slide 4 (title)").
 */
export function slidePlaceLabel(place: MoeQuotePlace): string {
  if (place.kind !== "simpleslides" || !place.slide) return place.name;
  const part = place.slide.part ? PART_WORD[place.slide.part.kind] : null;
  return `${place.name}, slide ${place.slide.n}${part ? ` (${part})` : ""}`;
}
