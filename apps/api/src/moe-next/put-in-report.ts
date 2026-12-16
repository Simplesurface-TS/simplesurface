/**
 * Moe's `put_in_report` tool (#96): Moe puts things into the chat's report, the way the buttons under
 * an answer do. Two shapes:
 *
 *   answer   an answer of the chat ("previous", "2 back", "this"), added where it fits ("Add to report");
 *   content  what Moe writes now (a TOC, an outline, a part, a paragraph), through the same filing path, so every
 *            figure must carry a citation id Moe was shown; code checks it. A contents list with no figure becomes
 *            the report's planned parts, "To come" under each (filing/engine.ts fileContents), with no model call.
 *
 * With no report yet, one is made then and there. Whether to file is Moe's call under its brief (only when the
 * analyst asks, in any words, or asks for a file made from the simpledoc); no word test refuses it (11 Nov). Undo under
 * the filed line is the net, and every filing is on the Bench's record with the ask words the message held.
 *
 * The chat shell binds the tool to its thread (routes/moe/put-in-report.ts); this module holds the spec, what the
 * arguments ask for, the content made ready for filing, and the one line the tool gives back.
 */
import { markdownToDoc } from "@simplesurface/simpledoc";
import {
  asksTheAnalyst,
  normUrl,
  type Filing,
  type FilingEntry,
  type IncomingSourceInput,
} from "@simplesurface/shared";
import { sameValue, type Figure, type SourceFigures } from "@simplesurface/shared/figures";
import { cleanCitations } from "./cite.js";
import { figuresInUnits, ledgerOfText } from "./figures-ledger.js";
import { calcResults, passagesOf, resolveCitation, type EvidenceStore } from "./evidence.js";
import type { ToolSpec } from "./llm.js";
import { specTexts, withSpecTexts } from "./spec-text.js";
import { defineTable, defineText, derive, fill } from "../moe-content/store.js";
import { figuresIn, mapUnits, sourceable, tidyAfterMarkers } from "./update/guards.js";
import {
  cut,
  leftOutNote,
  removalOf,
  removedText,
  tableName,
  type LeftOut,
} from "./filing/leave-out.js";
import { calcBacking } from "./filing/figure-check.js";
import { passageLinks } from "./filing/self-source.js";
import { sameLedger, sameText } from "./filing/same-document.js";
import { analystRates, workedOut } from "./filing/derived.js";
import {
  coveringCites,
  fingerprinted,
  markAt,
  markedFigures,
  restatedCites,
} from "./filing/covered.js";
import { citedIn, partsOf, shortTitle, textOf, type Material } from "./update/material.js";
import { contentsList, type ContentsEntry } from "./update/outline.js";
import type { ChartAsk, ChartKind } from "./filing/chart.js";
import { simpledocIdOf } from "../routes/moe/simpledoc-match.js";

