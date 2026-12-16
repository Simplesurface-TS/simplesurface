/**
 * G2: the simpleslides catalogue as the request's content scope resolves it (a Bench draft, the published value, or
 * the repo's seed, ./seed.ts), and the deck type a run is made under.
 *
 * Every record is read through its schema; one that does not parse is left out (the Bench's save check refuses it
 * first, so this only guards against a record published before a schema change). A draft record is never offered.
 *
 * The deck type a deck is made with is chosen per deck (the outline card) and frozen in the deck's kit. A run (a job,
 * a rebuild) runs inside `withDeckType`, so the prompts and the limits read the same type everywhere below it with no
 * argument threaded through the guard. Outside a run the Board paper stands: today's behaviour.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import {
  SlideDeckSchema,
  SlideExampleSchema,
  SlideKitSchema,
  SlidePieceSchema,
  SlideSectionSchema,
  SLIDES_KIT_KEY,
  slidesKey,
  slidesPrefix,
  type DeckTypeChoice,
  type SlideDeck,
  type SlideDeckLimits,
  type SlideExampleRecord,
  type SlideKitRecord,
  type SlidePiece,
  type SlideRecordKind,
  type SlideSection,
} from "@simplesurface/shared";
import type { z } from "zod";
import { defineDynamic, derive, dynamicKeys, dynamicValue } from "../../moe-content/store.js";
import { lookKitNow } from "./looks.js";
import { SEED_DECKS, SEED_EXAMPLES, SEED_PIECES, SEED_SECTIONS } from "./seed.js";

/* ── The seed, registered once ────────────────────────────────── */

/** The kit's values before G2, except the capitals (founder, 18 Nov: sentence case; "caps lock is an AI tell"). */
/** The kit as code reads it: every value set. */
export type SlidesKit = {
  font: NonNullable<SlideKitRecord["font"]>;
  /**
   * The titles' own face when it is not `font` (a look's serif titles); absent: the titles are in `font`, and the CSS is
   * as before the slot.
   */
  title_font?: NonNullable<SlideKitRecord["title_font"]>;
  mono: NonNullable<SlideKitRecord["mono"]>;
  caps: NonNullable<SlideKitRecord["caps"]>;
  label_row: { size: number; tracking: number };
  footer: { size: number };
  title: { size: number; weight: NonNullable<NonNullable<SlideKitRecord["title"]>["weight"]> };
  /** Extra weights the deck embeds for its faces (frame.ts kitFaces); absent: none, as before. */
  weights?: NonNullable<SlideKitRecord["weights"]>;
  /** W3-B: a rail's section numeral in Roman figures; absent: two digits, as before. */
  rail_numeral?: "roman";
  /** W3-B: "Figure n" and "Table n" lines over the deck's charts and tables; absent: none, as before. */
  figure_labels?: true;
  /** W3-A: the label row's double rule (Ledger's masthead); absent: the hairline, as before. */
  label_rule?: "double";
  css: string;
};
export const DEFAULT_KIT: SlidesKit = {
  font: "Geist",
  mono: "IBM Plex Mono",
  caps: "sentence",
  label_row: { size: 12, tracking: 0.16 },
  footer: { size: 11 },
  title: { size: 38, weight: 300 },
  css: "",
};

for (const p of SEED_PIECES) defineDynamic(slidesKey("piece", p.id), p);
for (const s of SEED_SECTIONS) defineDynamic(slidesKey("section", s.id), s);
for (const d of SEED_DECKS) defineDynamic(slidesKey("deck", d.id), d);
for (const [name, e] of SEED_EXAMPLES) defineDynamic(slidesKey("example", name), e);
defineDynamic(SLIDES_KIT_KEY, DEFAULT_KIT);

/* ── Reading the records ──────────────────────────────────────── */

function records<T>(kind: SlideRecordKind, schema: z.ZodType<T>): { id: string; rec: T }[] {
  const prefix = slidesPrefix(kind);
  const keys = dynamicKeys(prefix);
  return derive(`simpleslides:${kind}s`, keys, () =>
    keys.flatMap((k) => {
      const parsed = schema.safeParse(dynamicValue(k));
      return parsed.success ? [{ id: k.slice(prefix.length), rec: parsed.data }] : [];
    })
  );
}

/** Every piece, section, deck type, example record: drafts included (the save checks read them all). */
export const allPieces = (): SlidePiece[] =>
  records("piece", SlidePieceSchema).map((r) => r.rec as SlidePiece);
export const allSections = (): SlideSection[] =>
  records("section", SlideSectionSchema).map((r) => r.rec as SlideSection);
export const allDecks = (): SlideDeck[] =>
  records("deck", SlideDeckSchema).map((r) => r.rec as SlideDeck);
export const exampleRecords = (): { name: string; rec: SlideExampleRecord }[] =>
  records("example", SlideExampleSchema).map((r) => ({
    name: r.id,
    rec: r.rec as SlideExampleRecord,
  }));

/**
 * The kit, the Bench's over today's values; inside a look's run (looks.ts withLook), the look's kit laid over that: a
 * value the look sets wins, its CSS follows the Bench kit's. Outside a run, or in a look that sets nothing (classic),
 * exactly as before the looks engine.
 */
