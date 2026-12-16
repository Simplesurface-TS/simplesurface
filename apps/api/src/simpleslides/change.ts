/**
 * simpleslides: a deck changed by asking ("shorten slide 4", "add a slide after 3 on the top players", "remove slide 6",
 * "call it …"). Moe's deck-change tool reaches this for a simpleslides deck as it reaches document-agents/deck-edit.ts
 * for a .pptx: the same change card, check-out, quote and card line; a different file.
 *
 *   read     the deck as stored and its kit (the material it was made from, frozen). A deck made before editing (v1), or
 *            one whose kit is missing, can't be changed: the job says so and the deck is untouched.
 *   place    each change on its page by number, as the analyst sees the deck (1 is the cover). The cover and the Sources
 *            pages are code's: a change to either is declined with its reason, the rest go ahead. Removals come out
 *            first; an add past the ceiling (setting:slides.max_slides) is declined.
 *   plan     a new slide gets its plan row from the same planner (plan.ts planDeck), one call for every new slide.
 *   write    each changed page and each new page by the same writer, prompt and checks that made the deck
 *            (make.ts writePage): it reads the whole plan and every other slide as it stands (their words and figures,
 *            so voice and numbers stay one), its facts, and for a changed page the page as it stands now (a slide
 *            changed by hand starts from the analyst's words) with the change in their words. Then the same fix round
 *            and last resort, and the same look-and-fix (make.ts lookAtDeck) on those pages only.
 *   keep     every other page keeps its written form; when its place, the deck's count and its title are as they were,
 *            it keeps its bytes too (never drawn again). The deck is drawn by code (deck.ts rebuildDeck): page marks,
 *            the cover's counts and the Sources slide follow. A changed page that came out with the same words and the
 *            same charts is left as it was.
 *   title    a new title is the deck's (the cover and every page's marker) and the document's name (the runner renames
 *            it); the kit carries it, so the next change reads it.
 *
 * The runner saves the result as a new version of the same document (routes/moe/deck-edit-services.ts replaceDocument,
 * store.ts saveDeck) while the job holds the deck's check-out; any failure leaves the deck as it was. Every word here
 * that a model or the analyst reads is a Bench key.
 */
import { createHash } from "node:crypto";
import { strayFigures } from "@simplesurface/shared/design";
import type { FastifyInstance } from "fastify";
import {
  HAND_SLIDE_TYPE,
  SIMPLESLIDES_MIME,
  simpleDeckEditable,
  simpleDeckPages,
  type SimpleDeck,
  type SimplePlan,
  type SimplePlanRow,
  type SimpleSlide,
} from "@simplesurface/shared";
import { defineTable, defineText, fill } from "../moe-content/store.js";
import { DEFAULT_TIER, modelFor, type Tier } from "../moe-next/models.js";
import { LimitStop, Tally } from "../slide-maker/make.js";
import { readFacts, type FactsInput } from "../slide-maker/facts.js";
import {
  editedLine,
  editedWords,
  fitLine,
  listWords,
  shortDeclines,
  withAddedFacts,
  type DeckEdit,
} from "../document-agents/deck-edit.js";
import { readsMaterial, type AddMaterial } from "../document-agents/deck-material.js";
import {
  AgentError,
  type AgentDeps,
  type AgentResult,
  type DeckChange,
} from "../document-agents/types.js";
import type { Envelope } from "./assemble.js";
import {
  figureLinesOf,
  framedPage,
  kitBytes,
  kitPalette,
  kitPath,
  newSlideId,
  rebuildDeck,
  warnSourceFaults,
  withKitLook,
  type SlideKit,
} from "./deck.js";
import { statedOf, writerCheck } from "./writer-check.js";
import { buildSheet } from "./fact-sheet.js";
import { titleText, wordsOf } from "./edit.js";
import { escapeHtml, houseCss } from "./frame.js";
import {
  asksChartOut,
  deckMarker,
  finishDeadline,
  lookAtDeck,
  nameOf,
  settled,
  settledTitle,
  writePage,
  type DeckContext,
  type Made,
  type Row,
  type Written,
} from "./make.js";
import { PlanRefused, planDeck } from "./plan.js";
import { deckOf, readDeckAt, readDeckKit, saveDeck, StaleDeck } from "./store.js";
import { putFile } from "../lib/file-store.js";
import { estimateSimpleSlidesUsd, simpleslidesTimeMs, writeEffort } from "./switch.js";
import { resolveDeckType, withDeckType } from "./bench/catalogue.js";
import { buildLines } from "./words.js";
import { changeReach, forAnalyst } from "./change-reach.js";

/* ── Bench ──────────────────────────────────────────────────────── */

/**
 * The writer's turn for a page changed by asking, after the page's own messages and the page as it stands (its JSON):
 * what to do with the change. Bench content (how Moe's writer is asked), filled with the analyst's words.
 */
const CHANGE = `The analyst asks for this slide to change: {{change}}

The slide as it stands now is above, the analyst's own edits included. Write the slide again with that change made, as the same JSON envelope. Keep everything the change does not touch: the slide's point, its figures as their tokens, its exhibit and the words the analyst typed. Keep the deck's voice and the numbers the other slides show. Return the whole slide.

If part of the change can't be done on this slide (the material doesn't have it, a slide change can't do it (below), or code draws it: the footer, the cover, the Sources slide), add "not_done": one plain sentence for the analyst naming that part, why, and what they can do instead. Leave it out when all of it is done.`;
const changePrompt = defineText("prompt:slides.CHANGE", CHANGE);

/**
 * chat-copy-1: the change turn with what a slide change can do (change-reach.ts, the statement chat Moe reads too) and
 * who reads its `not_done`, after it. Code appends them, so a stored CHANGE text never drops them.
 */
const withReach = (ask: string): string => {
  const r = changeReach();
  return [ask, r.reach.trim(), r.writer.trim()].filter(Boolean).join("\n\n");
};