export const PUT_IN_REPORT_SPEC: ToolSpec = {
  type: "function",
  function: {
    name: "put_in_report",
    description:
      'Put something into this chat\'s simpledoc. Use it when the analyst asks for that, in any words ("keep this", ' +
      '"save that brief"), or asks for a file that is made from the simpledoc, such as a DOCX: put the work in ' +
      "first, then offer the file in the same turn (for large work, once they agreed its storyline). Never on your own. Either name an answer of this chat (`answer`), or write what goes in here (`content`: " +
      "a contents list, an outline, a part, a paragraph) instead of in the chat. Give one of the two. Cite every " +
      "figure in `content` with your source ids, as in an answer: a sentence with a figure and no id is left out. A " +
      "contents list becomes the simpledoc's parts, each to be written; one the analyst gave goes in with their " +
      "headings word for word. To draw a chart from a table already in the " +
      "simpledoc, pass `chart` instead (nothing else is added). With no simpledoc yet, one is made, under your `title`. " +
      "When the work may not belong in the chat's simpledoc (or in the one open beside a chat that has none), say in " +
      "`which_simpledoc` whether it goes there or starts a new one. It says what " +
      "went where, and the line under your answer says what was left out; you need not repeat it. Never re-type it for them to paste.",
    parameters: {
      type: "object",
      properties: {
        answer: {
          type: "string",
          description:
            'Which answer: "previous" for your previous answer, "2 back" or "3 back" for older ones, or "this" for ' +
            'the answer you are writing now. "this" goes in once that answer is done, too late for a file offered ' +
            "in the same turn: for that, write it in `content`. When the analyst points at an answer already in the " +
            'chat ("add that", "keep this"), name it here: it goes in as they read it, with its sources and ' +
            'calculations, and only what the simpledoc lacks is added. Writing it again (in `content` or as "this") ' +
            "means researching it again: their time and money spent on something other than what they read.",
        },
        content: {
          type: "string",
          description:
            "Markdown you write now for the simpledoc, each figure cited with your source ids.",
        },
        title: {
          type: "string",
          description:
            'A short title for the work, a few words ("Vacuum pumps in Europe"), never the analyst\'s request or question: ' +
            "the simpledoc's when this starts one, else the new part's this content makes.",
        },
        which_simpledoc: {
          type: "string",
          enum: ["open", "new"],
          description:
            '"new": start a new simpledoc, titled for the work, for a new piece of work on another subject, even when ' +
            "this chat already has its own; the chat then files into the new one, and the earlier one stays as it is. " +
            '"open": with no simpledoc of its own, add to the one open beside the chat (the briefing marks it), for ' +
            "work on its subject. When you can't tell which the analyst means, ask them once " +
            '("add it to <simpledoc> or start a new simpledoc?") before you call. Leave it out to add to the ' +
            "chat's simpledoc. To add to another simpledoc of the workspace, name it in `simpledoc`.",
        },
        simpledoc: {
          type: "string",
          description:
            "A simpledoc of this workspace to put it into, by its document:// address from the briefing's files, when " +
            "the work belongs in one that is not this chat's (an earlier piece of work on the same subject). The chat " +
            "then files into it. A new simpledoc whose title is the same as one the workspace has goes into that one; " +
            "one whose title is close comes back with its address, for you to ask the analyst once.",
        },
        instead_of: {
          type: "string",
          description:
            'With which_simpledoc "new": the address of the simpledoc with a close or same title that the analyst ' +
            "chose not to use, after you asked. A new one is then made.",
        },
        part: {
          type: "string",
          description:
            "The simpledoc's part this content belongs to, by its name or number. Leave it out to add it where it fits.",
        },
        chart: {
          type: "object",
          description:
            "Chart a table that is already in the simpledoc, when the analyst asks for it. Code reads the table, so the " +
            "chart shows the table's own numbers; a table whose figures have no source is not charted, and the line " +
            "says why. Give this alone, without answer or content.",
          properties: {
            part: {
              type: "string",
              description:
                "The part the table is in, by name or number. Leave out for the newest table without a chart.",
            },
            table: {
              type: "string",
              description: "Words that name the table: its caption or a column heading.",
            },
            kind: { type: "string", enum: ["bar", "line", "pie"] },
            title: { type: "string", description: "The chart's title, when the analyst gave one." },
          },
        },
      },
    },
  },
};

/** The tool's words (prompt:put-in-report.SPEC), by path (spec-text.ts); its schema stays code. */
const PUT_SPEC_KEY = "prompt:put-in-report.SPEC";
const putTexts = defineTable(PUT_SPEC_KEY, specTexts(PUT_IN_REPORT_SPEC));
/** The spec as the turn's content scope words it. */
export const putInReportSpec = (): ToolSpec =>
  derive("put-in-report.SPEC", [PUT_SPEC_KEY], () => withSpecTexts(PUT_IN_REPORT_SPEC, putTexts()));

/**
 * Where a filing goes: Moe's call (`which_simpledoc`). "new" starts a new simpledoc for this chat (also when it has its
 * own: the chat then follows the new one); "open" adds to the one open beside a chat that has none. Null: Moe did not
 * say (the chat's own simpledoc, else asked back when one is open beside it).
 */
export type PutInto = "open" | "new" | null;

/** What the arguments ask for: this answer, an earlier one, content, or a line saying what is wrong with them. */
/**
 * F1: a simpledoc of the workspace Moe named (`simpledoc`, its id when the address reads as one, and the address as
 * given), and the one the analyst chose not to use (`instead_of`). Code checks the named one is the workspace's.
 */
export type PutNamed = {
  named: { id: string | null; raw: string } | null;
  insteadOf: string | null;
};

export type PutAsk =
  | ({ kind: "this"; title: string | null; into: PutInto } & PutNamed)
  | ({ kind: "answer"; back: number; title: string | null; into: PutInto } & PutNamed)
  | ({
      kind: "content";
      content: string;
      title: string | null;
      part: string | null;
      into: PutInto;
    } & PutNamed)
  | { kind: "chart"; ask: ChartAsk }
  | { kind: "wrong"; line: string };

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** `which_simpledoc` as Moe gave it: "open", "new", else null (left out, or a word that is neither). */
export function intoOf(args: Record<string, unknown>): PutInto {
  const v = str(args.which_simpledoc).toLowerCase();
  return v === "open" || v === "new" ? v : null;
}

