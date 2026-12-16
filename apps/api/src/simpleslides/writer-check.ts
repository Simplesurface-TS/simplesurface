/**
 * What a new page's writer is held to beyond the figure checks (fact-library, 10 Dec): code reads what the model wrote,
 * sentence by sentence, at save (assemble.ts SentenceCheck). A process note is a flag, never a drop (CTO, 10 Dec): the
 * page goes to the one fix round with it, and the sentence stays if it still reads as one, the flag on the page's record.
 * Make and a change pass it; a deck drawn again passes it only when its kit says it was made with it (SlideKit.check).
 */
import { fill } from "../moe-content/store.js";
import type { SentenceCheck } from "./assemble.js";
import { PROCESS_NOTE } from "./hints.js";
import { checkLines } from "./words.js";
import type { Facts } from "../slide-maker/facts.js";
import { factCheck, sheetIndex, type FactSheet } from "./fact-sheet.js";

/**
 * What a kit records of the checks its deck was made with (deck.ts SlideKit.check). `sheet`: it was made with a fact
 * sheet (fact-sheet.ts), whose dropped rivals are kept here by ref (→ the ref of the row kept), so its redraw holds
 * every page to the same fact check.
 */
export type KitCheck = {
  v: 1;
  /**
   * `together`: the quantities the deck states at two values (fact-sheet.ts sheetIndex), never worked together. `file`:
   * the sha naming the deck's own stored sheet (fact-sheet.ts sheetPath), frozen with it; a copy names none.
   */
  sheet?: { rivals: Record<string, string>; together?: string[][]; file?: string };
};

/**
 * The refs a kit's sheet kept as stated: each row kept over a rival, and each kept beside it. A change rebuilds its sheet
 * from them, so the same rows win again.
 */
export function statedOf(check: KitCheck | undefined): Set<string> {
  const sheet = check?.sheet;
  return new Set(sheet ? [...Object.values(sheet.rivals), ...(sheet.together ?? []).flat()] : []);
}

/** The checks a deck made now is held to, as its kit records them: the sheet's dropped rivals, and its stored sheet. */
export const kitCheckFor = (sheet: FactSheet, file?: string): KitCheck => ({
  v: 1,
  sheet: (() => {
    const { dropped, together } = sheetIndex(sheet);
    return {
      rivals: Object.fromEntries(dropped),
      ...(together.length ? { together } : {}),
      ...(file ? { file } : {}),
    };
  })(),
});

/** A sentence's words as a reader reads them: no figure tokens, no tags, one space. */
const plain = (text: string): string =>
  text
    .replace(/\{[^{}]*\}/g, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** A sentence cut for a check line. */
const clip = (s: string, max = 120): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/**
 * The writer's sentence check a deck made now is held to: a sentence that reads as a process note (a claim still to be
 * checked before use, hints.ts PROCESS_NOTE) is flagged (soft), never dropped.
 */
export const deckCheck: SentenceCheck = ({ text, where }) => {
  const words = plain(text);
  return PROCESS_NOTE().test(words)
    ? [{ text: fill(checkLines().process_note, { where, text: clip(words) }), soft: "check" }]
    : [];
};

/**
 * The check a deck made with `check` is drawn with (its kit's): the process notes, and with a sheet its fact check
 * (fact-sheet.ts factCheck). None for a deck made before: it draws as it did.
 */
export function writerCheck(
  check: KitCheck | null | undefined,
  facts: Facts
): SentenceCheck | undefined {
  if (check?.v !== 1) return undefined;
  if (!check.sheet) return deckCheck;
  const facts2 = factCheck(
    facts,
    new Map(Object.entries(check.sheet.rivals)),
    check.sheet.together ?? []
  );
  return (s) => [...deckCheck(s), ...facts2(s)];
}

/** A kit's check as stored, when it is one (deck.ts readKit). */
export function kitCheckOf(v: unknown): { check?: KitCheck } {
  if (!v || typeof v !== "object" || (v as { v?: unknown }).v !== 1) return {};
  const rivals = (v as { sheet?: { rivals?: unknown } }).sheet?.rivals;
  if (!rivals || typeof rivals !== "object") return { check: { v: 1 } };
  const ok = Object.entries(rivals as Record<string, unknown>).filter(
    (e): e is [string, string] => typeof e[1] === "string"
  );
  const together = (v as { sheet?: { together?: unknown } }).sheet?.together;
  const groups = Array.isArray(together)
    ? together
        .filter((g): g is unknown[] => Array.isArray(g))
        .map((g) => g.filter((x): x is string => typeof x === "string"))
        .filter((g) => g.length > 1)
    : [];
  const file = (v as { sheet?: { file?: unknown } }).sheet?.file;
  return {
    check: {
      v: 1,
      sheet: {
        rivals: Object.fromEntries(ok),
        ...(groups.length ? { together: groups } : {}),
        ...(typeof file === "string" && /^[0-9a-f]{64}$/.test(file) ? { file } : {}),
      },
    },
  };
}
