/**
 * Map a template-reader compile into make_file-shaped outline rows (after the cover).
 * Lab seed only — does not publish to Bench or change Classic skills.
 */

import { MESSAGE_KINDS, type MessageKind } from "@simplesurface/shared";
import type { OutlineIn } from "../document-agents/deck-material.js";
import { MAX_SLIDES } from "../document-agents/pptx.js";
import { labFieldsFromSlot, neutralJobTitle } from "./lab-layout.js";
import { isChrome, seedRowTitle, storylineOf } from "./lab-structure.js";
import type { SlotMapping } from "./types.js";

const MESSAGE_SET = new Set<string>(MESSAGE_KINDS);

/** Cap for lab skillMarkdown carried on an offer into Make (token budget). */
export const SKILL_MARKDOWN_MAX = 12_000;

export type OutlineSeedRow = { title: string; message?: string };

/** Truncate skill draft for one-run Make overlay; empty/whitespace → undefined. */
export function capSkillMarkdown(raw: string | undefined | null): {
  text: string | undefined;
  truncated: boolean;
} {
  const s = (raw ?? "").trim();
  if (!s) return { text: undefined, truncated: false };
  if (s.length <= SKILL_MARKDOWN_MAX) return { text: s, truncated: false };
  return { text: s.slice(0, SKILL_MARKDOWN_MAX), truncated: true };
}

function isCoverSlot(slot: SlotMapping | undefined, title: string): boolean {
  if (/^cover$/i.test(title.trim())) return true;
  if (!slot) return false;
  if (/\brole\s*:\s*cover\b/i.test(slot.classic.note)) return true;
  if (slot.n === 1 && /cover\/title|cover\/title treated|cover slide/i.test(slot.classic.note))
    return true;
  return false;
}

function cleanTitle(title: string): string {
  return title.replace(/^\d+\s*[·.:—–-]\s*/, "").trim() || title.trim();
}

function asMessage(raw: string | undefined): MessageKind | undefined {
  if (!raw || !MESSAGE_SET.has(raw)) return undefined;
  return raw as MessageKind;
}

/**
 * Build after-cover OutlineIn rows for createOffer / make_file.
 * Prefers `slots` when present (cover detection via role notes); else uses `outlineSeed` alone.
 */
export function outlineInFromCompile(input: {
  outlineSeed: OutlineSeedRow[];
  slots?: SlotMapping[];
}): OutlineIn[] {
  const slots = input.slots ?? [];
  const byTitle = new Map(slots.map((s) => [cleanTitle(s.title).toLowerCase(), s]));

  const source: { title: string; message?: string; slot?: SlotMapping }[] =
    slots.length > 0
      ? slots.map((s) => ({
          title: s.title,
          message: s.classic.message,
          slot: s,
        }))
      : input.outlineSeed.map((r) => ({
          title: r.title,
          message: r.message,
          slot: byTitle.get(cleanTitle(r.title).toLowerCase()),
        }));

  const maxRows = Math.max(1, MAX_SLIDES - 1);
  const out: OutlineIn[] = [];
  for (const row of source) {
    const title = cleanTitle(row.title);
    if (!title) continue;
    if (isCoverSlot(row.slot, title)) continue;
    const message = asMessage(row.message);
    out.push({
      title: title.slice(0, 300),
      from: {},
      ...(message ? { message } : {}),
    });
    if (out.length >= maxRows) break;
  }
  return out;
}

/**
 * Experiment 2 seed: one row per template slide the storyline keeps (lab-structure.ts storylineOf, `max` rows, the
 * template's order), each titled with the slide's job and what it is for, carrying its layout as before.
 * Still firstOutline → Research → Make; the full template is the record's library, picked from by meaning at Make.
 */
export function outlineInFromJobSeed(input: {
  outlineSeed: OutlineSeedRow[];
  slots?: SlotMapping[];
  /** Rows to seed (default 12): the analyst's deck, not the template's slide count. */
  max?: number;
}): OutlineIn[] {
  const slots = input.slots ?? [];
  const max = Math.max(1, Math.min(input.max ?? 12, MAX_SLIDES - 1));
  if (slots.length) {
    return storylineOf(slots, max).map((slot) => {
      const message = asMessage(slot.classic.message);
      return {
        title: seedRowTitle(slot),
        from: {},
        ...(message ? { message } : {}),
        ...labFieldsFromSlot(slot),
      };
    });
  }
  const out: OutlineIn[] = [];
  for (const row of input.outlineSeed) {
    const rawTitle = cleanTitle(row.title);
    if (!rawTitle || isCoverSlot(undefined, rawTitle) || isChrome(rawTitle)) continue;
    const message = asMessage(row.message);
    out.push({
      title: neutralJobTitle(rawTitle).slice(0, 300),
      from: {},
      ...(message ? { message } : {}),
    });
    if (out.length >= max) break;
  }
  return out;
}

/** Extract a thread (moe run) UUID from a pasted URL or raw id. */
export function parseThreadId(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  const uuid =
    s.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0] ?? null;
  return uuid;
}
