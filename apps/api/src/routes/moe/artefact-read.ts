/**
 * C2, Moe reads its own artefacts: a card (a file offer) or a file job of this chat, by the `offer://<id>` or
 * `job://<id>` address the briefing and the history give it (moe-next/tools.ts read). Read from its `file_jobs` row
 * under RLS, in this workspace and this chat only: any other id reads as not found, without saying whose it is.
 *
 * What comes back is Moe's own record, written by code: never a citable source, no read budget, no cost. The line
 * templates are Bench words (prompt:read.ARTEFACT); the statuses, titles, rows, flags, counts and addresses are code's.
 *
 * The card's facts are read here once (`cardFacts`) for both the read and the briefing's open-card line
 * (routes/moe/briefing.ts openOfferLine), so the two never disagree.
 */
import { and, eq } from "drizzle-orm";
import { addedPages } from "@simplesurface/shared";
import type { Database } from "../../db/index.js";
import { fileJobs } from "../../db/schema.js";
import { withRLS } from "../../db/with-rls.js";
import { briefingLine, type FileOutcome } from "../../file-maker/outcome.js";
import { designCheckLines, designCheckSummary } from "../../slide-maker/design-check.js";
import { documentIdOf, documentUrl, jobUrl, offerUrl } from "../../moe-next/evidence.js";
import type { ReadArtefact } from "../../moe-next/tools.js";
import type { BriefingCard } from "../../moe-next/briefing.js";
import { kindWord } from "../../moe-next/briefing.js";
import { defineTable, fill } from "../../moe-content/store.js";
import { analystTitles, cardEdited, keptRows, type CardKept } from "../../lib/card-kept.js";
import { nothingNamedFlag, type OutlineIn } from "../../document-agents/deck-material.js";
import { maxSlides } from "../../document-agents/pptx.js";
import { simpleslidesOn } from "../../simpleslides/switch.js";
import type { RunPersistContext } from "./persistence.js";
import { lookShown, signOffFor, type FileOfferRecord } from "../../lib/file-jobs.js";
import { DEFAULT_LOOK } from "../../simpleslides/bench/looks.js";
import { offeredLook } from "../../simpleslides/look-pick.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ADDRESS = /^\s*["'“‘]?(offer|job):\/\/([^\s"'”’/?#]*)/i;

/** What a card holds, as code reads it from the offer's row. */
export type CardFacts = Omit<BriefingCard, "rows" | "edited" | "reader"> & {
  /** A new deck's rows in full: each row's "From: …" label as the card shows it; `typed`: a title the analyst wrote. */
  rows?: { title: string; from: string; flag?: string | null; typed?: true }[];
  /** Who reads it (the card's reader field). */
  reader?: string | null;
  /** 28 Nov: the reader is the analyst's (set on this card or an earlier one): it stays. */
  readerTheirs?: true;
  /** The card's own note (the outline cut at the ceiling, Moe's assumptions). */
  note?: string | null;
  /** The count or change line the card shows ("7 slides", "slide 2 changed"). */
  units?: string | null;
  /** A change card's deck. */
  deck?: string | null;
  /**
   * A new deck's card the analyst changed (S6: their edits are saved as they make them): its rows above are as they
   * left them, and their deck title and one sentence when they changed those.
   */
  edited?: { title?: string; thesis?: string };
  /**
   * Looks (S4), a new simpleslides deck's card: the look it is drawn in (lib/file-jobs.ts lookShown), whose it is (the
   * analyst's pick, the workspace's default: Moe never changes either without asking), and a look of Moe's the card
   * shows as a suggestion. Absent while it is classic by default with nothing suggested (nothing to say).
   */
  look?: { id: string; name: string; by: "analyst" | "workspace" | null; suggested?: string };
};

const KINDS = new Set(["change", "add", "remove", "move"]);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/**
 * A new deck's most slides as its card counts them (FileOffer.deckMax): the ceiling on the HTML deck path, where a long
 * deck's maker adds pages; null on the older .pptx path, which adds none.
 */
export const deckMaxNow = (): number | null => (simpleslidesOn() ? maxSlides() : null);

/**
 * The card's facts from its stored detail (lib/file-jobs.ts createChatSlidesOffer, createDeckEditOffer), its pages
 * counted under `deckMax` (deckMaxNow).
 */