const CHART_KINDS: readonly string[] = ["bar", "line", "pie"];

export function putAsk(args: Record<string, unknown>): PutAsk {
  const content = str(args.content);
  if (args.chart && (typeof args.chart === "object" || args.chart === true)) {
    if (content || str(args.answer))
      return {
        kind: "wrong",
        line: "Give either a chart, an answer or content, not more than one. Nothing was added.",
      };
    const c = (typeof args.chart === "object" ? args.chart : {}) as Record<string, unknown>;
    const kind = str(c.kind).toLowerCase();
    return {
      kind: "chart",
      ask: {
        part: str(c.part).slice(0, 200) || null,
        table: str(c.table).slice(0, 200) || null,
        kind: CHART_KINDS.includes(kind) ? (kind as ChartKind) : null,
        title: str(c.title).slice(0, 200) || null,
      },
    };
  }
  if (content && str(args.answer))
    return {
      kind: "wrong",
      line: "Give either an answer or content, not both. Nothing was added.",
    };
  const title = str(args.title).slice(0, 200) || null;
  const into = intoOf(args);
  const named = namedOf(args);
  if (content)
    return {
      kind: "content",
      content,
      title,
      part: str(args.part).slice(0, 200) || null,
      into,
      ...named,
    };
  const back = answerBack(args);
  if (back === null)
    return {
      kind: "wrong",
      line: 'Say which answer: "previous", "2 back", "3 back" or "this". Nothing was added.',
    };
  return back === "this"
    ? { kind: "this", title, into, ...named }
    : { kind: "answer", back, title, into, ...named };
}

/** `simpledoc` and `instead_of` as Moe gave them (F1). */
function namedOf(args: Record<string, unknown>): PutNamed {
  const raw = str(args.simpledoc).slice(0, 200);
  return {
    named: raw ? { id: simpledocIdOf(raw), raw } : null,
    insteadOf: simpledocIdOf(args.instead_of),
  };
}

/** "this" = the answer being written now; a number = that many answers back (1 = the previous one); null = unreadable. */
export function answerBack(args: Record<string, unknown>): "this" | number | null {
  const raw = typeof args.answer === "string" ? args.answer.trim().toLowerCase() : "";
  if (!raw || raw === "previous" || raw === "last") return 1;
  if (raw === "this" || raw === "this one" || raw === "current") return "this";
  const n = /^(\d{1,2})(?:\s*back)?$/.exec(raw);
  return n && Number(n[1]) >= 1 ? Number(n[1]) : null;
}

/**
 * The sequence number of the answer `back` answers before the turn's question (answers = assistant messages with
 * text, filing and state messages have none), or null when the chat has no such answer.
 */
export function earlierAnswerSeq(
  messages: { role: string; sequenceNum: number; text: string }[],
  questionSeq: number,
  back: number
): number | null {
  const answers = messages
    .filter((m) => m.role === "assistant" && m.text.trim() && m.sequenceNum < questionSeq)
    .map((m) => m.sequenceNum)
    .sort((a, b) => a - b);
  return answers[answers.length - back] ?? null;
}

/**
 * R2b (5 Dec walk): the answer an `answer` call named when code sent it back unfiled to ask the analyst first (the
 * `which`, `similar` and `new_not_asked` lines), and the question of the turn that asked (`askedAt`). Kept in the
 * chat's state (file-store.ts `heldAnswer`).
 */
export type HeldAnswer = { seq: number; askedAt: number };

/**
 * The answer an `answer` call files, given the one its back-count resolved to. In the turn right after the one that
 * asked the analyst where an answer goes, a call that reaches into that asking turn ("previous" now names Moe's own
 * question) files the answer the first call named: "call it again as it was" means that answer, whatever "previous"
 * now means, when the message it reaches is Moe's question (`asks`: asksBack, an assistant message of the asking
 * turn). A call that names an older answer or a real answer, any other turn, a chat whose asking turn was rolled
 * back, or a held answer no longer there: the resolved one, as it is.
 */