export function slidesKit(): SlidesKit {
  const parsed = SlideKitSchema.safeParse(dynamicValue(SLIDES_KIT_KEY));
  const base = parsed.success ? parsed.data : {};
  const look = lookKitNow();
  const k: SlideKitRecord = look
    ? {
        ...base,
        ...look,
        label_row: { ...base.label_row, ...look.label_row },
        footer: { ...base.footer, ...look.footer },
        title: { ...base.title, ...look.title },
        css: [base.css, look.css].filter((c) => c?.trim()).join("\n") || base.css,
      }
    : base;
  const titleFont =
    k.title_font && k.title_font !== (k.font ?? DEFAULT_KIT.font) ? k.title_font : null;
  return {
    font: k.font ?? DEFAULT_KIT.font,
    ...(titleFont ? { title_font: titleFont } : {}),
    mono: k.mono ?? DEFAULT_KIT.mono,
    caps: k.caps ?? DEFAULT_KIT.caps,
    label_row: {
      size: k.label_row?.size ?? DEFAULT_KIT.label_row.size,
      tracking: k.label_row?.tracking ?? DEFAULT_KIT.label_row.tracking,
    },
    footer: { size: k.footer?.size ?? DEFAULT_KIT.footer.size },
    title: {
      size: k.title?.size ?? DEFAULT_KIT.title.size,
      weight: k.title?.weight ?? DEFAULT_KIT.title.weight,
    },
    ...(k.weights?.length ? { weights: k.weights } : {}),
    ...(k.rail_numeral === "roman" ? { rail_numeral: "roman" as const } : {}),
    ...(k.figure_labels ? { figure_labels: true as const } : {}),
    ...(k.label_rule === "double" ? { label_rule: "double" as const } : {}),
    css: k.css ?? "",
  };
}

/* ── Deck types ───────────────────────────────────────────────── */

/** The deck type a deck gets when nobody named one: today's single storyline. */
export const DEFAULT_DECK_TYPE = "board-paper";
/** The deck type a deck gets when the one named is gone or a draft (study D12). */
export const FALLBACK_DECK_TYPE = "general";

/** The deck types Moe and the card may offer: published, not drafts. The default first, then by name. */
export function offeredDeckTypes(): DeckTypeChoice[] {
  return allDecks()
    .filter((d) => !d.draft)
    .sort((a, b) =>
      a.id === DEFAULT_DECK_TYPE
        ? -1
        : b.id === DEFAULT_DECK_TYPE
          ? 1
          : a.name.localeCompare(b.name)
    )
    .map((d) => ({ id: d.id, name: d.name, when: d.when }));
}

/** An offered deck type by its id, or null (unknown, removed, or a draft). */
export function offeredDeckType(id: string | null | undefined): SlideDeck | null {
  if (!id) return null;
  return allDecks().find((d) => d.id === id && !d.draft) ?? null;
}

/**
 * The deck type a deck is made with: the one named, when offered; else the fallback when one was named (it is gone),
 * else the default; null only when the Bench removed both (the prompts then carry no deck type's lines).
 */
export function resolveDeckType(id: string | null | undefined): SlideDeck | null {
  return (
    offeredDeckType(id) ??
    offeredDeckType(id ? FALLBACK_DECK_TYPE : DEFAULT_DECK_TYPE) ??
    offeredDeckType(DEFAULT_DECK_TYPE) ??
    null
  );
}

const run = new AsyncLocalStorage<{ deck: SlideDeck | null }>();

/** Runs `fn` (and everything it awaits) as a deck of this type. */
export function withDeckType<T>(deck: SlideDeck | null, fn: () => T): T {
  return run.run({ deck }, fn);
}

/** The deck type of the run this is in; outside a run, the default (today's behaviour). */
export function deckNow(): SlideDeck | null {
  const s = run.getStore();
  return s ? s.deck : resolveDeckType(null);
}

/** One of the deck type's limits, else the Bench setting's value. */
export function deckLimit(name: keyof SlideDeckLimits, fallback: number): number {
  const v = deckNow()?.limits?.[name];
  return typeof v === "number" ? v : fallback;
}

/* ── What the planner reads ───────────────────────────────────── */

/** A deck type's sections in its order (a pool's members in turn), each once, drafts included. */
export function sectionsOfDeck(deck: SlideDeck): SlideSection[] {
  const all = new Map(allSections().map((s) => [s.id, s]));
  const ids = deck.sections.flatMap((e) => ("pool" in e ? e.from : [e.section]));
  return [...new Set(ids)].flatMap((id) => {
    const s = all.get(id);
    return s ? [s] : [];
  });
}

/** The pieces a deck type's sections allow, in first-seen order, published only. */
export function piecesOfDeck(deck: SlideDeck): SlidePiece[] {
  const all = new Map(allPieces().map((p) => [p.id, p]));
  const ids = sectionsOfDeck(deck).flatMap((s) => s.pieces);
  return [...new Set(ids)].flatMap((id) => {
    const p = all.get(id);
    return p && !p.draft ? [p] : [];
  });
}

/** A deck type's lines as a prompt's slot takes them: after the sentence before it, joined by a space; "" when none. */
export const deckSlot = (text: string | null | undefined): string =>
  text && text.trim() ? ` ${text}` : "";
