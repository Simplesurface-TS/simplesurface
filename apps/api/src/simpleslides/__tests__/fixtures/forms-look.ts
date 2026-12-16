/**
 * W2-A's proof Style: Classic with all three forms (a test Style, never seeded; the nine Styles are Wave 3). Its rail
 * frames the summary, statement and table pages, its band every page its forms leave out, and its side panel the hero,
 * key-figures (left) and chart (right) pages. Its CSS colours the frame parts only.
 */
import type { SimpleDeck, SimplePlanRow, SlideLookRecord, SlideType } from "@simplesurface/shared";
import { lookRecord } from "../../bench/looks.js";

export const FORMS_LOOK_ID = "forms-proof";

export function formsLook(): SlideLookRecord {
  const classic = lookRecord("classic")!;
  return {
    ...classic,
    name: "Forms proof",
    when: "W2-A's test Style: every form on Classic.",
    draft: true,
    forms: {
      all: { frame: "band" },
      summary: { frame: "rail" },
      statement: { frame: "rail" },
      comparison_table: { frame: "rail" },
      hero: { frame: "panel" },
      key_figures: { frame: "panel", side: "left" },
      chart: { frame: "panel", side: "right" },
    },
    kit: {
      ...classic.kit,
      css: [
        classic.kit.css ?? "",
        ".ss-rail{background:#7A1F33}",
        ".ss-band{background:#14264A}",
        ".ss-side{background:#1F3BFF}",
      ]
        .filter(Boolean)
        .join("\n"),
    },
  };
}

/** A plan row of a type, the rest of it plain (the frame reads only the type). */
export const rowOf = (type: SlideType): SimplePlanRow => ({
  job: type,
  claim: type,
  refs: [],
  example: "example-statement",
  exhibit: type,
  type,
});

/** A deck v2 with its pages typed (page id → type): the plan rows the frame reads the type from. */
export function typedDeck<D extends SimpleDeck>(deck: D, types: Record<string, SlideType>): D {
  if (deck.plan?.v !== 2) throw new Error("not a deck v2");
  return {
    ...deck,
    plan: {
      ...deck.plan,
      rows: {
        ...deck.plan.rows,
        ...Object.fromEntries(Object.entries(types).map(([id, t]) => [id, rowOf(t)])),
      },
    },
  };
}

/**
 * A page's body that leads with a hero (the panel's), made from a written body: the first figure token it holds, set
 * as the hero's value, then the body as written. The test writes the hero; its label is the test's own words for that
 * page, marked "(test hero)" so a shot never reads it as the writer's or code's.
 */
export function heroFirst(html: string, label: string): string {
  const token = /\{[A-Za-z]\d+:n\d+\}/.exec(html)?.[0];
  if (!token) throw new Error("no figure token in the body");
  return (
    `<div class="ss-hero"><div class="ss-hero-value">${token}</div>` +
    `<p class="ss-hero-label">${label} (test hero)</p></div>${html}`
  );
}