export function heldAnswerSeq(
  messages: readonly { role: string; sequenceNum: number; text: string; asks?: boolean }[],
  held: HeldAnswer | null | undefined,
  questionSeq: number,
  resolved: number | null
): number | null {
  if (!held || resolved === null || held.askedAt >= questionSeq || resolved <= held.askedAt)
    return resolved;
  const asked = messages.some((m) => m.role === "user" && m.sequenceNum === held.askedAt);
  const between = messages.some(
    (m) => m.role === "user" && m.sequenceNum > held.askedAt && m.sequenceNum < questionSeq
  );
  const there = messages.some(
    (m) => m.role === "assistant" && m.sequenceNum === held.seq && m.text.trim()
  );
  // Only Moe's question is passed over: a real answer in the asking turn (it cites or carries a figure) is what
  // "previous" means.
  const question = messages.some(
    (m) =>
      m.role === "assistant" &&
      m.sequenceNum === resolved &&
      m.sequenceNum > held.askedAt &&
      m.sequenceNum < questionSeq &&
      m.asks
  );
  return asked && !between && there && question ? held.seq : resolved;
}

/**
 * R2b guard: true when the message an `answer` call resolved to is Moe's own question, in the turn that asked the
 * analyst where an answer goes (the hold's `askedAt` turn: after it, before the next analyst message) and read as one
 * (`asks`: asksBack). Filed, the writer would have nothing to write from. Anywhere else a message that ends on a
 * question is an answer closing on an offer, and is filed as before (the writer's refusal is caught by
 * writerFoundNothing).
 */
export function asksInAskingTurn(
  messages: readonly { role: string; sequenceNum: number; asks?: boolean }[],
  held: HeldAnswer | null | undefined,
  seq: number
): boolean {
  if (!held || seq <= held.askedAt) return false;
  if (!messages.some((m) => m.role === "user" && m.sequenceNum === held.askedAt)) return false;
  if (
    messages.some((m) => m.role === "user" && m.sequenceNum > held.askedAt && m.sequenceNum < seq)
  )
    return false;
  return messages.some((m) => m.role === "assistant" && m.sequenceNum === seq && m.asks);
}

/**
 * R2b: a message read as Moe asking the analyst something, for a turn already known to have asked (heldAnswerSeq,
 * asksInAskingTurn): a sentence or line of it ends on a question with no citation (moe asksTheAnalyst), it cites no
 * source, ran no calculation and states no sourceable figure. Its length, a list (before or after the question) or how
 * much of it the question is do not matter: a real answer in that turn cites or carries figures. Read alone, an answer
 * closing on an offer, or one that asks a question and answers it, passes too, so it is never used outside the asking
 * turn.
 */
export function asksBack(m: {
  segments: readonly { type: string; text?: unknown; note?: unknown }[];
}): boolean {
  if (m.segments.some((s) => s.type === "cite" || s.type === "run_summary")) return false;
  const text = textOf(m).trim();
  return asksTheAnalyst(text) && !figuresIn(text).some(sourceable);
}

/* ───────────────────────── content Moe writes ───────────────────────── */

/** A citation marker as Moe writes it: "[S3]", "[S3.1, F2]", "[C1]". */
const MARKER = /\[\s*[SFCI]\d+(?:\.\d+)?(?:\s*,\s*[SFCI]\d+(?:\.\d+)?)*\s*\]/g;
const HAS_MARKER = new RegExp(MARKER.source);
/** Sources the report can list: a web page, an attached image, a workspace file (as the chat's chips). */
const LISTABLE = /^(https?|attachment|document):\/\//i;

/** Content Moe wrote, made ready for the filing path: its own material, numbered as an answer's is. */
export type PreparedContent = {
  material: Material;
  /** Sentences or table rows with a figure and no source id that resolves: each had its clause, sentence, cell or row left out. */
  dropped: string[];
  /** What was left out, by size (leave-out.ts), for the filed line. */
  leftOut: LeftOut[];
  /** With `filing`: table rows kept as written though their figure cites nothing, named in the filed line. */
  unchecked: LeftOut[];
};

