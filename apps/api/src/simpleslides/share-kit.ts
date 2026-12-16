/**
 * What a stranger's copy of a shared deck carries ("Open in Simplesurface", routes/public/shares.ts): the deck and
 * exactly what it already prints, never the sharer's research. Built by code at copy time from the deck and its kit.
 *
 * The copy's kit keeps only the facts the deck cites (every figure token on its pages, cover and plan), each with what
 * the slide prints:
 *   - a web source (an http(s) address, not the analyst's own file): its title, address and publisher, and only the
 *     paragraphs or tables the cited figures were read from;
 *   - any other source (a file the sharer uploaded, a file or simpledoc made in their workspace, Moe's own words): its
 *     title and publisher as the slide names them, and one line per cited figure: the figure as written, its period and
 *     its citation marks. No passage, no address (a workspace file's is its id), no figure ledger;
 *   - a source a page's row draws on that no page cites a figure of (a page in words): only its citation marks, so the
 *     page's foot and the cover's count stay (cut's second try);
 *   - the report's citations only where a kept figure (or such a source's marks) cites them, with a web address only.
 * Dropped: the chat question and answer, every source and passage no page cites, every source's full text and figure
 * ledger, the check-note count. Kept: the deck's title, its look, its deck type and its reader (the cover prints "For").
 *
 * Cutting a source's text renumbers its figures ("S2:n7" counts the figures before it), so every ref and passage id in
 * the deck is mapped onto the cut kit's, and a declared fact's quote from a non-web source is blanked (it is that
 * source's words). The cut kit must draw every page exactly as the full kit does (rebuildDeck, no model): if any page
 * differs, or a ref can't be mapped, there is no kit (null) and the copy reads but can't be redrawn.
 */
import type { SimpleDeck } from "@simplesurface/shared";
import {
  readFacts,
  SOURCE_DATE,
  sourceSpans,
  type FactFigure,
  type FactSource,
  type FactsInput,
} from "../slide-maker/facts.js";
import { citeNumbersIn } from "@simplesurface/shared/figures";
import { kitBytes, rebuildDeck, type SlideKit } from "./deck.js";

/**
 * A web page (an http(s) address, not the analyst's own file): the only kind of source whose words a stranger is shown,
 * in a copy's kit or on a share link's figure card (figure-passages.ts).
 */
export const isWebSource = (s: Pick<FactSource, "primary" | "url">): boolean =>
  !s.primary && /^https?:\/\//i.test((s.url ?? "").trim());
const isWeb = isWebSource;

const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The blocks (blank-line separated) of `text` that hold the spans at `at`, in order, each once. */
function blocksAt(text: string, at: readonly { start: number; end: number }[]): string {
  const blocks = new Map<number, string>();
  for (const { start, end } of at) {
    const b = text.lastIndexOf("\n\n", start);
    const from = b < 0 ? 0 : b + 2;
    const e = text.indexOf("\n\n", end);
    const to = e < 0 ? text.length : e;
    if (!blocks.has(from)) blocks.set(from, text.slice(from, to).trim());
  }
  return [...blocks.entries()]
    .sort((a, z) => a[0] - z[0])
    .map(([, t]) => t)
    .join("\n\n");
}

/**
 * The unit written right after a figure, when it is one ("/kWh", " GW", " bn"): part of what the slide prints. Never
 * a word that is not a unit.
 */
const UNIT_AFTER =
  /^(?:\/\s?\p{L}{1,6}|\s?(?:[kMGT]Wh?|[kMG]W[pe]?|bn|billion|million|mn|trillion|tn|thousand|crore|lakh|tonnes?|Mt|kt|pp|per ?cent)(?![\p{L}\p{N}]))/u;

/**
 * What leads each line of a source's cited figures when the plain lines lose a figure (cut's second try): a line that
 * starts with a decimal ("3.6 (1997) [1]; 7.6 …") has it read as a section number, not a figure (walk 27 Nov: the
 * Library's housing deck, every figure of Moe's answer parts). Our word, never the source's.
 */
const FIGURES_LEAD = "Figures: ";

/**
 * A source's cited figures with none of its words: one line per passage they were read from (so a passage stays one),
 * each figure as written with the unit written right after it, its period and its citation marks; each line led by
 * `lead` when there is one, and then each figure a sentence of its own. `said`: the periods the deck's own pages declare
 * for a figure (its facts' `period`, the deck's words), written after the figure's own so the copy's check finds them
 * beside it as the full kit's sentence had them (claims.ts verifyFacts: "the sources give it next to no …").
 */
