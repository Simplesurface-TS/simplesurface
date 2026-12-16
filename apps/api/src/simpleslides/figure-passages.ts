/**
 * Click a figure to see the passage it comes from (PRD 3.5.14): for every figure a deck's pages show, its value as the
 * slide prints it, the passage it was read from (its sentence, or its table row and column, in the source's own words:
 * facts.ts FactFigure.context), its period, and the sources it stands for, named exactly as the slide's foot and Sources
 * page name them (assemble.ts figureSourcesOf). Worked out by code from the deck's frozen kit, never a model call: the
 * same reading the Library's public page makes when a deck is published (lib/library/reader.ts deckReader).
 *
 * Two readers:
 *   - "workspace" (the signed-in viewer and Present): every page, hidden ones too (the editor still shows them), and every
 *     figure's passage.
 *   - "link" (a share link, read without an account): the deck as shown (no hidden page), and only a web page's passage.
 *     A passage from the sharer's own material (a file they uploaded, a file or simpledoc of their workspace, Moe's own
 *     words) is withheld (`withheld: true`), as a share copy withholds it (share-kit.ts kitForCopy); its source is still
 *     named, as the slide's foot already names it.
 *
 * A deck with no kit (made before decks kept their material) still lists its figures, each with no passage.
 */
import type { SimpleDeck, SlideFigure, SlideFigureSource } from "@simplesurface/shared";
import { shownDeck } from "@simplesurface/shared";
import { readFacts, type Facts, type FactSource } from "../slide-maker/facts.js";
import { figureSourcesOf } from "./assemble.js";
import { slideParts } from "../lib/library/reader.js";
import type { SlideKit } from "./deck.js";
import { isWebSource } from "./share-kit.js";

type FiguresReader = "workspace" | "link";

const squash = (s: string) => s.replace(/\s+/g, " ").trim();
const webUrl = (u: string | undefined): string | undefined =>
  u && /^https?:\/\//i.test(u.trim()) ? u.trim() : undefined;

function sourcesFor(ref: string, facts: Facts): SlideFigureSource[] {
  const out: SlideFigureSource[] = [];
  for (const s of figureSourcesOf(ref, facts)) {
    if (!s.name) continue;
    const url = webUrl(s.url);
    out.push({
      name: s.full ?? s.name,
      ...(url ? { url } : {}),
      ...(s.publisher ? { publisher: s.publisher } : {}),
      ...(s.year ? { year: s.year } : {}),
    });
  }
  return out;
}

/** Every figure the deck's pages show, by ref, as its card shows it to `reader`. */
export function figurePassages(
  deck: Pick<SimpleDeck, "slides">,
  kit: SlideKit | null,
  reader: FiguresReader
): Record<string, SlideFigure> {
  let facts: Facts | null = null;
  try {
    facts = kit ? readFacts(kit.input, kit.look) : null;
  } catch {
    facts = null;
  }
  const byId = new Map<string, FactSource>((facts?.sources ?? []).map((s) => [s.id, s]));
  // The workspace sees every page the editor shows, hidden ones too; a link, the deck as shown.
  const pages =
    reader === "link"
      ? shownDeck(deck).slides
      : deck.slides.map((s) => ({ ...s, hidden: undefined }));
  const out: Record<string, SlideFigure> = {};
  for (const page of pages) {
    for (const [ref, value] of slideParts(page.html).figs) {
      if (out[ref]) continue;
      const fig = facts?.figures.get(ref);
      const passage = fig?.context ? squash(fig.context) : "";
      const src = fig ? byId.get(fig.sourceId) : undefined;
      const withheld = reader === "link" && !!passage && !(src && isWebSource(src));
      out[ref] = {
        value,
        passage: withheld ? "" : passage,
        period: fig?.period ?? null,
        sources: facts ? sourcesFor(ref, facts) : [],
        ...(withheld ? { withheld: true as const } : {}),
      };
    }
  }
  return out;
}

/** The figures of the few decks read last, by stored copy and reader (a stored copy and its kit never change). */
const kept = new Map<string, Record<string, SlideFigure>>();
const KEEP = 64;

/** `figurePassages` for the deck stored at `storagePath`, read (`read`) only when it is not kept already. */
export async function figurePassagesAt(
  storagePath: string,
  reader: FiguresReader,
  read: () => Promise<{ deck: SimpleDeck; kit: SlideKit | null } | null>
): Promise<Record<string, SlideFigure> | null> {
  const key = `${reader}\0${storagePath}`;
  const hit = kept.get(key);
  if (hit) {
    kept.delete(key);
    kept.set(key, hit);
    return hit;
  }
  const got = await read();
  if (!got) return null;
  const figures = figurePassages(got.deck, got.kit, reader);
  kept.set(key, figures);
  while (kept.size > KEEP) kept.delete(kept.keys().next().value!);
  return figures;
}

/** Tests: forget every kept deck. */
export function resetFigurePassages(): void {
  kept.clear();
}