/**
 * Content as the filing's material. A citation id that does not resolve is removed (cite.ts cleanCitations), and a
 * sentence or row that states a figure and cites nothing loses the figure's clause, or its sentence (a table row: the
 * cell, or the row), and the filed line says so (leave-out.ts). Each source cited gets a local number, `[n]`, as
 * in an answer; a calculation has no page to list, and its results back the figures that are them (`calcText`). The figure check reads what Moe was shown of
 * each source (its passages), so a figure the cited passages do not state is marked to check, as for an answer.
 *
 * A figure that needs no page is kept with no citation: a calculation's result or working, the analyst's own rate
 * where the text says it is theirs ("your 6% annual growth assumption", derived.ts analystRateOf, as the filing's
 * check reads it), and a figure worked out from a cited figure of the content at that rate (derived.ts; the filing's
 * check recomputes it). A sentence whose figures are restated from a cited sentence of the content, or that its line's
 * closing mark fingerprints (covered.ts), takes that citation and is checked as a cited one.
 *
 * `self`: the document the content goes into (its `document://` address). A simpledoc is never its own source: a
 * passage Moe read from it is cited by the sources that passage cites (its links), and by nothing when it cites none.
 */
export function prepareContent(
  content: string,
  ev: EvidenceStore,
  question: string | null,
  opts: {
    said?: readonly string[];
    /** The simpledoc the content goes into, and its text as the chat stored it when Moe read it in an earlier turn. */
    self?: string | null;
    selfText?: string | null;
    /**
     * Put into a simpledoc (put_in_report, T12): a table row whose figure cites nothing is kept as written and listed
     * in `unchecked`, never left out. Off for edit_simpledoc, whose check stays as it is.
     */
    filing?: boolean;
  } = {}
): PreparedContent {
  const cleaned = cleanCitations(content, ev).answer;
  const dropped: string[] = [];
  const leftOut: LeftOut[] = [];
  const unchecked: LeftOut[] = [];
  // The text's figures, read once (a table row is read with its table's header); each unit takes those inside it.
  const records = figuresInUnits(cleaned);
  // A figure that is a calculation Moe ran, or the working it ran from, has its source: the calculation.
  const calculated = calcBacking(
    cleaned,
    ev.figures.filter((f) => f.how === "calculate")
  );
  const analystSaid = [...(opts.said ?? []), ...(question ? [question] : [])];
  const rates = analystRates(analystSaid);
  // The line a unit stands on (a paragraph, a list item or a table row).
  const lineAt = (at: number) => {
    const start = cleaned.lastIndexOf("\n", at - 1) + 1;
    const end = cleaned.indexOf("\n", at);
    return cleaned.slice(start, end < 0 ? cleaned.length : end);
  };
  // What a forecast, a share or a sum may be worked out from: figures on a line that cites a source, or that a
  // calculation backs, and the same figures restated elsewhere in the content (each is checked again when filed).
  let bases: Figure[] | null = null;
  const basesOf = () =>
    (bases ??= records.filter((f) => HAS_MARKER.test(lineAt(f.at)) || calculated([f], false)[0]));
  const backedHere = (o: Figure) =>
    basesOf().some((b) => b === o || (b.unit === o.unit && sameValue(o, b)));
  const sources = citedSources(ev, opts.self ?? null, opts.selfText ?? null);
  // Each marker as written, by number, so the covered.ts readings can name it; and the ledgers it cites.
  const markers: string[] = [];
  const marksOf = (text: string): number[] =>
    [...text.matchAll(MARKER)].map((m) => {
      const i = markers.indexOf(m[0]);
      return i >= 0 ? i : markers.push(m[0]) - 1;
    });
  const ledgersOf = (i: number): SourceFigures[] =>
    markerIds(markers[i] ?? "").flatMap((id) => sources.of(id).map((x) => x.ledger));
  const marked = markedFigures(cleaned, records, marksOf);
  let header = "";
  let cursor = 0;
  const kept = mapUnits(cleaned, (unit, kind, row) => {
    const found = cleaned.indexOf(unit, cursor);
    if (found >= 0) cursor = found + unit.length;
    if (row?.header) {
      header = unit;
      return undefined;
    }
    if (HAS_MARKER.test(unit)) return undefined;
    const inUnit =
      found >= 0
        ? records.filter((f) => f.at >= found && f.end <= found + unit.length)
        : figuresInUnits(unit);
    const calcHits = calculated(inUnit, found >= 0);
    // What says a figure is the analyst's: its paragraph, or a row with its table's header.
    const context = kind === "prose" ? (found >= 0 ? lineAt(found) : unit) : `${unit} ${header}`;
    // A figure that needs no page of its own (derived.ts workedOut, the one rule of every check).
    const figures = inUnit.filter(
      (f, i) =>
        sourceable(f) &&
        !workedOut(f, {
          calc: calcHits[i],
          context,
          rates,
          bases: basesOf,
          beside: inUnit,
          backed: backedHere,
        })
    );
    if (!figures.length) return undefined;
    if (kind === "prose") {
      const carried = restatedCites(figures, marked);
      const covering =
        carried.length || found < 0
          ? carried
          : coveringCites(cleaned, found + unit.length, MARKER, marksOf);
      if (
        covering.length &&
        (carried.length || fingerprinted(figures, covering.flatMap(ledgersOf)))
      ) {
        const at = markAt(unit);
        return `${unit.slice(0, at)} ${covering.map((i) => markers[i]).join("")}${unit.slice(at)}`;
      }
    }
    const base = Math.max(found, 0);
    const removal = removalOf(
      unit,
      kind,
      figures.map((f) => ({ start: f.at - base, end: f.end - base }))
    );
    // A row or cell names its table, by its header, for the filed line (leave-out.ts leftOutNames).
    const table = kind === "row" && header ? tableName(header) : "";
    // T12's rule for a filed table (figure-check.ts `filing`): a row is never left out. It goes in as written and the
    // filed line names it, for the analyst to check (leave-out.ts keptNote).
    if (removal.level === "row" && opts.filing) {
      unchecked.push({ level: "row", text: unit.trim(), ...(table ? { table } : {}) });
      return undefined;
    }
    dropped.push(unit.trim());
    const part: LeftOut = {
      level: removal.level,
      text: removedText(unit, removal),
      ...(table ? { table } : {}),
    };
    for (let i = 0; i < removal.count; i++) leftOut.push(part);
    return removal.level === "sentence" || removal.level === "row" ? "" : cut(unit, removal.ranges);
  });
  const listed: IncomingSourceInput[] = [];
  const numberOf = new Map<string, number>();
  const sourceFigures: Record<number, SourceFigures> = {};
  const shown: string[] = [];
  const numbered = kept.replace(MARKER, (marker) => {
    const ns: number[] = [];
    for (const id of markerIds(marker)) {
      const hit = resolveCitation(ev, id);
      if (hit) shown.push(...hit.passages.map((p) => p.text));
      for (const s of sources.of(id)) {
        if (!numberOf.has(s.key)) {
          const n = listed.length + 1;
          numberOf.set(s.key, n);
          listed.push({ localN: n, title: s.title.slice(0, 1000), url: s.url });
          sourceFigures[n] = s.ledger;
        }
        const n = numberOf.get(s.key)!;
        if (!ns.includes(n)) ns.push(n);
      }
    }
    return ns.length ? `[${ns.sort((a, b) => a - b).join(", ")}]` : "";
  });
  const markdown = tidyAfterMarkers(numbered).trim();
  return {
    material: {
      answers: markdown
        ? [
            {
              id: "A1",
              seq: 0,
              question,
              markdown,
              sourceNs: citedIn(markdown),
              parts: partsOf("A1", markdown),
            },
          ]
        : [],
      sources: listed,
      // Content is no answer of the chat: it covers none of them.
      throughSeq: 0,
      reused: false,
      figureText: shown.join("\n\n"),
      sourceFigures,
      // A calculation has no page to list; its results back the figures that are them.
      calcText: calcResults(ev).join("\n"),
      // The same calculations as records, each with its expression: the working a model's inputs are backed by.
      calcRecords: ev.figures.filter((f) => f.how === "calculate"),
      // The analyst's words: a forecast in the content may be worked out at the rate they gave.
      ...(analystSaid.length ? { said: analystSaid } : {}),
    },
    dropped,
    leftOut,
    unchecked,
  };
}

