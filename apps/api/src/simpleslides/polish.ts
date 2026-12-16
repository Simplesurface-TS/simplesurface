/**
 * Deck latency PR 2 (option A, 27 Nov; setting:slides.early_open): a new deck is saved and openable as soon as its slides
 * are written, and the job's finishing step (the editor, the look and its fix rounds) runs on behind it. This file is
 * how that polish lands on a deck the analyst may already be changing.
 *
 *   print        each slide's written form as the job saved it (its words, row, cover, and whatever a hand change
 *                writes on it: typed figures, hidden, who changed it last, a change waiting), hashed. The job keeps
 *                the prints of the deck it saved early (JobDetail.early).
 *   polishedDeck the finished deck laid over the deck as it is now, slide by slide: a slide whose print is still the
 *                one saved early takes the finished slide; any other (changed by hand, or by Moe since) keeps what it
 *                has, and is named in `skipped` (the job logs simpleslides.polish.skipped_user_edit). Slides added by
 *                hand, the order, what is hidden and the deck's look stay the analyst's. The result is drawn again by
 *                code (deck.ts rebuildDeck, no model call) and saved as one version, so a reader or an export reads
 *                either the deck before it or after it, never half of it.
 *
 * A deck nobody touched is not merged at all: its documents row is still at the version saved early and its bytes are
 * those bytes, and the finished deck's own bytes are saved as they are (deck-edit-services.ts polishDeck), so it is
 * byte for byte the deck the job makes with the setting off.
 */
import { createHash } from "node:crypto";
import type { SimpleDeck, SimpleSlide } from "@simplesurface/shared";
import { rebuildDeck, type SlideKit } from "./deck.js";
import { deckOf, StaleDeck } from "./store.js";

/**
 * What the job keeps of the deck it saved early: where it is, at which version, its bytes' hash, each slide's print, and
 * its name and count as written.
 */
export type EarlyMark = {
  documentId: string;
  version: number;
  sha: string;
  slides: Record<string, string>;
  /** The deck's name and count as written: a job cut off while it polishes ends done saying them (file-jobs.ts). */
  fileName: string;
  units: string;
};

const sha256 = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");

/** A deck's stored bytes, hashed: whether the deck is still exactly as saved early. */
export const bytesSha = (bytes: Buffer): string => sha256(bytes);

/**
 * A slide's print: its written form and every mark a change leaves on it, never its drawing (a move or a look change
 * draws every page again without changing what any of them says).
 */
export function slidePrint(s: SimpleSlide): string {
  return sha256(
    JSON.stringify([
      s.env ?? null,
      s.row ?? null,
      s.cover ?? null,
      s.typed ?? null,
      s.hidden ?? null,
      s.by ?? null,
      s.mark ?? null,
    ])
  );
}

/** Every slide's print, by id (the Sources pages are code's, drawn from the others: none). */
export function slidePrints(deck: SimpleDeck): Record<string, string> {
  const out: Record<string, string> = {};
  for (const s of deck.slides) if (!s.end) out[s.id] = slidePrint(s);
  return out;
}

export type Polished = {
  deck: SimpleDeck;
  /** Slides that took the finished version (it differs from the one saved early). */
  applied: string[];
  /** Slides the finished version changed, kept as they are now because they changed since they were saved early. */
  skipped: string[];
};

/**
 * The finished deck laid over the deck as it is now (see the file's head), drawn with the deck's own kit as it is now.
 * Throws as rebuildDeck does for a deck that is not kept as written.
 */
export function polishedDeck(a: {
  early: Record<string, string>;
  current: SimpleDeck;
  finished: SimpleDeck;
  kit: SlideKit;
}): Polished {
  const finished = new Map(a.finished.slides.map((s) => [s.id, s]));
  const applied: string[] = [];
  const skipped: string[] = [];
  const slides = a.current.slides.map((s) => {
    const was = a.early[s.id];
    const fin = finished.get(s.id);
    if (s.end || was === undefined || !fin || slidePrint(fin) === was) return s;
    if (slidePrint(s) !== was) {
      skipped.push(s.id);
      return s;
    }
    applied.push(s.id);
    const { env: _e, row: _r, cover: _c, ...rest } = s;
    return {
      ...rest,
      ...(fin.env ? { env: fin.env } : {}),
      ...(fin.row ? { row: fin.row } : {}),
      ...(fin.cover ? { cover: fin.cover } : {}),
    };
  });
  // The finished deck's pictures (drawn while it polished) beside any the analyst placed.
  const pictures = { ...(a.finished.pictures ?? {}), ...(a.current.pictures ?? {}) };
  const merged: SimpleDeck = {
    ...a.current,
    slides,
    ...(Object.keys(pictures).length ? { pictures } : {}),
  };
  return { deck: rebuildDeck(merged, a.kit).deck, applied, skipped };
}

/** Where a polish reads and saves the deck saved early (deck-edit-services.ts: the documents row and the file store). */
export type PolishIO = {
  /** The deck's row and stored bytes now; null when the deck is gone. */
  read(): Promise<{ version: number; bytes: Buffer } | null>;
  /** The deck's kit as it names it now; null when it can't be read. */
  kit(deck: SimpleDeck): Promise<SlideKit | null>;
  /** Saves one version from `expect` (store.ts saveDeck); throws StaleDeck when the row moved since. */
  save(expect: number, deck: SimpleDeck | Buffer): Promise<void>;
};

/** Saves that lost a race to a hand save before the polish gives up and the deck stays as it is. */
export const POLISH_TRIES = 3;

/**
 * The finished deck saved over the deck saved early (see the file's head). Still exactly as saved early (the same
 * version and bytes): the finished bytes as they are. Changed since: only the slides nobody changed take the finished
 * version (`skipped` names the others). A save that loses a race reads the deck again and tries again; a deck that is
 * gone, or can't be drawn again, is left as it is.
 */
export async function polishSaved(
  io: PolishIO,
  early: EarlyMark,
  finishedBytes: Buffer
): Promise<{ applied: string[]; skipped: string[]; gone?: true }> {
  const finished = deckOf(finishedBytes);
  if (!finished) throw new Error("the finished deck is not a deck");
  const prints = slidePrints(finished);
  for (let tries = 0; tries < POLISH_TRIES; tries += 1) {
    const now = await io.read();
    if (!now) return { applied: [], skipped: [], gone: true };
    let deck: SimpleDeck | Buffer = finishedBytes;
    let applied = Object.keys(early.slides).filter(
      (id) => prints[id] !== undefined && prints[id] !== early.slides[id]
    );
    let skipped: string[] = [];
    if (now.version !== early.version || bytesSha(now.bytes) !== early.sha) {
      const current = deckOf(now.bytes);
      const kit = current ? await io.kit(current) : null;
      if (!current || !kit) return { applied: [], skipped: applied };
      const p = polishedDeck({ early: early.slides, current, finished, kit });
      if (!p.applied.length) return { applied: [], skipped: p.skipped };
      ({ deck, applied, skipped } = p);
    }
    try {
      await io.save(now.version, deck);
      return { applied, skipped };
    } catch (err) {
      if (!(err instanceof StaleDeck)) throw err;
    }
  }
  return { applied: [], skipped: Object.keys(early.slides) };
}