export function cardFacts(detail: unknown, deckMax: number | null = deckMaxNow()): CardFacts {
  const d = (detail ?? {}) as {
    outline?:
      | {
          id?: unknown;
          title?: unknown;
          from?: OutlineIn["from"];
          fromLabel?: unknown;
          flag?: unknown;
          typed?: unknown;
          section?: unknown;
        }[]
      | null;
    /** The analyst's saved edits to a new deck's card (lib/card-kept.ts): the rows are read as they left them. */
    kept?: CardKept | null;
    title?: unknown;
    hints?: {
      reader?: unknown;
      readerPicked?: unknown;
      thesis?: unknown;
      thesisPicked?: unknown;
      firstOutline?: unknown;
      sectionsAsked?: unknown;
      edit?: {
        fileId?: unknown;
        title?: unknown;
        changes?: unknown;
        slide?: unknown;
        change?: unknown;
      } | null;
    } | null;
    blocked?: { text?: unknown } | null;
    signOff?: { capUsd?: unknown; slides?: unknown } | null;
    note?: unknown;
    /** A deck asked past the ceiling (FileOffer.limit): said as part of the card's note, as the card was offered. */
    limit?: { text?: unknown } | null;
    units?: unknown;
  };
  const out: CardFacts = {};
  // The analyst removed rows: the count stored with the offer is no longer the card's (its rows say how many there are).
  let recounted = false;
  if (Array.isArray(d.outline) && d.outline.length) {
    // Moe's rows as the analyst left them: kept, in their order, with their titles (the card, Start and this read agree).
    // A first outline (before research): a row that names nothing is research still to do, and Moe's view says so on
    // it. On a researched card the same row is a slide in words, made from its title: nothing waits on it.
    const first = d.hints?.firstOutline === true;
    const stored = d.outline.map((r) => ({
      id: str(r.id) ?? "",
      title: str(r.title) ?? "",
      from: str(r.fromLabel) ?? "",
      flag: str(r.flag) ?? (first ? nothingNamedFlag(r.from) : null),
      ...(r.typed === true ? { typed: true as const } : {}),
      ...(str(r.section) ? { section: str(r.section)! } : {}),
    }));
    const kept = d.kept ?? undefined;
    // 28 Nov: the titles the analyst wrote themselves (on this card, or carried to it as theirs).
    const theirs = analystTitles(stored, kept?.outline);
    const shown = keptRows(stored, kept?.outline);
    // Walk 5 Dec: a new HTML deck's pages its maker adds, as the card counts and numbers them (deck-split.ts).
    const added = d.hints?.edit
      ? null
      : addedPages(shown, deckMax, d.hints?.sectionsAsked === true);
    if (added) out.added = added;
    out.rows = shown.map((r) => ({
      title: r.title,
      from: r.from,
      ...(r.flag ? { flag: r.flag } : {}),
      ...(theirs.has(r.title.replace(/\s+/g, " ").trim()) ? { typed: true as const } : {}),
    }));
    recounted = out.rows.length !== stored.length;
    const own = { title: str(d.title), thesis: str(d.hints?.thesis), reader: str(d.hints?.reader) };
    if (kept && cardEdited(stored, kept, own))
      out.edited = {
        ...(kept.title && kept.title !== own.title ? { title: kept.title } : {}),
        ...(kept.thesis && kept.thesis !== own.thesis ? { thesis: kept.thesis } : {}),
      };
  }
  const edit = d.hints?.edit;
  if (edit) {
    // A one-slide change stored in the older shape ({slide, change}) reads as one change.
    const raw = Array.isArray(edit.changes)
      ? (edit.changes as Record<string, unknown>[])
      : edit.slide !== undefined
        ? [{ slide: edit.slide, change: edit.change }]
        : [];
    out.changes = raw.flatMap((c) => {
      const slide = Number(c.slide);
      if (!Number.isInteger(slide)) return [];
      const kind = typeof c.kind === "string" && KINDS.has(c.kind) ? c.kind : "change";
      // A new slide, or a change, read from what it names (C3b): its From label and, when it waits, why.
      const from = kind === "remove" || kind === "move" ? null : str(c.fromLabel);
      const to = Number(c.to);
      return [
        {
          kind: kind as "change" | "add" | "remove" | "move",
          slide,
          ...(kind === "move" && Number.isInteger(to) ? { to } : {}),
          words: str(c.headline) ?? str(c.change) ?? "",
          ...(from ? { from, ...(str(c.flag) ? { flag: str(c.flag) } : {}) } : {}),
        },
      ];
    });
    if (str(edit.title)) out.newTitle = str(edit.title);
    if (str(edit.fileId)) out.deck = documentIdOf(str(edit.fileId)!);
  }
  // The reader as the card shows it: the analyst's change on the card (3.5.5), else Moe's; whose it is (28 Nov).
  const reader = str(d.kept?.reader) ?? str(d.hints?.reader);
  if (reader) out.reader = reader;
  if (reader && Array.isArray(d.outline) && (str(d.kept?.reader) || d.hints?.readerPicked === true))
    out.readerTheirs = true;
  // The one sentence, when it is the analyst's (changed on this card, or carried to it as theirs).
  const thesis = str(d.kept?.thesis) ?? str(d.hints?.thesis);
  if (
    thesis &&
    Array.isArray(d.outline) &&
    ((str(d.kept?.thesis) && str(d.kept?.thesis) !== str(d.hints?.thesis)) ||
      d.hints?.thesisPicked === true)
  )
    out.thesisTheirs = thesis;
  if (str(d.blocked?.text)) out.blocked = str(d.blocked?.text);
  const cap = Number(d.signOff?.capUsd);
  const slides = Number(d.signOff?.slides);
  if (cap > 0 && slides > 0) out.signOff = { capUsd: cap, slides };
  const note = [str(d.limit?.text), str(d.note)].filter(Boolean).join(" ");
  if (note) out.note = note;
  if (str(d.units) && !recounted) out.units = str(d.units);
  const look = lookFacts(detail);
  if (look) out.look = look;
  return out;
}

