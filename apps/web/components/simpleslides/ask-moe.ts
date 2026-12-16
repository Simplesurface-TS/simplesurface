/**
 * 3.5.12: select a slide, or something on it, and ask Moe. The same two ways in as the simpledoc's (simpledoc/ask-moe.ts),
 * one shape: a quote whose place names the deck and the slide by its number as the deck shows it (1 is the cover), its
 * stable id, and the part selected (its title, a stretch of its words, a figure, a chart), so "make this a chart"
 * changes exactly that slide through make_file's `edit` (the server tells Moe so: harness-turn.ts SLIDES_PASSAGE).
 *
 *   "Ask Moe" on the slide shown (the bar under the deck): its words go into Moe's message box as a quote card
 *     (`quoteToMoe`). Nothing is sent.
 *   Point Moe at a slide: a click on a slide (its thumbnail, or a part of the large slide) points Moe at it; a quiet
 *     chip above Moe's message box says so, and the slide goes with the next message as that quote (moe-prompt.tsx,
 *     `slideSelectionToSend`). Moving to another slide moves the chip with it; the chip's × drops it until the next click.
 */
import { cutQuote, type MoeQuotePlace, type SimpleSlide } from "@simplesurface/shared";
import { useWorkspaceStore, type PendingMoeQuote } from "@/lib/workspace-store";
import { textWithoutMarks } from "./words";

export type SlidePart = NonNullable<NonNullable<MoeQuotePlace["slide"]>["part"]>;

/** A part of the slide shown, as the overlay reports a click on it: what it is, and its words as drawn. */
export type SlidePartAsk = { part: SlidePart; text?: string };

/** A page's words as a reader reads them: its title when it has one, else all of its words. */
export function slideWords(html: string): string {
  if (typeof DOMParser === "undefined") return "";
  const doc = new DOMParser().parseFromString(html, "text/html");
  const t = doc.querySelector(".ss-title");
  const title = t ? textWithoutMarks(t) : "";
  const words = title.trim() ? title : doc.body ? textWithoutMarks(doc.body) : "";
  return words.replace(/\s+/g, " ").trim();
}

/** The slide (and the part of it) as a quote for Moe; null when there is nothing to quote. */
export function slideQuote(input: {
  documentId: string;
  deckName: string;
  slide: Pick<SimpleSlide, "id" | "html">;
  /** Its place in the deck as the deck shows it, from 1 (the cover). */
  n: number;
  part?: SlidePart;
  /** The part's own words (a stretch typed on, a figure as drawn); else the slide's. */
  text?: string;
}): PendingMoeQuote & { place: MoeQuotePlace } {
  const words = (input.text ?? "").replace(/\s+/g, " ").trim() || slideWords(input.slide.html);
  const place: MoeQuotePlace = {
    documentId: input.documentId,
    kind: "simpleslides",
    name: (input.deckName.trim() || "Slides").slice(0, 300),
    paragraphs: [],
    slide: { n: input.n, id: input.slide.id, ...(input.part ? { part: input.part } : {}) },
  };
  return { text: cutQuote(words || `Slide ${input.n}`), place };
}

/** The slide (or part) into Moe's message box as a card. Nothing is sent. */
export function askMoeAboutSlide(input: Parameters<typeof slideQuote>[0]): void {
  const quote = slideQuote(input);
  // It is a card now: the chip would say the same thing twice.
  if (isSlideSelection(useWorkspaceStore.getState().moeDocSelection, input.documentId))
    useWorkspaceStore.getState().setMoeDocSelection(null);
  useWorkspaceStore.getState().quoteToMoe(quote);
}

const isSlideSelection = (sel: PendingMoeQuote | null, documentId: string) =>
  sel?.place?.kind === "simpleslides" && sel.place.documentId === documentId;

/** Point Moe at a slide (or a part of it): the chip above Moe's message box, sent with the next message. */
export function pointMoeAtSlide(input: Parameters<typeof slideQuote>[0]): void {
  useWorkspaceStore.getState().setMoeDocSelection(slideQuote(input));
}

/** The slide this deck points Moe at now, if any. */
export function pointedSlide(documentId: string): MoeQuotePlace["slide"] | null {
  const sel = useWorkspaceStore.getState().moeDocSelection;
  return isSlideSelection(sel, documentId) ? (sel!.place!.slide ?? null) : null;
}

/** Drops this deck's pointer (the deck closed or its tab hidden). */
export function dropSlidePointer(documentId: string): void {
  if (isSlideSelection(useWorkspaceStore.getState().moeDocSelection, documentId))
    useWorkspaceStore.getState().setMoeDocSelection(null);
}

/**
 * The slide that goes with the next message, if any: only from the deck open beside the chat, and not when the message
 * already carries a slide of a deck ("Ask Moe"): one slide pointed at a turn.
 */
export function slideSelectionToSend(input: {
  selection: PendingMoeQuote | null;
  activeDocumentId: string | null;
  docPanelOpen: boolean;
  quotes: readonly { place?: { kind: string } }[];
}): (PendingMoeQuote & { place: MoeQuotePlace }) | null {
  const { selection } = input;
  if (!selection?.place || selection.place.kind !== "simpleslides") return null;
  if (!input.docPanelOpen || selection.place.documentId !== input.activeDocumentId) return null;
  if (input.quotes.some((q) => q.place?.kind === "simpleslides")) return null;
  return selection as PendingMoeQuote & { place: MoeQuotePlace };
}
