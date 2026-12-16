/**
 * The looks engine (S1): a deck's look is Bench content, a `slides:look/<id>` record (its name, when to use it, its
 * colours and its kit over slides:kit), read through the content store like the deck types (catalogue.ts). Adding a look
 * is adding a record: no code. The repo seeds two (./seed.ts SEED_LOOKS): classic, today's look, and editorial.
 *
 * A look is chosen per deck and kept in the deck's kit (SlideKit.look). A run that draws a deck (a job, a rebuild, a
 * change) runs inside `withLook`, so the slide kit (catalogue.ts slidesKit) and everything that reads it below the run
 * read the look's kit with no argument threaded through. Outside a run, today's behaviour: the Bench's slides:kit alone.
 *
 * Classic is the theme skill's colours and an empty kit: a deck in classic draws byte for byte as before the engine
 * (fixtures/looks-golden.json pins it). An id nothing knows is drawn in classic (lookRecord answers null; the caller
 * falls back), so a deck can never fail for want of its look.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import {
  SlideLookSchema,
  slidesKey,
  slidesPrefix,
  type LookSummary,
  type SlideKitRecord,
  type SlideLookRecord,
} from "@simplesurface/shared";
import { defineDynamic, derive, dynamicKeys, dynamicValue } from "../../moe-content/store.js";
import { SEED_LOOKS } from "./seed.js";
import {
  isWorkspaceLookId,
  summaryOf as summaryOfLook,
  workspaceLookRecord,
  workspaceLookSummaries,
} from "./workspace-looks.js";

export type { LookSummary, SlideLookRecord };

/** The look every deck is drawn in unless it carries another (a deck saved before decks S5 carries none). */
export const DEFAULT_LOOK = "classic";

for (const [id, rec] of SEED_LOOKS) defineDynamic(slidesKey("look", id), rec);

/* ── Reading the records ──────────────────────────────────────── */

/** Every look record that parses, by id, sorted by id: drafts included. */
function lookRecords(): { id: string; rec: SlideLookRecord }[] {
  const prefix = slidesPrefix("look");
  const keys = dynamicKeys(prefix);
  return derive("simpleslides:looks", keys, () =>
    keys.flatMap((k) => {
      const parsed = SlideLookSchema.safeParse(dynamicValue(k));
      return parsed.success ? [{ id: k.slice(prefix.length), rec: parsed.data }] : [];
    })
  );
}

/**
 * A look as the pickers list it (workspace-looks.ts summaryOf: its colours and pictures), marked when a draft. A draft
 * shows its colour strip, not pictures: the pictures route draws the live record, never a Bench draft.
 */
const summaryOf = (id: string, rec: SlideLookRecord): LookSummary => {
  if (!rec.draft) return summaryOfLook(id, rec);
  const { pictures: _live, ...summary } = summaryOfLook(id, rec);
  return { ...summary, draft: true };
};

/** Classic first, then by name. */
const inOrder = (list: { id: string; rec: SlideLookRecord }[]) =>
  [...list].sort((a, b) =>
    a.id === DEFAULT_LOOK ? -1 : b.id === DEFAULT_LOOK ? 1 : a.rec.name.localeCompare(b.rec.name)
  );

/**
 * The looks people and Moe may pick: the current workspace's own first (S7, "Your templates"; none outside a workspace
 * scope, workspace-looks.ts), then the published Bench looks, not drafts, classic first.
 */
export function offeredLooks(): LookSummary[] {
  return [
    ...workspaceLookSummaries(),
    ...inOrder(lookRecords().filter((l) => !l.rec.draft)).map((l) => summaryOf(l.id, l.rec)),
  ];
}

/** Every look in the request's content scope, drafts included (the admin's Bench: its drafts are in its scope). */
export function allLooks(): LookSummary[] {
  return inOrder(lookRecords()).map((l) => summaryOf(l.id, l.rec));
}

/**
 * A look's record by its id, drafts included (a deck made in a look that later went back to draft keeps drawing in it);
 * null for an id nothing knows, or none: the caller falls back to classic.
 */
export function lookRecord(id: string | null | undefined): SlideLookRecord | null {
  if (typeof id !== "string" || !id) return null;
  // S7: a workspace's look (`ws-<uuid>`), from the current workspace's looks only (never another workspace's).
  if (isWorkspaceLookId(id)) return workspaceLookRecord(id);
  return lookRecords().find((l) => l.id === id)?.rec ?? null;
}

/* ── The look a run is drawn in ───────────────────────────────── */

type LookRun = {
  id: string;
  rec: SlideLookRecord;
  /** S7: the template logo frozen with a deck in a workspace look (its kit), drawn before the scope's (look-logo.ts). */
  logo?: string;
};
const run = new AsyncLocalStorage<LookRun>();

/**
 * Runs `fn` (and everything it awaits) in this look: the slide kit below it is the look's kit over slides:kit. `id` is
 * the look's id when the caller has it (a record not yet saved, the Bench's preview, has none).
 */
export function withLook<T>(rec: SlideLookRecord, fn: () => T, id?: string, logo?: string): T {
  return run.run({ id: id ?? idOf(rec) ?? "preview", rec, ...(logo ? { logo } : {}) }, fn);
}

/**
 * W2-A: whether a record's forms frame a page other than the house frame: an entry, the cover's (W2-C's variant) apart,
 * that sets a rail, a band or a panel. The one test for it (frame.ts pageForms, theme.ts drawnInLook): a `frame` on the
 * cover entry frames no page, so it moves no colour either (review of #1395, F3).
 */
export function framesPages(rec: SlideLookRecord | null | undefined): boolean {
  return Object.entries(rec?.forms ?? {}).some(
    ([k, f]) => k !== "cover" && !!f?.frame && f.frame !== "default"
  );
}

/**
 * A look's record without its forms (W3-B): its pages drawn in the house frame, as a house example is written for.
 * An untyped draw would otherwise take the look's `all` entry (frame.ts formOf).
 */
export function unformed(rec: SlideLookRecord): SlideLookRecord {
  const { forms: _forms, ...rest } = rec;
  return rest;
}

/** Runs `fn` in the look a deck names: its record, or classic's when the id is unknown or none. */
export function withDeckLook<T>(id: string | null | undefined, fn: () => T): T {
  const rec = lookRecord(id);
  if (rec) return withLook(rec, fn, id!);
  const classic = lookRecord(DEFAULT_LOOK);
  // The Bench removed classic too: no look context, today's behaviour.
  return classic ? withLook(classic, fn, DEFAULT_LOOK) : fn();
}

/** The id of a record lookRecords returned (by identity), when it is one. */
function idOf(rec: SlideLookRecord): string | undefined {
  return lookRecords().find((l) => l.rec === rec)?.id;
}

/** The look of the run this is in: its id and record; null outside a run (today's behaviour). */
export function lookNow(): LookRun | null {
  return run.getStore() ?? null;
}

/** The kit of the run's look (what it lays over slides:kit); null outside a run. */
export function lookKitNow(): Partial<SlideKitRecord> | null {
  return run.getStore()?.rec.kit ?? null;
}