/** The ids of a marker as Moe wrote it: "[S3.1, F2]" → ["S3.1", "F2"]. */
const markerIds = (marker: string): string[] =>
  marker
    .slice(1, -1)
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);

/** A source a citation id stands for in the simpledoc: its list entry, and the ledger its figures are checked in. */
type ListedSource = { key: string; title: string; url: string; ledger: SourceFigures };

/**
 * The sources each citation id of the content stands for in the simpledoc: the page, image or workspace file it cites
 * (a calculation has none to list). A passage of `self`, the simpledoc being written to, stands for the sources it
 * links to, each checked against the page itself when Moe read it, else against what Moe read of the simpledoc; for none when
 * it links to none: a simpledoc is never its own source (staging 12 Nov, thread 152cf6dd: a table filed into a
 * simpledoc cited that simpledoc as its source [2]).
 */
function citedSources(
  ev: EvidenceStore,
  self: string | null,
  selfText: string | null
): { of: (id: string) => ListedSource[] } {
  const ledgerOfSource = (id: string): SourceFigures => {
    const s = ev.sources.find((x) => x.id === id);
    // What the check looks up is the source's ledger in the store (its whole page when Moe read it, in the state the
    // read left it: full or cut; else what it was shown of it). A store without one is read from its passages.
    return (
      ev.ledger(id) ??
      ledgerOfText(
        passagesOf(ev, id)
          .map((p) => p.text)
          .join("\n\n"),
        id,
        s?.depth === "snippet" ? "search" : "excerpt"
      )
    );
  };
  const isSelf = (url: string) => !!self && normUrl(url) === normUrl(self);
  const samePage = (file: { id: string }) =>
    ev.sources.find(
      (w) =>
        w.kind === "web" &&
        !!w.url &&
        /^https?:\/\//i.test(w.url) &&
        (sameText(ev.pages[w.id]?.text, ev.pages[file.id]?.text) ||
          sameLedger(ev.ledger(w.id), ev.ledger(file.id)))
    );
  return {
    of: (id) => {
      const hit = resolveCitation(ev, id);
      if (!hit) return [];
      const s = hit.source;
      if (s.kind === "calc" || !s.url || !LISTABLE.test(s.url)) return [];
      if (!isSelf(s.url)) {
        // A workspace file that is a web page Moe read (the analyst uploaded the PDF it read online) is listed once,
        // as that page (filing/same-document.ts).
        const page = s.kind === "file" ? samePage(s) : undefined;
        const x = page ?? s;
        return [{ key: x.id, title: x.title || x.url!, url: x.url!, ledger: ledgerOfSource(x.id) }];
      }
      // Read in the simpledoc's text as Moe read it (this turn's page, else the chat's stored copy): a passage carried
      // over from an earlier turn is clipped, often mid-link.
      const whole = ev.pages[s.id]?.text ?? selfText;
      const urls = [...new Set(hit.passages.flatMap((p) => passageLinks(p.text, whole, isSelf)))];
      return urls.map((url) => {
        const read = ev.sources.find((x) => x.url && normUrl(x.url) === normUrl(url));
        return {
          key: read?.id ?? `url:${normUrl(url)}`,
          title: read?.title || url,
          url,
          // The page itself when Moe read it, else what Moe read of the simpledoc, which states it with that citation.
          ledger: ledgerOfSource(read?.id ?? s.id),
        };
      });
    },
  };
}