/** What the card and the job say about a simpleslides deck changed by asking (Bench words; the numbers are code's). */
export const simpleChangeLines = defineTable("copy:slides.SIMPLE_CHANGE", {
  /** A change to a Sources page: code draws it from the other slides. */
  sources:
    "Slide {{slide}} is the Sources slide, drawn from the other slides, so it was left as it is.",
  /** A changed page whose writer gave no page (a limit, no usable reply, a failed call): left as it was. */
  no_page: "Slide {{slide}} wasn't changed: {{why}}, so it is as it was.",
  /** A changed page whose writer said part of the change could not be done on it, and why (its `not_done`). */
  part_done: "On slide {{slide}}, part of the change wasn't made: {{why}}.",
  /**
   * chat-copy-1: the same two lines when the writer's reason is not in the analyst's words (change-reach.ts
   * forAnalyst): the card says it plainly; the job's record keeps the writer's words.
   */
  no_page_plain:
    "Slide {{slide}} wasn't changed: that change can't be made on this slide, so it is as it was.",
  part_done_plain: "On slide {{slide}}, part of the change wasn't made.",
  /** A new slide whose plan row or page could not be made. */
  no_new: "The slide after {{slide}} wasn't added: {{why}}.",
  no_plan: "its plan didn't hold",
  /** A slide asked to change and to be removed: it comes out. */
  removed_too: "Slide {{slide}} is removed, so its change wasn't made.",
  /** The deck can't be changed at all (the job fails with this line; the deck is untouched). */
  before_editing:
    "This deck was made before decks could be changed, so Moe can't change it. A new deck can be made from the same simpledoc.",
  no_kit: "The material this deck was made from is missing, so Moe can't change it.",
  unreadable: "That deck couldn't be read, so nothing was changed.",
  /** The deck moved on while Moe worked (the save found another version): nothing is saved. */
  changed_meanwhile:
    "The deck changed while Moe was working on it, so nothing was saved. Try again.",
  /** The version's note when the analyst renames the deck in the sidebar. */
  renamed: "Renamed “{{title}}”.",
  /** A slide's title the analyst gave word for word, as the saved deck shows it (read back, not as asked). */
  title_now: "Slide {{slide}}'s title is now “{{title}}”.",
});

/* ── Reading ────────────────────────────────────────────────────── */

/** The deck's slides as their words, in order (the card's "you mean this one?": deck-edit.ts slidesSeen). */
export function slidesWords(deck: SimpleDeck): { paragraphs: string[] }[] {
  return deck.slides.map((s) => {
    if (s.cover) return { paragraphs: [deck.title] };
    const title = s.env ? titleText(s.env.title) : "";
    const plain = title.replace(/\{[^{}]*\}/g, "…").trim();
    return { paragraphs: plain ? [plain] : s.row ? [s.row.title] : [] };
  });
}

/** A deck's bytes as a simpleslides deck, or null: whether a change takes this path. */
export const simpleDeckIn = (bytes: Buffer | null): SimpleDeck | null => deckOf(bytes);

/* ── Placing ────────────────────────────────────────────────────── */

const kindOf = (c: DeckChange) => c.kind ?? "change";

/** One page of the deck as it will be: kept, changed or new. */
type Target = {
  /** The slide as stored (absent: a new slide). */
  slide?: SimpleSlide;
  /** Its page as the file showed it before the change (absent: a new slide). */
  was?: number;
  row: Row;
  plan: SimplePlanRow | null;
  /** The change asked, in the analyst's words (joined when several name one slide). */
  ask?: string;
  /** A new slide: the page it follows, as the file showed it. */
  after?: number;
  /** A new slide: the outline row the planner reads. */
  headline?: string;
};

type Placed = {
  targets: Target[];
  removed: number[];
  declined: { page: number; why: string }[];
  /** 3.5.12: the slides moved, by their page before; their place now is read from the deck as saved. */
  moved: number[];
};

/** A slide's row as the writer reads it. */
const rowOf = (s: SimpleSlide): Row => ({
  title: s.row!.title,
  settled: s.row!.settled,
  sources: [...s.row!.sources],
  ...(s.row!.message ? { message: s.row!.message } : {}),
  // The analyst's typed figures: the page is checked with them, as the stored deck is.
  ...(s.typed?.length ? { typed: [...s.typed] } : {}),
});

/** A slide's title as it reads now (tokens kept): what a page the plan never had claims. */
const titleWords = (s: SimpleSlide): string => (s.env ? titleText(s.env.title) : "");

/** A slide's plan row: the stored one, else (a slide added by hand) one whose claim is its title as it reads now. */
const planFor = (deck: SimpleDeck, s: SimpleSlide): SimplePlanRow | null =>
  (deck.plan?.v === 2 ? deck.plan.rows[s.id] : undefined) ??
  (titleWords(s) ? { ...barePlan(rowOf(s)), claim: titleWords(s) } : null);

