/**
 * The shapes of a laid-out sample deck (library-deck.ts): its pages, each with the badge the checks gave it, and the
 * storyboard file a page came from. Types only.
 */

import type {
  BlockType,
  Resolved,
  SlideLayout,
  StoryboardCheck,
} from "@simplesurface/shared/design";

export interface LabParagraph {
  id: string;
  text: string;
  sources: { title: string; url: string }[];
}

export interface Badge {
  tone: "ok" | "plain";
  text: string;
  /** Every check that failed, and what code handled on its own. */
  detail: string[];
}

export interface SlideNotes {
  ids: string[];
  paragraphs: LabParagraph[];
  tables: string[];
}

interface PageBase {
  key: string;
  /** Section id; null for the cover, contents and summary. */
  section: string | null;
  page: number | null;
  label: string;
  badge: Badge | null;
  notes: SlideNotes | null;
}

export type DeckPage =
  | (PageBase & { kind: "designed"; layout: SlideLayout; blocks: BlockType[]; skeleton: string })
  | (PageBase & { kind: "plain"; exhibitId: string })
  | (PageBase & { kind: "failed"; reason: string });

export interface DeckSection {
  id: string;
  title: string;
  number: number;
  /** Where the storyboard came from ("market-size.json"), or null when there is none. */
  file: string | null;
  check: StoryboardCheck | null;
}

export interface Deck {
  pages: DeckPage[];
  sections: DeckSection[];
  /** Every worked-out figure on the designed slides: each becomes a value of its own. */
  calcs: Resolved[];
}

export interface StoryboardFile {
  file: string;
  json: unknown;
}