/** The content as a contents list (headings and lists only, no figure), else null: prose is filed as prose. */
export function contentsOf(
  content: string
): { title: string | null; entries: ContentsEntry[] } | null {
  const list = contentsList(markdownToDoc(content));
  if (!list || list.entries.length < 2) return null;
  if (list.entries.some((e) => figuresIn(e.title).some(sourceable))) return null;
  return list;
}

// --- content/quickwins: a new simpledoc's name when Moe gave none and the work has no heading (R10, 18 Nov). ---
const UNTITLED = defineText("copy:put-in-report.UNTITLED", "Untitled simpledoc");

/** The first heading of markdown, its links, marks and citations out; null when it has none. */
function firstHeading(markdown: string): string | null {
  for (const line of markdown.split("\n")) {
    const h = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line)?.[1];
    const t = h ? shortTitle(h) : "";
    if (t) return t;
  }
  return null;
}

/**
 * A new simpledoc's title, by a plain rule: the one Moe gave, else the work's own heading (a contents list's title,
 * else the first heading of what is filed), else "Untitled simpledoc". Never a sentence of the chat (R10, 18 Nov: an
 * answer's first line, cut mid-word, named a simpledoc) and never the analyst's message (11 Nov).
 */
export function newSimpledocTitle(input: {
  title?: string | null;
  contentTitle?: string | null;
  markdown: string;
}): string {
  const given = (input.title ?? "").trim() || (input.contentTitle ?? "").trim();
  return (given && shortTitle(given)) || firstHeading(input.markdown) || UNTITLED();
}

/** A new simpledoc's title for content Moe wrote (newSimpledocTitle). */
export function reportTitle(input: {
  title: string | null;
  contentTitle: string | null;
  content: string;
}): string {
  return newSimpledocTitle({
    title: input.title,
    contentTitle: input.contentTitle,
    markdown: input.content,
  });
}

/** What was left out of content, in the analyst's words and Moe's ("" when nothing was). */
export function droppedLine(left: readonly LeftOut[]): string {
  const note = leftOutNote(left);
  return note ? ` ${note}` : "";
}

