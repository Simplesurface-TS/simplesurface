/**
 * Home v3 workspace match: when the typed text shares two or more meaningful
 * words with an existing workspace's name, Home shows one quiet line linking
 * to it. The link navigates only; sending still makes a new workspace.
 */

import type { Workspace } from "@simplesurface/shared";
import { activityTime } from "./home-chips";

/** Words too common in research briefs (or too generic) to signal the same topic. */
const STOP_WORDS = new Set(
  [
    "the and for with from into that this these those what who how where when why which does " +
      "come are was were has have about over since than then them they their there your will " +
      "would could should daily weekly monthly quarterly annual yearly slides slide deck " +
      "spreadsheet sheet document table brief report answer moe list terms market markets hour " +
      "india europe global world year years month quarter figure number check find sources " +
      "source compare explore new next last turn make much many fast biggest main cost costs " +
      "untitled workspace copy side team board deciding invest uk us eu",
  ]
    .join("")
    .split(" ")
);

const SUFFIXES = ["ings", "ing", "ers", "er", "es", "ed", "s"];

/** A loose stem, so "installer" and "installers" (or "charging" and "chargers", "pricing" and "prices") meet. */
function stem(word: string): string {
  let w = word.toLowerCase().replace(/[^a-z0-9]/g, "");
  const suffix = SUFFIXES.find((s) => w.endsWith(s) && w.length - s.length >= 3);
  if (suffix) w = w.slice(0, -suffix.length);
  return w.slice(0, 6);
}

/** The meaningful words of a text, stemmed: 4+ letters, or a 2–3 letter acronym written in capitals (EV, GPU). */
export function keywordsOf(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.replace(/[–—-]/g, " ").split(/[^A-Za-z0-9]+/)) {
    if (!raw || /^\d+$/.test(raw)) continue;
    const lower = raw.toLowerCase();
    if (STOP_WORDS.has(lower)) continue;
    const acronym = raw.length >= 2 && raw.length <= 3 && raw === raw.toUpperCase();
    if (raw.length >= 4 || acronym) out.add(stem(raw));
  }
  return out;
}

export const MIN_SHARED_WORDS = 2;

/** The workspace whose name shares the most meaningful words (at least two) with the text, or null. */
export function matchWorkspace(
  text: string,
  workspaces: readonly Pick<Workspace, "id" | "name" | "updatedAt" | "lastActivityAt" | "status">[]
): { id: string; name: string } | null {
  const typed = keywordsOf(text);
  if (typed.size < MIN_SHARED_WORDS) return null;
  let best: { id: string; name: string; hits: number; t: number } | null = null;
  for (const w of workspaces) {
    if ((w.status ?? "active") !== "active" || !w.name) continue;
    let hits = 0;
    for (const k of keywordsOf(w.name)) if (typed.has(k)) hits += 1;
    if (hits < MIN_SHARED_WORDS) continue;
    const t = activityTime(w);
    if (!best || hits > best.hits || (hits === best.hits && t > best.t)) {
      best = { id: w.id, name: w.name, hits, t };
    }
  }
  return best ? { id: best.id, name: best.name } : null;
}