function passageless(
  text: string,
  figs: readonly { f: FactFigure; end: number; said?: readonly string[] }[],
  lead = ""
): string {
  const byItem = new Map<string, string[]>();
  for (const { f, end, said = [] } of figs) {
    const unit = UNIT_AFTER.exec(text.slice(end, end + 12))?.[0] ?? "";
    const periods = [...new Set([...(f.period ? [f.period] : []), ...said])];
    const one = `${f.written}${unit}${periods.length ? ` (${periods.join(", ")})` : ""}${f.cites.map((n) => ` [${n}]`).join("")}`;
    byItem.set(f.itemId, [...(byItem.get(f.itemId) ?? []), one]);
  }
  // Led (the second try), each figure is a sentence of its own: in one sentence every figure took every mark and period
  // on the line as its own (the Library's housing deck: 3.6 [1] read as [1] and [3], so its reader named both).
  const sep = lead ? ". " : "; ";
  return [...byItem.values()].map((l) => `${lead}${l.join(sep)}.`).join("\n\n");
}

/** A ref the facts' input marks in an item's text ("[S2:n7]"): not a citation mark (assemble.ts itemSourcesOf). */
const ITEM_REF = /\[[A-Za-z]\d+:n\d+\]/g;

/**
 * A source a page's row draws on that no page cites a figure of, as the copy keeps it: only its citation marks, one line
 * per passage that has any, in order ("[9] [10] [11]."). A page in words names its sources by them (assemble.ts
 * itemSourcesOf), and the cover counts them; none of the source's words.
 */
function marksOnly(items: readonly { sourceId: string; text: string }[], id: string): number[][] {
  return items
    .filter((i) => i.sourceId === id)
    .map((i) => citeNumbersIn(i.text.replace(ITEM_REF, "")))
    .filter((m) => m.length);
}

/** Every ref and passage id of the kit's sources the deck names, as written ("S2:n7", "S2.p4"). */
function tokenPattern(ids: readonly string[]): RegExp {
  const src = [...ids]
    .sort((a, z) => z.length - a.length)
    .map(escRe)
    .join("|");
  return new RegExp(String.raw`(?<![A-Za-z0-9])(?:${src})(?::n\d+|\.[pt]\d+)(?![0-9])`, "g");
}

/** A declared fact with its quote blanked (the source's words; none is nothing to hold, claims.ts quoteGives). */
const unquoted = (d: unknown): unknown =>
  d && typeof d === "object" ? { ...(d as object), quote: "" } : d;

/**
 * The deck a share copy stores when it carries no kit: its pages as drawn, its written forms and plan, no kit name, and
 * no declared fact's quote (any source's words: with no kit there is no telling which are a web page's).
 */
export function deckWithoutKit(deck: SimpleDeck): SimpleDeck {
  const { kit: _kit, ...rest } = deck;
  return {
    ...rest,
    slides: deck.slides.map((s) =>
      Array.isArray(s.env?.facts)
        ? { ...s, env: { ...s.env, facts: s.env.facts.map(unquoted) } }
        : s
    ),
  };
}

/**
 * The deck and kit a share copy stores (see the file's head), or null when the copy carries no kit (a v1 deck, a deck
 * that can't be redrawn, or a cut kit that would draw any page differently): then deckWithoutKit.
 */
export function kitForCopy(
  deck: SimpleDeck,
  kit: SlideKit,
  /** Why the copy carries no kit, for the log. */
  why: (reason: string) => void = () => undefined
): { deck: SimpleDeck; kit: SlideKit } | null {
  if (deck.v !== 2 || !deck.kit) return null;
  const no = (reason: string) => {
    why(reason);
    return null;
  };
  // As cut always has; only when that keeps no kit, once more with each figures-only line led (FIGURES_LEAD), so a
  // copy that cut before is cut exactly as before.
  try {
    const plain = cut(deck, kit, () => null);
    if (plain) return plain;
  } catch {
    // The second try says why.
  }
  try {
    return cut(deck, kit, no, true);
  } catch (e) {
    return no(`the deck can't be drawn again: ${(e as Error).message}`);
  }
}