/**
 * The card's look as CardFacts says it (see CardFacts.look); null when there is nothing to say. A card only carries a
 * look's choice while the HTML deck path is on (make_file keeps Moe's look, the card saves one, the workspace's default
 * is read, only then), so a deck made the older way, always classic, says nothing.
 */
function lookFacts(detail: unknown): CardFacts["look"] | null {
  const d = (detail ?? {}) as FileOfferRecord["detail"];
  if (!Array.isArray(d.outline) || !d.outline.length || d.hints?.edit) return null;
  const id = lookShown({ detail: d });
  const kept = offeredLook(d.kept?.look)?.id ?? null;
  const by =
    kept === id || (d.hints?.lookPicked && offeredLook(d.hints.look)?.id === id)
      ? ("analyst" as const)
      : !kept && !offeredLook(d.hints?.look) && offeredLook(d.defaultLook)?.id === id
        ? ("workspace" as const)
        : null;
  const suggested = offeredLook(d.hints?.lookSuggested);
  const shownSuggested = suggested && suggested.id !== id && !kept ? suggested : null;
  if (id === DEFAULT_LOOK && !by && !shownSuggested) return null;
  return {
    id,
    name: offeredLook(id)?.name ?? id,
    by,
    ...(shownSuggested ? { suggested: shownSuggested.name } : {}),
  };
}

/**
 * What the design check found on a deck job (C6), from the job's stored outcome (`detail.outcome.designCheck`), in C6's
 * own words (slide-maker/design-check.ts): `line` is the one line the briefing's job line and the read open with ("Design
 * check: 5 found, 3 fixed on slides 2, 4, 6; 2 left: slides 4, 7."), `findings` what the read lists after it (the pages
 * the fix round changed, each finding left with its suggested fix). A job from before C6 has neither.
 */
export function designCheckFor(detail: unknown): { line: string | null; findings: string[] } {
  const outcome = (detail as { outcome?: unknown } | null | undefined)?.outcome;
  const line = designCheckSummary(outcome);
  return line
    ? { line, findings: designCheckLines(outcome).slice(1) }
    : { line: null, findings: [] };
}