function place(
  edit: DeckEdit,
  deck: SimpleDeck,
  maxSlides: number,
  /** Each change's own facts (by its index in the changes), when it names material: kit source ids. */
  named: ReadonlyMap<number, string[]>,
  /** Every source the deck's pages draw on: a new slide that names nothing reads these. */
  all: readonly string[],
  facts: ReturnType<typeof readFacts>
): Placed {
  const w = editedLine();
  const s = simpleChangeLines();
  const pages = simpleDeckPages(deck);
  const lastPage = pages.length + 1;
  const out: Placed = { targets: [], removed: [], declined: [], moved: [] };
  const refused = new Set<number>();
  const decline = (page: number, why: string) => {
    if (refused.has(page)) return;
    refused.add(page);
    out.declined.push({ page, why });
  };
  /** Whether change `c` may name its slide: never the cover or a Sources page (an add may follow either). */
  const may = (c: DeckChange): boolean => {
    if (c.slide > deck.slides.length) {
      decline(
        c.slide,
        fill(w.no_slide, { slide: String(c.slide), total: String(deck.slides.length) })
      );
      return false;
    }
    if (kindOf(c) === "add") return true;
    if (c.slide === 1) {
      decline(c.slide, w.cover);
      return false;
    }
    if (c.slide > lastPage) {
      decline(c.slide, fill(s.sources, { slide: String(c.slide) }));
      return false;
    }
    return true;
  };
  // Removals first: they decide how many slides an add may bring.
  const removing = [
    ...new Set(edit.changes.filter((c) => kindOf(c) === "remove").map((c) => c.slide)),
  ].sort((a, z) => a - z);
  for (const page of removing) {
    if (!may({ kind: "remove", slide: page, change: "" })) continue;
    if (pages.length - out.removed.length <= 1) {
      decline(page, fill(w.last_slide, { slide: String(page) }));
      continue;
    }
    out.removed.push(page);
  }
  const asks = new Map<number, string>();
  const askSources = new Map<number, string[]>();
  const adds: Target[] = [];
  let count = pages.length + 1 - out.removed.length;
  for (const [i, c] of edit.changes.entries()) {
    const kind = kindOf(c);
    if (kind === "remove" || kind === "move" || !may(c)) continue;
    if (kind === "add") {
      if (count + 1 > maxSlides) {
        decline(c.slide, fill(w.too_many, { max: String(maxSlides), slide: String(c.slide) }));
        continue;
      }
      count++;
      const sources = named.get(i)?.length ? named.get(i)! : [...all];
      const title = c.headline ?? c.change;
      adds.push({
        // After the cover: before the first page; after a Sources page: after the last page.
        after: Math.min(c.slide, lastPage),
        row: {
          title,
          settled: settledTitle(title, facts, sources),
          sources,
          message: c.change,
        },
        plan: null,
        headline: title,
      });
      continue;
    }
    if (out.removed.includes(c.slide)) {
      // A slide both changed and removed comes out; the card says its change wasn't made.
      decline(c.slide, fill(s.removed_too, { slide: String(c.slide) }));
      continue;
    }
    asks.set(c.slide, asks.has(c.slide) ? `${asks.get(c.slide)}; ${c.change}` : c.change);
    if (named.get(i)?.length)
      askSources.set(c.slide, [...(askSources.get(c.slide) ?? []), ...named.get(i)!]);
  }
  const addsAfter = (page: number) => adds.filter((a) => a.after === page);
  out.targets.push(...addsAfter(1));
  pages.forEach((slide, k) => {
    const page = k + 2;
    if (!out.removed.includes(page)) {
      const own = rowOf(slide);
      // A slide added by hand draws on nothing of its own: asked to change, it reads the deck's material, as a new
      // slide does, and its title as it reads now.
      const bare = asks.has(page) && !own.sources.length;
      const title = bare ? titleWords(slide) || own.title : own.title;
      const row: Row = bare
        ? { ...own, title, settled: settledTitle(title, facts, all), sources: [...all] }
        : own;
      const more = askSources.get(page) ?? [];
      out.targets.push({
        slide,
        was: page,
        row: more.length ? { ...row, sources: [...new Set([...row.sources, ...more])] } : row,
        plan: planFor(deck, slide),
        ...(asks.has(page) ? { ask: asks.get(page)! } : {}),
      });
    }
    out.targets.push(...addsAfter(page));
  });
  // Moves last (3.5.12): code only, each slide put at its place in the deck as it will be (2 is the first after the
  // cover), its words and figures as they are. A place past the last page is the last page.
  for (const c of edit.changes) {
    if (kindOf(c) !== "move" || !may(c)) continue;
    if (out.removed.includes(c.slide)) {
      decline(c.slide, fill(s.removed_too, { slide: String(c.slide) }));
      continue;
    }
    if ((c.to ?? 0) < 2) {
      decline(c.slide, fill(w.move_cover, { slide: String(c.slide) }));
      continue;
    }
    const from = out.targets.findIndex((x) => x.was === c.slide);
    if (from < 0) continue;
    const [x] = out.targets.splice(from, 1);
    const at = Math.min(c.to! - 2, out.targets.length);
    out.targets.splice(at, 0, x!);
    if (at !== from && !out.moved.includes(c.slide)) out.moved.push(c.slide);
  }
  return out;
}

/**
 * A plan row the writer can read for a page the stored plan has none for (a slide added by hand): its title is the
 * claim, and its type code's (Wave 1).
 */
const barePlan = (row: Row): SimplePlanRow => ({
  job: "",
  claim: row.title,
  refs: [],
  example: "",
  exhibit: "",
  type: HAND_SLIDE_TYPE,
});

/** A page as later pages read it: its title and body as written, tokens and all. */
const writtenOf = (env: Pick<Envelope, "title" | "html">): Written => ({
  title: env.title,
  html: env.html,
});

/** A value as JSON with every object's keys in order, so a spec given back with its keys moved reads the same. */
const sortedJson = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([p], [q]) => (p < q ? -1 : p > q ? 1 : 0)))
      : x
  );

/** A page's chart slots, in order, and its chart specs: what wordsOf never reads (it skips every slot). */
const chartsOf = (env: Pick<Envelope, "html" | "charts">) =>
  sortedJson({
    slots: [
      ...env.html.matchAll(/(?<![\w-])data-chart\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi),
    ].map((m) => m[1] ?? m[2] ?? m[3]),
    charts: env.charts ?? [],
  });

/**
 * Two written forms with the same words and the same charts (a change that came out as the slide was). A page whose
 * words are as they were but whose charts differ (one taken out, one put in, one redrawn) is a change, saved and drawn.
 */
const sameWords = (
  a: Pick<Envelope, "title" | "html" | "charts">,
  b: Pick<Envelope, "title" | "html" | "charts">
) => JSON.stringify(wordsOf(a)) === JSON.stringify(wordsOf(b)) && chartsOf(a) === chartsOf(b);