function cut(
  deck: SimpleDeck,
  kit: SlideKit,
  no: (reason: string) => null,
  /**
   * The second try: each non-web source's figures-only lines led by FIGURES_LEAD and carrying the periods the deck's
   * pages declare (passageless `said`), and each source a page's row draws on kept by its citation marks (marksOnly)
   * though no page cites a figure of it. The first try is the cut as it always was.
   */
  again = false
): { deck: SimpleDeck; kit: SlideKit } | null {
  const lead = again ? FIGURES_LEAD : "";
  const sources = kit.input.sources;
  const ids = sources.map((s) => s.id).filter(Boolean);
  if (!ids.length) return no("the kit has no sources");
  const TOKEN = tokenPattern(ids);
  const json = JSON.stringify(deck);
  const named = new Set(json.match(TOKEN) ?? []);

  const old = readFacts(kit.input, kit.look);
  // The cited figures: every ref the deck names, and every figure of a passage it names.
  const cited = new Set<string>();
  for (const t of named) {
    if (t.includes(":n")) {
      if (!old.figures.has(t)) return no(`the deck names ${t}, which its kit does not hold`);
      cited.add(t);
    } else {
      const inIt = [...old.figures.values()].filter((f) => f.itemId === t);
      if (!inIt.length) return no(`the deck names passage ${t}, which holds no figure`);
      for (const f of inIt) cited.add(f.key);
    }
  }

  // What the deck's pages declare of each figure (their facts' periods) and the sources their rows draw on (second try).
  const said = new Map<string, string[]>();
  const rowSources = new Set<string>();
  if (again)
    for (const s of deck.slides) {
      for (const id of s.row?.sources ?? []) rowSources.add(id);
      for (const d of Array.isArray(s.env?.facts) ? s.env.facts : []) {
        const { ref, period } = (d ?? {}) as { ref?: unknown; period?: unknown };
        const r = String(ref ?? "").replace(/^\{|\}$/g, "");
        if (typeof period === "string" && period.trim() && cited.has(r))
          said.set(r, [...new Set([...(said.get(r) ?? []), period.trim()])]);
      }
    }

  const kept: FactSource[] = [];
  const citeMarks = new Set<number>();
  for (const raw of sources) {
    const { text, spans } = sourceSpans(raw, kit.input.figureReader);
    const mine = spans
      .map((s, i) => ({ s, ref: `${raw.id}:n${i + 1}` }))
      .filter((x) => cited.has(x.ref));
    if (!mine.length) {
      const marks = rowSources.has(raw.id) ? marksOnly(old.items, raw.id) : [];
      if (!marks.length) continue;
      for (const n of marks.flat()) citeMarks.add(n);
      kept.push({
        id: raw.id,
        title: raw.title,
        ...(isWeb(raw) ? { url: raw.url!.trim() } : {}),
        ...(raw.publisher !== undefined ? { publisher: raw.publisher } : {}),
        ...(raw.primary ? { primary: true as const } : {}),
        text: marks.map((m) => `${m.map((n) => `[${n}]`).join(" ")}.`).join("\n\n"),
      });
      continue;
    }
    for (const { ref } of mine) for (const n of old.figures.get(ref)!.cites) citeMarks.add(n);
    const web = isWeb(raw);
    const lines = web
      ? blocksAt(
          text,
          mine.map((x) => x.s)
        )
      : passageless(
          text,
          mine.map(({ ref, s }) => ({
            f: old.figures.get(ref)!,
            end: s.end,
            said: said.get(ref) ?? [],
          })),
          lead
        );
    kept.push({
      id: raw.id,
      title: raw.title,
      ...(web ? { url: raw.url!.trim() } : {}),
      ...(raw.publisher !== undefined ? { publisher: raw.publisher } : {}),
      ...(raw.primary ? { primary: true as const } : {}),
      text: lines,
    });
  }
  const citations = (kit.input.citations ?? [])
    .filter((c) => citeMarks.has(c.n))
    .map((c) => ({
      n: c.n,
      title: c.title,
      ...(c.url && /^https?:\/\//i.test(c.url.trim()) ? { url: c.url.trim() } : {}),
      // Its published date, so a copy drawn again shows the same dates (facts.ts SOURCE_DATE).
      ...(c.date && SOURCE_DATE.test(c.date) ? { date: c.date } : {}),
    }));
  const input: FactsInput = {
    title: kit.input.title,
    sources: kept,
    ...(citations.length ? { citations } : {}),
    // The copy is read with the kit's own figure reader, so its figures (and refs) are the deck's.
    ...(kit.input.figureReader ? { figureReader: kit.input.figureReader } : {}),
    ...(kit.input.workedCites ? { workedCites: true as const } : {}),
  };
  const next: SlideKit = {
    v: 1,
    input,
    look: kit.look,
    reader: kit.reader,
    ...(kit.deckType ? { deckType: kit.deckType } : {}),
    ...(kit.lookRecord ? { lookRecord: kit.lookRecord } : {}),
    ...(kit.lookLogo ? { lookLogo: kit.lookLogo } : {}),
    ...(kit.check ? { check: kit.check } : {}),
  };

  // Old refs and passage ids onto the cut kit's: the same figure, as written, in the same order, source by source.
  const now = readFacts(input, kit.look);
  const map = new Map<string, string>();
  for (const src of kept) {
    const was = [...cited]
      .filter((r) => old.figures.get(r)!.sourceId === src.id)
      .sort((a, z) => Number(a.split(":n")[1]) - Number(z.split(":n")[1]));
    const is = [...now.figures.values()].filter((f) => f.sourceId === src.id);
    let k = 0;
    for (const r of was) {
      const f = old.figures.get(r)!;
      while (k < is.length && !(is[k]!.written === f.written && is[k]!.value === f.value)) k++;
      const g = is[k++];
      if (!g) return no(`${r} (${f.written}) is not in the cut kit`);
      map.set(r, g.key);
      // A passage the deck names by id: its figures must stay one passage.
      if (!named.has(f.itemId)) continue;
      const item = map.get(f.itemId);
      if (item !== undefined && item !== g.itemId)
        return no(`passage ${f.itemId} is split in the cut kit`);
      map.set(f.itemId, g.itemId);
    }
  }
  let unmapped = false;
  const mapped = JSON.parse(
    json.replace(TOKEN, (t) => {
      const to = map.get(t);
      if (to === undefined) unmapped = true;
      return to ?? t;
    })
  ) as SimpleDeck;
  if (unmapped) return no("a ref could not be mapped");
  // fact-library: the fact sheet's dropped rivals, by the cut kit's refs. A rival the copy keeps no figure of is no
  // longer the copy's to refuse. One whose kept figure the deck never cites is left out too (the cut kit has no ref to
  // name it by): where a page's sentence was refused for it, the gate below finds the page drawn differently and the
  // copy is kept without a kit, readable and not editable, as any copy the cut can't hold.
  if (kit.check?.sheet) {
    const rivals: Record<string, string> = {};
    for (const [from, to] of Object.entries(kit.check.sheet.rivals)) {
      const a = map.get(from);
      const b = map.get(to);
      if (a && b) rivals[a] = b;
    }
    const together = (kit.check.sheet.together ?? [])
      .map((g) => g.flatMap((r) => (map.has(r) ? [map.get(r)!] : [])))
      .filter((g) => g.length > 1);
    next.check = { v: 1, sheet: { rivals, ...(together.length ? { together } : {}) } };
  }

  // A declared fact's quote from a source the copy keeps no passage of is that source's words: blanked (no quote is
  // nothing to hold, slide-maker/claims.ts quoteGives).
  const noPassage = new Set(kept.filter((s) => !isWeb(s)).map((s) => s.id));
  for (const s of mapped.slides) {
    const facts = s.env?.facts;
    if (!Array.isArray(facts)) continue;
    s.env!.facts = facts.map((d) => {
      const ref = String((d as { ref?: unknown } | null)?.ref ?? "").replace(/^\{|\}$/g, "");
      return noPassage.has(ref.split(":n")[0]!) ? unquoted(d) : d;
    });
  }

  // The gate: the cut kit draws every page as the full kit does (any ref a page's HTML names, mapped the same way).
  const before = rebuildDeck(deck, kit).deck;
  const after = rebuildDeck(mapped, next).deck;
  if (before.slides.length !== after.slides.length)
    return no("the cut kit draws another count of pages");
  for (let i = 0; i < before.slides.length; i++) {
    const b = before.slides[i]!;
    const a = after.slides[i]!;
    if (b.id !== a.id || b.html.replace(TOKEN, (t) => map.get(t) ?? t) !== a.html)
      return no(`the cut kit draws slide ${b.id} differently`);
  }

  return { deck: { ...mapped, kit: { sha: kitBytes(next).sha } }, kit: next };
}