/** The read's words (Bench content, prompt:read.ARTEFACT). The values are code's. */
export const ARTEFACT_WORDS = {
  not_found:
    "No card or file job of this chat has that address. Use an offer:// or job:// address from the briefing.",
  card_head: "Card {{address}} ({{status}}): {{kind}} {{title}}.",
  card_deck: "It changes the deck {{address}}.",
  card_reader: "For: {{reader}}.",
  card_units: "On the card: {{units}}.",
  // Walk 5 Dec: a long deck's pages the maker adds (deck-split.ts) are in the card's count.
  card_added:
    "The card's {{count}} slides include {{added}} that the slide maker adds (slides {{pages}}); the slides below are numbered as the deck numbers them.",
  card_rows: "Its slides (slide 1 is the cover):",
  card_row: "{{slide}} · {{title}} · {{from}}",
  card_row_flagged: "{{slide}} · {{title}} · {{from}} · waiting: {{flag}}",
  card_changes: "Its changes (slide 1 is the cover):",
  change: "change slide {{slide}}: {{words}}",
  add: "add a slide after slide {{slide}}: {{words}}",
  add_from: "add a slide after slide {{slide}}: {{words}} · {{from}}",
  add_flagged: "add a slide after slide {{slide}}: {{words}} · {{from}} · waiting: {{flag}}",
  change_from: "change slide {{slide}}: {{words}} · {{from}}",
  change_flagged: "change slide {{slide}}: {{words}} · {{from}} · waiting: {{flag}}",
  remove: "remove slide {{slide}}",
  move: "move slide {{slide}} to place {{to}}",
  new_title: "a new title: {{title}}",
  card_note: "Note on the card: {{note}}",
  card_blocked: "Make is held back: {{reason}}",
  card_sign_off: "Make waits for the analyst to sign off a cap of {{cap}} for {{slides}} slides.",
  card_edited: "The analyst changed this card: its slides above are as they left them.",
  // Looks (S4): the look the card shows, whose it is, and Moe's suggestion on it.
  card_look: "Drawn in the style {{look}}.",
  card_look_analyst: "Drawn in the style {{look}}, the analyst's pick: only they change it.",
  card_look_workspace:
    "Drawn in the style {{look}}, the workspace's default: change it only when the analyst asks.",
  card_look_suggested:
    "Your style {{suggested}} shows on the card as a suggestion they can accept.",
  card_edited_title: "Their title for the deck: {{title}}.",
  card_edited_thesis: "Their one sentence: {{thesis}}.",
  // 28 Nov: what on the card is the analyst's own, kept word for word on every card.
  card_reader_theirs:
    "For: {{reader}}, the analyst's own reader: it stays on every card; if they ask in the chat for another, tell them to change it on the card.",
  card_typed:
    "The analyst wrote the titles of slides {{slides}} themselves: keep them word for word on every card, unless they ask you in the chat to change one. Where a slide's sources state another figure than theirs, the deck shows the sources' figure, and the made deck's card says so: never say the deck keeps their title as written.",
  status_open: "open, not started",
  status_started: "started",
  status_replaced: "replaced by a newer card",
  status_declined: "declined",
  job_head: "File job {{address}} ({{status}}): {{kind}} {{title}}.",
  job_running: "being made now",
  job_done: "made",
  job_failed: "not made",
  job_stopped: "stopped",
  job_from: "Started from the card {{address}}.",
  job_file: "The file: {{address}}.",
  job_units: "It holds {{units}}.",
  job_outcome: "What the checks found: {{line}}",
  job_ended: "Why it ended: {{note}}",
  job_edited: "What changed: {{line}}",
  job_unchanged: "Nothing changed: {{line}}",
  job_earlier: "The version before the change is kept (version {{version}}).",
  // chat-copy-1: what the slide writer said it could not do, in its own words (the card may say it more plainly).
  job_not_done:
    "What the slide writer said it could not do, in its own words: {{items}}. Say it to the analyst in their words, never these, with what a slide change can do instead.",
  job_not_done_item: "slide {{slide}}: {{why}}",
  job_cost: "It cost {{cost}}.",
  job_cost_free: "It cost {{cost}} at our prices, not charged.",
};
const words = defineTable("prompt:read.ARTEFACT", ARTEFACT_WORDS);

/** A file_jobs row as the read loads it. */
export type ArtefactRow = {
  id: string;
  kind: string;
  format: string;
  status: string;
  detail: unknown;
  offerId: string | null;
  resultDocumentId: string | null;
};

const money = (usd: number) => `$${usd.toFixed(2)}`;
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const title = (s: string | null) => `"${oneLine(s ?? "").replace(/"/g, "'") || "Untitled"}"`;

