/**
 * The deck's contents, as a cover variant lists them (W2-C) and a frame's nav shows them (W2-A): one rule, one helper.
 *
 *   sections  the plan's sections, in order, each once, by their names in the catalogue, when the planner named them
 *             (its deck type shows it the sections: plan_sections), every shown page's section is one the catalogue
 *             knows and there are two to six of them;
 *   labels    else (a section the catalogue does not know, or too few or too many) the shown pages' distinct labels, in
 *             page order, when there are two to six;
 *   none      else nothing: no contents, no nav.
 *
 * A section's id is never shown. A page with no section (a Sources page, a hand-added page, an older row) is skipped.
 * A section code took from the example a row adapts (a deck type that does not show the planner its sections) is not
 * the deck's: it names what the example was written for, not what the page says (fix-charter-r5: a churn deck's cover
 * listed "Competitive landscape", the section of the ranked-bars example one of its pages adapted). Such a deck's
 * contents are its pages' labels.
 */
import { sectionName } from "@simplesurface/shared";
import { allSections, deckNow } from "./bench/catalogue.js";

/** The contents a deck shows: two to six entries. */
export const CONTENTS_MIN = 2;
export const CONTENTS_MAX = 6;

const inRange = (xs: readonly string[]): string[] | null =>
  xs.length >= CONTENTS_MIN && xs.length <= CONTENTS_MAX ? [...xs] : null;

/** Each once, in first-seen order, blanks left out. */
const distinct = (xs: readonly string[]): string[] => [
  ...new Set(xs.map((x) => x.trim()).filter(Boolean)),
];

/**
 * The shown pages' contents, in page order: each page's plan section (absent: none) and its label. Null when neither
 * the sections nor the labels come to two to six.
 */
export function deckContents(
  pages: readonly { section?: string | undefined; label: string }[],
  /** Whether the planner named the rows' sections (deckSectionsPlanned); false: they are the examples', not listed. */
  planned: boolean
): string[] | null {
  const named = new Map(allSections().map((s) => [s.id, s.name]));
  const ids = planned ? distinct(pages.map((p) => sectionName(p.section))) : [];
  const names = ids.every((id) => named.has(id)) ? distinct(ids.map((id) => named.get(id)!)) : [];
  return inRange(names) ?? inRange(distinct(pages.map((p) => p.label)));
}

/** Whether the run's deck type has the planner name each row's section (else code takes it from the row's example). */
export const deckSectionsPlanned = (): boolean => !!deckNow()?.plan_sections;