/* ───────────────────────── the line back ───────────────────────── */

// --- content/quickwins: the words of the line Moe hears back (prompt:put-in-report.PUT_LINE). Code picks the entry
// and fills it: `started` is the "started a new report" sentence or nothing, `not_filed` and `notes` are " …" or
// nothing. ---
const PUT_LINE = defineTable("prompt:put-in-report.PUT_LINE", {
  report: '"{{title}}"',
  no_report: "the simpledoc",
  started: "Started a new simpledoc, {{report}}.",
  question: "{{started}}{{text}} The line under that answer asks which to use.",
  off_plan: "{{started}}{{text}} The line under that answer offers to add it as a part.",
  filed: "{{started}}Filed in {{report}}: {{changes}}.{{not_filed}}{{notes}}",
  not_added: "{{started}}{{text}}.{{notes}}",
  not_filed: "{{started}}{{text}}{{notes}}",
  nothing_new: "Nothing was added: that answer has nothing new for the simpledoc.",
});

/** "part 3 · Market size"; "the simpledoc" and "a new part" as they are. */
const partWords = (where: string) =>
  /^(the simpledoc|the document|the report|a new part)$/.test(where) ? where : `part ${where}`;

/**
 * One entry with the kind of change named, as the engine wrote it: a new part, what was added to a part (a table, a
 * paragraph: FilingEntry.holds), a planned part written, a figure replaced.
 */
export function entryWords(e: FilingEntry): string {
  switch (e.kind) {
    case "new_part": {
      const head = e.where === "a new part" ? "a new part" : `new part ${e.where}`;
      return `${head}${e.empty ? " (nothing yet)" : e.holds ? ` with ${e.holds}` : ""}`;
    }
    case "added_to_part":
      return `${e.empty ? "headings" : (e.holds ?? "text")} added to ${partWords(e.where)}${
        e.repeated
          ? ` (${e.repeated === 1 ? "1 line" : `${e.repeated} lines`} the part already had left out)`
          : ""
      }`;
    case "filled_planned_part":
      return `planned ${partWords(e.where)} written${e.holds ? ` with ${e.holds}` : ""} in place of "To come"`;
    case "figure_updated":
      return `a figure replaced in ${partWords(e.where)}${e.what ? ` (${e.what})` : ""}`;
    // An edit of the simpledoc (edit_simpledoc) says itself in its own line; this is its entry alone.
    case "rewrote":
      return `${e.what} rewritten in ${e.where}`;
    case "removed":
      return `${e.what} removed`;
    case "moved":
      return `${e.what} moved`;
  }
}

/** The entries in one phrase; new parts with nothing in them yet (a contents list) named together. */
function changesWords(entries: FilingEntry[]): string {
  const bare = entries.filter((e) => e.kind === "new_part" && e.empty);
  const rest = entries.filter((e) => !bare.includes(e)).map(entryWords);
  if (bare.length > 1)
    rest.unshift(
      `${bare.length} new parts with nothing in them yet: ${bare.map((e) => e.where).join(", ")}`
    );
  else if (bare.length) rest.unshift(entryWords(bare[0]!));
  return rest.join("; ");
}

/**
 * What happened, in one plain line Moe can relay ('Filed in "…": a table added to part 3 · Market size.'), each change
 * named by its kind so Moe's words match what was written. The filed line under the answer says the same with Show
 * and Undo.
 */
export function putLine(filing: Filing): string {
  const w = PUT_LINE();
  const report = filing.documentTitle
    ? fill(w.report, { title: filing.documentTitle })
    : w.no_report;
  const started = filing.createdReport ? `${fill(w.started, { report })} ` : "";
  if (filing.question && filing.question.answer === null)
    return fill(w.question, { started, text: filing.question.text });
  if (filing.offPlan && filing.offPlan.answer === null)
    return fill(w.off_plan, { started, text: filing.offPlan.text });
  const notes = filing.notes?.length ? ` ${filing.notes.join(" ")}` : "";
  if (filing.entries.length)
    return fill(w.filed, {
      started,
      report,
      changes: changesWords(filing.entries),
      not_filed: filing.notFiled ? ` ${filing.notFiled}` : "",
      notes,
    });
  if (filing.notAdded) return fill(w.not_added, { started, text: filing.notAdded.text, notes });
  return fill(w.not_filed, { started, text: filing.notFiled ?? w.nothing_new, notes });
}