/** A card, every row and change, as plain text (its pages counted under `deckMax`, deckMaxNow). */
export function cardText(row: ArtefactRow, deckMax: number | null = deckMaxNow()): string {
  const w = words();
  const d = (row.detail ?? {}) as { documentTitle?: unknown };
  const c = cardFacts(row.detail, deckMax);
  const status =
    {
      open: w.status_open,
      started: w.status_started,
      replaced: w.status_replaced,
      declined: w.status_declined,
    }[row.status] ?? row.status;
  const lines = [
    fill(w.card_head, {
      address: offerUrl(row.id),
      status,
      kind: kindWord("jobs", row.format),
      title: title(str(d.documentTitle)),
    }),
  ];
  if (c.deck) lines.push(fill(w.card_deck, { address: documentUrl(c.deck) }));
  if (c.reader)
    lines.push(
      fill(c.readerTheirs ? w.card_reader_theirs : w.card_reader, { reader: oneLine(c.reader) })
    );
  if (c.units) lines.push(fill(w.card_units, { units: oneLine(c.units) }));
  const slide = (i: number) => String(c.added?.rows[i] ?? i + 2);
  if (c.added)
    lines.push(
      fill(w.card_added, {
        count: String(c.added.total),
        added: c.added.what,
        pages: c.added.pages.join(", "),
      })
    );
  if (c.rows?.length) {
    lines.push(w.card_rows);
    c.rows.forEach((r, i) =>
      lines.push(
        fill(r.flag ? w.card_row_flagged : w.card_row, {
          slide: slide(i),
          title: title(r.title),
          from: oneLine(r.from),
          flag: oneLine(r.flag ?? ""),
        })
      )
    );
  }
  if (c.changes?.length || c.newTitle) {
    lines.push(w.card_changes);
    for (const x of c.changes ?? []) {
      const at = { slide: String(x.slide), to: String(x.to ?? ""), words: title(x.words) };
      lines.push(
        `- ${
          x.kind !== "remove" && x.kind !== "move" && x.from
            ? fill(
                x.kind === "add"
                  ? x.flag
                    ? w.add_flagged
                    : w.add_from
                  : x.flag
                    ? w.change_flagged
                    : w.change_from,
                {
                  ...at,
                  from: oneLine(x.from),
                  flag: oneLine(x.flag ?? ""),
                }
              )
            : fill(w[x.kind], at)
        }`
      );
    }
    if (c.newTitle) lines.push(`- ${fill(w.new_title, { title: title(c.newTitle) })}`);
  }
  const typed = (c.rows ?? []).flatMap((r, i) => (r.typed ? [slide(i)] : []));
  if (typed.length) lines.push(fill(w.card_typed, { slides: typed.join(", ") }));
  if (c.edited) {
    lines.push(w.card_edited);
    if (c.edited.title) lines.push(fill(w.card_edited_title, { title: title(c.edited.title) }));
    if (c.edited.thesis) lines.push(fill(w.card_edited_thesis, { thesis: title(c.edited.thesis) }));
  }
  if (c.look) {
    const at = { look: `${c.look.name} (${c.look.id})` };
    lines.push(
      fill(
        c.look.by === "analyst"
          ? w.card_look_analyst
          : c.look.by === "workspace"
            ? w.card_look_workspace
            : w.card_look,
        at
      )
    );
    if (c.look.suggested) lines.push(fill(w.card_look_suggested, { suggested: c.look.suggested }));
  }
  if (c.note) lines.push(fill(w.card_note, { note: oneLine(c.note) }));
  if (c.blocked) lines.push(fill(w.card_blocked, { reason: oneLine(c.blocked) }));
  // Every deck's card carries its cap now (live 23 Nov): Make waits on it only for a deck of SIGN_OFF_SLIDES or more.
  if (c.signOff && signOffFor(c.signOff.slides))
    lines.push(
      fill(w.card_sign_off, { cap: money(c.signOff.capUsd), slides: String(c.signOff.slides) })
    );
  return lines.join("\n");
}

/** A change job's `outcome.notDone` (simpleslides/change.ts), as stored; anything else reads as none. */
function notDoneOf(detail: unknown): { page: number; why: string }[] {
  const raw = (detail as { outcome?: { notDone?: unknown } } | null | undefined)?.outcome?.notDone;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (n): n is { page: number; why: string } =>
        !!n &&
        Number.isInteger((n as { page?: unknown }).page) &&
        typeof (n as { why?: unknown }).why === "string" &&
        !!(n as { why: string }).why.trim()
    )
    .slice(0, 10);
}