/**
 * The words of a title the analyst gave exactly, in quotes ("set the title to “…”"), or null: the whole change is that
 * title and nothing else. Walk 26 Nov: “set the title to "Hold German entry until sales recover"” went to the writer,
 * which wrote its own title ("Hold German entry: sales remain below the 2023 peak") after 2m26s of writing and
 * look-and-fix; words given exactly are put on the slide by code, as given, with no model call.
 */
const EXACT_ASK =
  /^\s*(?:please\s+)?(?:set|change|make|rename|retitle|update)\s+(?:the\s+|its\s+)?(?:(?:slide|deck|cover)(?:['’]s)?\s+)?(?:title|headline|heading)(?:\s+of\s+(?:this|the)\s+(?:slide|deck))?\s+(?:to|as)\s*:?\s*/i;
const QUOTED = /^["“”'‘’](.+?)["“”'‘’]\s*\.?\s*$/s;
export function exactTitle(ask: string): string | null {
  const m = EXACT_ASK.exec(ask);
  const q = m ? QUOTED.exec(ask.slice(m[0].length)) : null;
  const words = q ? deckTitle(q[1]!) : "";
  // A brace would read as a figure's token in a page's title: such words go to the writer as before.
  return words && !/[{}]/.test(words) ? words : null;
}

/* ── The change ─────────────────────────────────────────────────── */

export type SimpleChangeOpts = {
  /** The deck's kit, as stored beside it (null when it is missing). */
  readKit: (deck: SimpleDeck) => Promise<SlideKit | null>;
  /** The most slides a deck holds, the cover included (setting:slides.max_slides). */
  maxSlides: number;
  /** The material the changes name, read as an outline row's (C3b), given the deck's title. */
  addMaterial?: (title: string) => Promise<AddMaterial>;
};

/**
 * The deck as a change saves it: `drawn` (the whole deck drawn again), with every page the change did not write kept as
 * its old bytes when nothing it shows moved: its place, the deck's count, its marker, its source numbers (a deck
 * numbered before keeps them; one made before numbering is drawn whole, numbered at once: W1-D) and its Figure and Table
 * numbers (W3-B: a chart taken out or put in on another page renumbers the pages after it, so such a page is drawn).
 * `sameTitle`: the deck keeps its title (a new one is on every page's marker).
 */
export function keptWhole(
  deck: SimpleDeck,
  drawn: SimpleDeck,
  wrote: ReadonlySet<string>,
  sameTitle: boolean
): SimpleDeck {
  const sameFrame =
    drawn.slides.length === deck.slides.length && sameTitle && (!!deck.sources || !drawn.sources);
  return {
    ...drawn,
    slides: drawn.slides.map((s, k) => {
      const old = deck.slides[k];
      const keep =
        sameFrame &&
        k > 0 &&
        !s.end &&
        old?.id === s.id &&
        !wrote.has(s.id) &&
        figureLinesOf(old.html) === figureLinesOf(s.html);
      return keep ? old : s;
    }),
  };
}

/**
 * A simpleslides deck changed by asking (see the file's head): the deck as it will be saved, as a job's result that
 * replaces the same document. Throws AgentError in plain words when the deck can't be changed at all.
 */
export async function changeSimpleDeck(
  edit: DeckEdit,
  deps: AgentDeps,
  opts: SimpleChangeOpts
): Promise<AgentResult> {
  deps.onStep(0);
  const t = simpleChangeLines();
  const bytes = deps.readDocument ? await deps.readDocument(edit.fileId) : null;
  const deck = deckOf(bytes);
  if (!bytes || !deck) throw new AgentError(t.unreadable);
  if (deck.v !== 2 || !simpleDeckEditable(deck)) throw new AgentError(t.before_editing);
  const kit = await opts.readKit(deck).catch(() => null);
  if (!kit) throw new AgentError(t.no_kit);
  // G2: drawn and written as the deck type it was made as.
  return withDeckType(resolveDeckType(kit.deckType ?? null), () =>
    withKitLook(kit, () => changeAs(edit, deps, opts, { bytes, deck, kit }))
  );
}

async function changeAs(
  asked0: DeckEdit,
  deps: AgentDeps,
  opts: SimpleChangeOpts,
  read: { bytes: Buffer; deck: SimpleDeck; kit: SlideKit }
): Promise<AgentResult> {
  let edit = asked0;
  const { deck } = read;
  const t = simpleChangeLines();
  const words = buildLines();
  // An exact title asked of the cover is the deck's new title (the cover is drawn from it), not a declined change.
  const coverAsk = edit.changes.find(
    (c) => kindOf(c) === "change" && c.slide === 1 && exactTitle(c.change)
  );
  if (coverAsk)
    edit = {
      ...edit,
      changes: edit.changes.filter((c) => c !== coverAsk),
      title: edit.title ?? exactTitle(coverAsk.change)!,
    };
  /** Each page's title the analyst gave exactly (as the file showed the page): it goes on the slide as given. */
  const exact = new Map<number, string>();
  for (const c of edit.changes) {
    const words = kindOf(c) === "change" ? exactTitle(c.change) : null;
    if (words) exact.set(c.slide, words);
  }
  // The material the changes name, joined to the kit's facts under their own ids (deck-edit.ts withAddedFacts).
  const material =
    opts.addMaterial && edit.changes.some(readsMaterial)
      ? await opts.addMaterial(deck.title)
      : null;
  const joined = material ? withAddedFacts(read.kit.input, material) : null;
  const asked = edit.title ? deckTitle(edit.title) : "";
  const title = asked && asked !== deck.title ? asked : null;
  const input: FactsInput = {
    ...(joined?.facts ?? read.kit.input),
    ...(title ? { title } : {}),
  };
  const kit: SlideKit = { ...read.kit, input };
  const newKit = joined || title ? kitBytes(kit) : null;
  const facts = readFacts(input, kit.look);
  const palette = kitPalette(kit);
  const all = [...new Set(simpleDeckPages(deck).flatMap((s) => s.row?.sources ?? []))];
  const placed = place(edit, deck, opts.maxSlides, joined?.sources ?? new Map(), all, facts);
  const targets = placed.targets;
  const declined = [...placed.declined];
  const tier = deps.tier ?? DEFAULT_TIER;
  const models = {
    plan: modelFor(tier, "slides_plan"),
    write: modelFor(tier, "slides_write"),
    fix: modelFor(tier, "slides_fix"),
    look: modelFor(tier, "slides_look"),
  };
  const tally = new Tally({
    model: deps.model,
    slideModel: models.write,
    signal: deps.signal,
    onSpend: deps.onSpend,
    ...(deps.overBudget ? { overBudget: deps.overBudget } : {}),
  });
  const writeEnd =
    tally.now() +
    simpleslidesTimeMs(targets.filter((x) => x.ask !== undefined || !x.slide).length + 1);
  tally.deadline = writeEnd;
  let limited = false;

  // The plan rows of the new slides: one call to the same planner, for all of them.
  const fresh = targets.filter((x) => !x.slide);
  deps.onStep(1);
  if (fresh.length) {
    tally.start("plan");
    try {
      const plan = await planDeck(tally, {
        facts,
        reader: kit.reader,
        thesis: deck.slides[0]?.cover?.sentence ?? null,
        rows: fresh.map((x) => ({
          title: x.row.title,
          sources: x.row.sources,
          ...(x.row.message ? { message: x.row.message } : {}),
        })),
        model: models.plan,
      });
      fresh.forEach((x, k) => (x.plan = plan.rows[k] ?? null));
    } catch (err) {
      if (!(err instanceof PlanRefused) || deps.signal.aborted) throw err;
      for (const x of fresh)
        declined.push({
          page: x.after!,
          why: fill(t.no_new, { slide: String(x.after), why: t.no_plan }),
        });
      targets.splice(0, targets.length, ...targets.filter((x) => x.slide));
    } finally {
      tally.end();
    }
  }

  const rows: Row[] = targets.map((x) => x.row);
  const plan: SimplePlan = { v: 1, rows: targets.map((x) => x.plan ?? barePlan(x.row)) };
  const check = writerCheck(kit.check, facts);
  // fact-library (contract 3.2): a deck made with a fact sheet is changed with one, built from its kit the same way; the
  // rows its kit kept over a rival (and those it kept beside them, `together`) are the ones it states, so they win
  // again. A deck made before: none, as before.
  const sheet = kit.check?.sheet ? buildSheet(facts, rows, statedOf(kit.check)) : null;
  const ctx: DeckContext = {
    tally,
    facts,
    reader: kit.reader,
    rows,
    plan,
    palette,
    signal: deps.signal,
    write: { model: models.write, effort: writeEffort() },
    fix: { model: models.fix, effort: writeEffort() },
    asked: new Set(targets.flatMap((x, i) => (x.slide && x.ask !== undefined ? [i] : []))),
    asks: new Map(targets.flatMap((x, i) => (x.slide && x.ask ? [[i, x.ask] as const] : []))),
    // The writer's checks the deck was made with (its kit's), so the changed page and its redraw agree; none on a deck
    // made before them.
    ...(check ? { check } : {}),
    ...(sheet ? { sheet } : {}),
  };
  /** What a page's writer reads of every other slide: as it stands now (a new slide not written yet, its title). */
  const others = (skip: number): (Written | null)[] =>
    targets.map((x, k) =>
      k === skip ? null : x.slide?.env ? writtenOf(x.slide.env) : { title: x.row.settled }
    );
  /** A page whose whole change is an exact title: drawn by code with those words, never written again. */
  const byCode = new Map<number, Envelope>();
  targets.forEach((x, i) => {
    const words = x.was !== undefined ? exact.get(x.was) : undefined;
    if (x.slide?.env && words && x.ask !== undefined && exactTitle(x.ask) === words)
      byCode.set(i, { ...(x.slide.env as Envelope), title: escapeHtml(words) });
  });
  const writing = targets.flatMap((x, i) =>
    !byCode.has(i) && (x.ask !== undefined || !x.slide) ? [i] : []
  );
  const asMade: (Made | null)[] = targets.map(() => null);
  deps.onStep(2);
  // deck-progress: the card counts the slides this change writes ("Writing slide 3 of 14"), one more as each ends.
  // A change whose every page is drawn by code (an exact title) writes nothing, and counts nothing.
  let written = 0;
  const counted = () =>
    writing.length ? deps.onProgress?.({ done: written, total: writing.length }) : undefined;
  counted();
  tally.start("write");
  await Promise.all(
    writing.map(async (i) => {
      const x = targets[i]!;
      try {
        asMade[i] = await writePage(
          ctx,
          i,
          others(i),
          x.slide
            ? {
                env: x.slide.env as Envelope,
                ask: withReach(fill(changePrompt(), { change: x.ask! })),
              }
            : undefined
        );
      } catch (err) {
        if (deps.signal.aborted) throw err;
        if (err instanceof LimitStop) limited = true;
        asMade[i] = null;
        const why =
          err instanceof LimitStop ? fill(words.why_limit, { limit: err.why }) : words.why_failed;
        if (x.slide)
          declined.push({ page: x.was!, why: fill(t.no_page, { slide: String(x.was), why }) });
        else
          declined.push({ page: x.after!, why: fill(t.no_new, { slide: String(x.after), why }) });
      }
      // A page with no usable reply (a limit, no JSON twice) is no change: the slide stays as it was.
      const made = asMade[i];
      // Wave 1 (review of #1381): only a new slide is held to its planned kind; a page changed by asking follows the
      // ask. The log names the page the new slide follows (as the analyst's card does) beside its page in the new deck.
      const miss = x.slide ? null : made?.outcome.chartMiss;
      if (miss)
        deps.warn?.(
          { page: i + 2, after: x.after, ...miss },
          "simpleslides.page.chart_kind_mismatch"
        );
      // fix-1408-followup, fix-1411: a changed page whose reply took a chart out, and what its round did. `asked` is
      // asksChartOut's guess at the analyst's words, a warning signal for the walk beside the writer's own choice
      // (`round`); it decides nothing.
      const out = made?.outcome.chartOut;
      if (out)
        deps.warn?.(
          { page: i + 2, was: x.was, ...out, asked: asksChartOut(x.ask ?? "") },
          "simpleslides.page.chart_taken_out"
        );
      if (made && made.outcome.how === "title only") {
        asMade[i] = null;
        if (/limit/.test(made.outcome.why ?? "")) limited = true;
        const why = made.outcome.why ?? words.why_reply;
        if (x.slide)
          declined.push({ page: x.was!, why: fill(t.no_page, { slide: String(x.was), why }) });
        else
          declined.push({ page: x.after!, why: fill(t.no_new, { slide: String(x.after), why }) });
      }
      written += 1;
      counted();
    })
  );
  tally.end();

  // The same look-and-fix as a new deck, on the pages this change wrote; the others are what its fixer reads.
  deps.onStep(3);
  tally.deadline = finishDeadline(writeEnd, tally.now());
  const marker = deckMarker(title ?? deck.title);
  const ids = targets.map((x) => x.slide?.id ?? newSlideId());
  let look: unknown = null;
  if (asMade.some(Boolean)) {
    deps.onStep(4);
    const context = targets.map((x, k) =>
      asMade[k] ? null : x.slide?.env ? writtenOf(x.slide.env) : { title: x.row.settled }
    );
    const looked = await lookAtDeck({
      ctx,
      deps,
      // deck-progress: what the look is doing, as a new deck's finishing step says it ("improving 3 slides").
      doing: (phase, n) => deps.onDoing?.(fill(words[`doing_${phase}`], { n: String(n) })),
      css: houseCss(palette),
      tier,
      model: models.look,
      asMade,
      total: targets.length + 1,
      frame: (i, s) => framedPage(s, { id: ids[i]!, page: i + 2, marker }).html,
      others: context,
    });
    look = looked.record;
    for (const p of looked.pages) {
      const was = asMade[p.i]!;
      if (p.env === was.env) continue;
      const hard = p.built.failures.some((f) => !f.soft);
      asMade[p.i] = settled(ctx, p.i, p.env, p.built, {
        page: p.page,
        how: hard ? "trimmed" : "fixed",
        failures: was.outcome.failures,
        ...(was.outcome.notDone ? { notDone: was.outcome.notDone } : {}),
      });
    }
  }

  // What landed: a changed page whose words differ, a new page written, a page removed, a new title.
  const changed: number[] = [];
  const same: number[] = [];
  const fromEdits: number[] = [];
  const added: number[] = [];
  /** What a page's writer said it could not do, by the slide asked about (the card says it; the job's record keeps it). */
  const notDone: { page: number; why: string }[] = [];
  const kept: Target[] = [];
  const slides: SimpleSlide[] = [];
  /** The slides this change wrote (changed or new): drawn again; every other one may keep its bytes. */
  const wrote = new Set<string>();
  targets.forEach((x, i) => {
    const made = asMade[i];
    if (!x.slide) {
      if (!made?.env) return;
      added.push(x.after!);
      wrote.add(ids[i]!);
      kept.push(x);
      slides.push({
        id: ids[i]!,
        html: "",
        refs: [],
        charts: [],
        env: made.env,
        row: rowFor(x.row),
      });
      return;
    }
    kept.push(x);
    // An exact title asked with other changes: the writer's page, with the title as the analyst gave it.
    const words = exact.get(x.was!);
    const env =
      byCode.get(i) ?? (made?.env && words ? { ...made.env, title: escapeHtml(words) } : made?.env);
    if (x.ask === undefined || !env) {
      slides.push(x.slide);
      return;
    }
    const part = made?.outcome.notDone;
    if (sameWords(env, x.slide.env!)) {
      // Same words, and the writer said why: no change, with its reason.
      if (part) {
        notDone.push({ page: x.was!, why: part });
        declined.push({ page: x.was!, why: noPageLine(x.was!, part) });
      } else same.push(x.was!);
      slides.push(x.slide);
      return;
    }
    if (part) notDone.push({ page: x.was!, why: part });
    changed.push(x.was!);
    wrote.add(x.slide.id);
    if (x.slide.by === "hand") fromEdits.push(x.was!);
    // Moe's slide again: the mark of a hand edit goes; the figures the analyst typed that it still shows stay theirs.
    const shown = strayFigures(wordsOf(env).join(" "));
    const typed = (x.slide.typed ?? []).filter((f) => shown.includes(f));
    const { by: _by, typed: _typed, ...rest } = x.slide;
    slides.push({
      ...rest,
      env,
      row: rowFor(x.row),
      ...(typed.length ? { typed } : {}),
    });
  });
  const removed = placed.removed;
  const total = sizeOf(deck).slides;
  const why = declined.sort((a, z) => a.page - z.page).map((d) => d.why);
  const movedPages = placed.moved;
  if (!changed.length && !added.length && !removed.length && !title && !movedPages.length)
    return nothingChanged(edit, read.bytes, deck, why, same, limited, tally, notDone);

  // The deck as it will be: its pages in order, the plan with the new rows, the title and the kit.
  const rows2 = deck.plan?.v === 2 ? { ...deck.plan.rows } : {};
  for (const page of removed) delete rows2[deck.slides[page - 1]!.id];
  kept.forEach((x, k) => {
    const id = slides[k]!.id;
    if (!x.slide && x.plan) rows2[id] = x.plan;
  });
  const sourcesSlides = deck.slides.filter((s) => s.end === "sources");
  const next: SimpleDeck = {
    ...deck,
    title: title ?? deck.title,
    slides: [deck.slides[0]!, ...slides, ...sourcesSlides],
    plan: {
      v: 2,
      rows: rows2,
      ...(deck.plan?.v === 2 && deck.plan.cover ? { cover: deck.plan.cover } : {}),
    },
    ...(newKit ? { kit: { sha: newKit.sha } } : {}),
  };
  const drawn = warnSourceFaults(rebuildDeck(next, kit), deps.warn).deck;
  const final = keptWhole(deck, drawn, wrote, !title);
  // What the card says is read back from the deck as saved, not from what was asked.
  // Each move as the deck saved it: the slide's place before, and its place now.
  const moved = movedPages.flatMap((page) => {
    const id = deck.slides[page - 1]?.id;
    const now = final.slides.findIndex((f) => f.id === id) + 1;
    return id && now > 0 && now !== page ? [{ from: page, to: now }] : [];
  });
  const titledNow = targets.flatMap((x) => {
    if (!x.slide || !exact.has(x.was!) || !changed.includes(x.was!)) return [];
    const s = final.slides.find((f) => f.id === x.slide!.id);
    return s ? [fill(t.title_now, { slide: String(x.was), title: titleWords(s) })] : [];
  });
  const line = [
    editedWords({
      changed,
      added: added.sort((a, z) => a - z),
      removed,
      total,
      declined: why,
      title: title ? final.title : null,
      fromEdits,
      wordsOnly: [],
      same,
      moved,
      // A changed page whose writer said part of it could not be done: its line, last, fitted with the rest.
      kept: notDone.filter((n) => changed.includes(n.page)).map((n) => partDoneLine(n.page, n.why)),
    }),
    ...titledNow,
  ].join(" ");
  const fileName = nameOf(final.title);
  const out = JSON.stringify(final);
  return {
    bytes: Buffer.from(out),
    fileName,
    mime: SIMPLESLIDES_MIME,
    documentFormat: "simpleslides",
    units: unitsOf(final),
    flags: [],
    summary: line,
    resultLine: line,
    ...(newKit ? { kit: newKit } : {}),
    outcome: {
      deck: "simpleslides",
      asked: null,
      edit: { changes: edit.changes, ...(edit.title ? { title: edit.title } : {}) },
      changed,
      same,
      added,
      removed,
      ...(moved.length ? { moved } : {}),
      declined,
      ...(notDone.length ? { notDone } : {}),
      pages: asMade.flatMap((m) => (m ? [m.outcome] : [])),
      ...(look ? { look } : {}),
      timings: tally.timings,
    },
    trace: traceOf(tally, models.write),
    replaces: {
      documentId: edit.fileId,
      line,
      // The document takes the title as asked, as a rename by hand does (the export makes it safe for a file).
      ...(title ? { rename: final.title } : {}),
      basedOn: deckSha(read.bytes),
    },
  };
}

/**
 * The longest reason the card gives whole for a slide not changed (deck-edit.ts REASON_CHARS: a longer one is only
 * counted, "Moe has the reason").
 */
// Mirrors REASON_CHARS in document-agents/deck-edit.ts (shortDeclines): keep the two in step.
const REASON_CHARS = 200;

/** A line whose reason was cut ("…") before the row's own full stop: one stop, never "….". */
const oneStop = (line: string): string => line.replace(/…\./g, "…");

/**
 * A slide not changed with its writer's reason (`not_done`), as copy:slides.SIMPLE_CHANGE `no_page` words it: the
 * reason cut at a word so the whole line stays one the card gives whole (REASON_CHARS); the record keeps it in full.
 */
function noPageLine(slide: number, why: string): string {
  const t = simpleChangeLines();
  // chat-copy-1: a reason in our words, not the analyst's, never reaches the card (the record keeps it).
  if (!forAnalyst(why)) return fill(t.no_page_plain, { slide: String(slide) });
  const room = REASON_CHARS - fill(t.no_page, { slide: String(slide), why: "" }).length;
  if (why.length <= room) return fill(t.no_page, { slide: String(slide), why });
  const cut = why.slice(0, Math.max(0, room - 1));
  const at = cut.lastIndexOf(" ");
  const short = `${(at > 0 ? cut.slice(0, at) : cut).replace(/[\s.!?;:,]+$/, "")}…`;
  return oneStop(fill(t.no_page, { slide: String(slide), why: short }));
}

/**
 * A changed slide whose writer said part of the change could not be done (`not_done`), as copy:slides.SIMPLE_CHANGE
 * `part_done` words it; `part_done_plain` when the reason is not in the analyst's words (change-reach.ts forAnalyst).
 */
function partDoneLine(slide: number, why: string): string {
  const t = simpleChangeLines();
  return forAnalyst(why)
    ? oneStop(fill(t.part_done, { slide: String(slide), why }))
    : fill(t.part_done_plain, { slide: String(slide) });
}

/** A stored deck's fingerprint: which version a change read (the save compares it). */
export const deckSha = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

/** A deck's title as the cover shows it and the document is named, asked or typed: spaces made one, trimmed. */
export const deckTitle = (raw: string): string => raw.replace(/\s+/g, " ").trim();

/**
 * A deck's size as the card says it: its slides (the cover and its pages) and, apart, the Sources pages code draws.
 * TODO(count-helper): once feat/slides-add-slide lands, unitsOf is deckSize(words.units, words.units_sources,
 * sizeOf(deck)) from apps/api/src/simpleslides/deck.ts (it says "N slides + M source pages").
 */
export const sizeOf = (deck: SimpleDeck): { slides: number; sources: number } => {
  const sources = deck.slides.filter((s) => s.end === "sources").length;
  return { slides: deck.slides.length - sources, sources };
};
const unitsOf = (deck: SimpleDeck): string =>
  fill(buildLines().units, { n: String(sizeOf(deck).slides) });

/**
 * What a change to a simpleslides deck is priced at before it runs: the units as a .pptx change's card says them, and
 * each page it writes (changed or new) at a simpleslides page's share of a deck's estimate (switch.ts
 * estimateSimpleSlidesUsd, so the look and fix rounds are in it). A removal or a new title alone writes nothing.
 */
export function simpleEditQuote(
  edit: DeckEdit,
  units: string,
  tier: Tier = DEFAULT_TIER
): { usd: number; units: string } {
  const changed = new Set(edit.changes.filter((c) => kindOf(c) === "change").map((c) => c.slide))
    .size;
  const added = edit.changes.filter((c) => kindOf(c) === "add").length;
  const pages = changed + added;
  return { usd: pages ? estimateSimpleSlidesUsd(pages, tier) : 0, units };
}

/** A row as the deck keeps it. */
const rowFor = (r: Row) => ({
  title: r.title,
  settled: r.settled,
  sources: [...r.sources],
  ...(r.message ? { message: r.message } : {}),
});

const traceOf = (tally: Tally, model: string) =>
  tally.timings.map((x) => ({
    step: x.step,
    usd: x.usd,
    ms: x.ms,
    model: x.model ?? model,
    note: `${x.calls} calls${x.note ? `; ${x.note}` : ""}`,
  }));

/** Every change declined or came out the same: the deck as it is, nothing written, the card's line the reasons. */
function nothingChanged(
  edit: DeckEdit,
  bytes: Buffer,
  deck: SimpleDeck,
  why: string[],
  same: number[],
  limited: boolean,
  tally: Tally,
  notDone: { page: number; why: string }[] = []
): AgentResult {
  const w = editedLine();
  const parts = [
    ...shortDeclines(why),
    ...(same.length
      ? [
          fill(same.length === 1 ? w.same_one : w.same_many, {
            slides: listWords(same),
          }),
        ]
      : []),
  ];
  const line = fitLine(parts) || w.none;
  return {
    bytes,
    fileName: nameOf(deck.title),
    mime: SIMPLESLIDES_MIME,
    documentFormat: "simpleslides",
    units: unitsOf(deck),
    flags: [],
    summary: line,
    resultLine: line,
    outcome: {
      deck: "simpleslides",
      asked: null,
      edit: { changes: edit.changes, ...(edit.title ? { title: edit.title } : {}) },
      changed: [],
      same,
      added: [],
      removed: [],
      declined: why,
      ...(notDone.length ? { notDone } : {}),
      unchanged: true,
      timings: tally.timings,
    },
    trace: traceOf(tally, "slides"),
    replaces: {
      documentId: edit.fileId,
      line,
      unchanged: true,
      ...(limited ? { retry: true as const } : {}),
    },
  };
}

/**
 * A deck renamed (by hand, in the sidebar): its title on the cover and every page's marker, and in its kit, so the next
 * change reads it. No model call. Returns the deck to store and its new kit (null when the title is the same). `warn`
 * hears of a source mark that disagrees with its foot (deck.ts warnSourceFaults).
 */
export function retitledDeck(
  deck: SimpleDeck,
  kit: SlideKit,
  title: string,
  warn?: (fields: Record<string, unknown>, msg: string, level?: "info") => void
): { deck: SimpleDeck; kit: { sha: string; bytes: Buffer } } | null {
  const named = deckTitle(title);
  if (!named || named === deck.title) return null;
  const nextKit: SlideKit = { ...kit, input: { ...kit.input, title: named } };
  const file = kitBytes(nextKit);
  const drawn = warnSourceFaults(
    rebuildDeck({ ...deck, title: named, kit: { sha: file.sha } }, nextKit),
    warn
  ).deck;
  return { deck: drawn, kit: file };
}

/**
 * The analyst renamed a simpleslides deck in the sidebar: the stored deck takes the new title too (its cover and every
 * page's marker), as a new version ("edit", copy:slides.SIMPLE_CHANGE renamed), with its kit beside it. A deck made
 * before editing, or one whose kit is missing, keeps its pages as they are (the name still changes): "skipped". A save
 * that lost a race to another change (StaleDeck) changes nothing: "stale", and the caller may read the row again.
 */
export async function renameStoredDeck(
  fastify: FastifyInstance,
  input: {
    /** The documents row as the caller read it (under their RLS), the name already changed. */
    doc: {
      id: string;
      workspaceId: string;
      format: string;
      storagePath: string | null;
      sizeBytes: number;
      version: number;
      uploadedBy: string | null;
      updatedBy?: string | null;
      updatedAt?: Date | null;
    };
    title: string;
    userId: string;
  }
): Promise<"saved" | "skipped" | "stale"> {
  const { doc } = input;
  if (doc.format !== "simpleslides") return "skipped";
  const deck = await readDeckAt(doc.storagePath);
  if (!deck || deck.v !== 2 || !simpleDeckEditable(deck)) return "skipped";
  const kit = await readDeckKit(doc.workspaceId, doc.id, deck).catch(() => null);
  if (!kit) return "skipped";
  const next = retitledDeck(deck, kit, input.title, (fields, msg, level) =>
    fastify.log[level ?? "warn"]({ ...fields, documentId: doc.id }, msg)
  );
  if (!next) return "skipped";
  const at = kitPath(doc.workspaceId, doc.id, next.kit.sha);
  if (!at) return "skipped";
  await putFile(at, next.kit.bytes, "application/json");
  try {
    await saveDeck(fastify, {
      documentId: doc.id,
      workspaceId: doc.workspaceId,
      expect: doc.version,
      before: doc,
      deck: next.deck,
      reason: "edit",
      note: fill(simpleChangeLines().renamed, { title: next.deck.title }).slice(0, 200),
      userId: input.userId,
      // The document's name is the cover's title as cleaned, in the same save.
      title: next.deck.title,
    });
    return "saved";
  } catch (err) {
    if (err instanceof StaleDeck) return "stale";
    throw err;
  }
}