/** A file job: how it ended, what it made, what changed, what it cost, and the design check (C6). */
export function jobText(row: ArtefactRow): string {
  const w = words();
  const d = (row.detail ?? {}) as {
    title?: unknown;
    units?: unknown;
    result?: FileOutcome | null;
    resultLine?: unknown;
    endedNote?: unknown;
    voiceLine?: unknown;
    edited?: { line?: unknown; earlier?: unknown; unchanged?: unknown } | null;
    costUsd?: unknown;
    charged?: unknown;
  };
  // A change whose every part was declined made nothing (its line says why): "not made", as the briefing says it.
  const unchanged = row.status === "done" && d.edited?.unchanged === true;
  const status = unchanged
    ? w.job_failed
    : ({ running: w.job_running, done: w.job_done, failed: w.job_failed, stopped: w.job_stopped }[
        row.status
      ] ?? w.job_failed);
  const lines = [
    fill(w.job_head, {
      address: jobUrl(row.id),
      status,
      kind: kindWord("jobs", row.format),
      title: title(str(d.title)),
    }),
  ];
  if (row.offerId) lines.push(fill(w.job_from, { address: offerUrl(row.offerId) }));
  if (row.resultDocumentId)
    lines.push(fill(w.job_file, { address: documentUrl(row.resultDocumentId) }));
  if (str(d.units) && row.status === "done")
    lines.push(fill(w.job_units, { units: oneLine(str(d.units)!) }));
  const outcome = d.result ? briefingLine(d.result) : str(d.resultLine);
  if (outcome && row.status !== "running")
    lines.push(fill(w.job_outcome, { line: oneLine(outcome) }));
  const ended = str(d.voiceLine) ?? str(d.endedNote);
  if (ended && (row.status === "failed" || row.status === "stopped"))
    lines.push(fill(w.job_ended, { note: oneLine(ended) }));
  if (str(d.edited?.line))
    lines.push(
      fill(unchanged ? w.job_unchanged : w.job_edited, { line: oneLine(str(d.edited?.line)!) })
    );
  const notDone = notDoneOf(row.detail);
  if (notDone.length)
    lines.push(
      fill(w.job_not_done, {
        items: notDone
          .map((n) => fill(w.job_not_done_item, { slide: String(n.page), why: oneLine(n.why) }))
          .join("; "),
      })
    );
  const earlier = Number(d.edited?.earlier);
  if (d.edited && Number.isInteger(earlier) && earlier > 0)
    lines.push(fill(w.job_earlier, { version: String(earlier) }));
  const cost = Number(d.costUsd);
  if (Number.isFinite(cost) && cost > 0)
    lines.push(fill(d.charged === false ? w.job_cost_free : w.job_cost, { cost: money(cost) }));
  const design = designCheckFor(row.detail);
  if (design.line) lines.push(design.line);
  for (const f of design.findings) lines.push(`- ${oneLine(f)}`);
  return lines.join("\n");
}

/** The artefact's kind and id an address names, "bad" for an offer:// or job:// that names no id, null for anything else. */
export function artefactRef(ref: string): { kind: "offer" | "job"; id: string } | "bad" | null {
  const m = ADDRESS.exec(ref);
  if (!m) return null;
  const id = m[2] ?? "";
  return UUID.test(id) ? { kind: m[1]!.toLowerCase() as "offer" | "job", id } : "bad";
}

/**
 * The read tool's reader for this chat's cards and jobs. `load` reads one row of this workspace and this chat, by kind
 * and id (dbArtefact below); any other reads as not found.
 */
export function artefactReader(
  load: (kind: "offer" | "job", id: string) => Promise<ArtefactRow | null>,
  onError?: (err: unknown, ref: string) => void
): ReadArtefact {
  return async (ref) => {
    const at = artefactRef(ref);
    if (at === null) return null;
    if (at === "bad") return words().not_found;
    let row: ArtefactRow | null = null;
    try {
      row = await load(at.kind, at.id);
    } catch (err) {
      onError?.(err, ref);
    }
    if (!row) return words().not_found;
    return at.kind === "offer" ? cardText(row) : jobText(row);
  };
}

/** One card or job row, as the user can see it (RLS), in this workspace and this chat only. */
export function dbArtefact(
  db: Database,
  ctx: RunPersistContext,
  scope: { workspaceId: string; threadId: string }
): (kind: "offer" | "job", id: string) => Promise<ArtefactRow | null> {
  return async (kind, id) => {
    const rows = await withRLS(db, ctx, (tx) =>
      tx
        .select({
          id: fileJobs.id,
          kind: fileJobs.kind,
          format: fileJobs.format,
          status: fileJobs.status,
          detail: fileJobs.detail,
          offerId: fileJobs.offerId,
          resultDocumentId: fileJobs.resultDocumentId,
        })
        .from(fileJobs)
        .where(
          and(
            eq(fileJobs.id, id),
            eq(fileJobs.kind, kind),
            eq(fileJobs.workspaceId, scope.workspaceId),
            eq(fileJobs.threadId, scope.threadId)
          )
        )
        .limit(1)
    );
    return rows[0] ?? null;
  };
}
