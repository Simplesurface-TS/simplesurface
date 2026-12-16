// Turns an answer into claims with citations, and checks what code can check exactly:
// - a citation id must exist in the evidence store (otherwise it is removed — never shown as a chip);
// - every figure in a cited claim must appear in the passages it cites (or in a cited calculation), unless it is a rate
//   the analyst wrote, stated as theirs: no source states it.
import { resolveCitation, type EvidenceStore } from "./evidence.js";
import { backs, readFigures, type Figure, type ReadFigure } from "./numbers.js";
import { tidyAfterMarkers } from "./update/guards.js";
import { claimSpan, SPAN_CHARS, writtenIn } from "./claim-span.js";
import { defineNumber } from "../moe-content/store.js";
import { analystRateOf, analystRates } from "./filing/derived.js";

export type Verdict = "supported" | "partial" | "unsupported" | "unchecked";
export type Claim = {
  i: number;
  /** The claim as written, citation markers included. */
  raw: string;
  /** Plain text without markers, for display in checks. */
  text: string;
  cites: string[];
  /** Figures that do not appear in any cited passage. */
  missingNumbers: string[];
  /** A figure with no citation at all. */
  uncitedNumbers: string[];
  verdict?: Verdict;
  reason?: string;
  /** What the checker says the claim is about (the entity, at most 6 words) and the period it states; compared by code. */
  about?: string;
  period?: string;
  /** True when the claim was rewritten after a failed check. */
  revised?: boolean;
};

const ID = "[SFCI]\\d+(?:\\.\\d+)?";
const MARKER = new RegExp(`\\[(\\s*${ID}(?:\\s*[,;]\\s*${ID})*\\s*)\\]`, "g");
const WHOLE_MARKER = new RegExp(`^${MARKER.source}$`);
const markerIds = (s: string) =>
  [...s.matchAll(MARKER)].flatMap((m) => m[1].split(/[,;]/).map((x) => x.trim()));
const stripMarkers = (s: string) => tidyAfterMarkers(s.replace(MARKER, "")).trim();

/** "[S11–S16]", "[S3.1-S3.4]": a range of ids, written once; its ends share a letter (and a page). */
const ID_RANGE = /\[\s*([SFCI])(\d+)(?:\.(\d+))?\s*(?:[–—-]|to)\s*\1?(\d+)(?:\.(\d+))?\s*\]/g;
/** The most ids a range stands for; a longer one is not a range Moe meant. */
const MAX_RANGE = 30;
const maxRange = defineNumber("setting:cite.max_range", MAX_RANGE);

/** A range written out as the list it stands for: "[S11–S13]" → "[S11, S12, S13]". Left as is when it is not one. */
export function expandRanges(text: string): string {
  const max = maxRange();
  return text.replace(
    ID_RANGE,
    (whole, kind: string, a: string, aSub?: string, b?: string, bSub?: string) => {
      const ids: string[] = [];
      if (aSub !== undefined && bSub !== undefined && (b === a || b === undefined)) {
        // "S3.1–S3.4": passages of one source.
        for (let k = Number(aSub); k <= Number(bSub) && ids.length <= max; k++)
          ids.push(`${kind}${a}.${k}`);
      } else if (aSub === undefined && bSub === undefined && b !== undefined) {
        for (let k = Number(a); k <= Number(b) && ids.length <= max; k++) ids.push(`${kind}${k}`);
      }
      return ids.length && ids.length <= max ? `[${ids.join(", ")}]` : whole;
    }
  );
}

/** Whatever still looks like an internal citation tag once the known ones are resolved ("[S11–S16]", "[S3 S4]"). */
const LEFTOVER = new RegExp(
  `\\[\\s*${ID}(?:[\\s,;–—-]+(?:and\\s+|to\\s+)?(?:${ID}|\\d+(?:\\.\\d+)?))*\\s*\\]`,
  "g"
);

/** "[C-model]", "[S-inputs]": an id's letter, a hyphen and a word, in brackets. "C-suite" outside brackets stays. */
const MADE_UP_TAG = /\s*\[\s*[SFCIBE]-[A-Za-z][\w.-]{0,30}\s*\]/g;

/**
 * Removes ids that do not resolve; returns the cleaned answer and what was dropped. A range ("[S11–S16]") counts as
 * its list; any tag that is still not a citation afterwards is removed cleanly, so no internal tag reaches the chat.
 */
export function cleanCitations(
  answer: string,
  ev: EvidenceStore
): { answer: string; dropped: string[] } {
  const dropped: string[] = [];
  // Some models write 【S3.1】 or (S3.1); normalise the common variants first.
  let a = answer
    .replace(/【([^】]+)】/g, "[$1]")
    .replace(new RegExp(`\\((\\s*${ID}(?:\\s*[,;]\\s*${ID})*\\s*)\\)`, "g"), "[$1]");
  a = expandRanges(a);
  a = a.replace(MARKER, (_m, inner: string) => {
    const ids = inner
      .split(/[,;]/)
      .map((x) => x.trim())
      .filter(Boolean);
    const ok = [...new Set(ids.filter((id) => resolveCitation(ev, id)))];
    dropped.push(...ids.filter((id) => !ok.includes(id)));
    return ok.length ? `[${ok.join(", ")}]` : "";
  });
  a = a.replace(LEFTOVER, (m) => {
    if (WHOLE_MARKER.test(m)) return m;
    dropped.push(m);
    return "";
  });
  // A made-up tag in the citation style, a letter, a hyphen and a word ("[C-model]", walk 18 Nov r3): never a citation.
  a = a.replace(MADE_UP_TAG, (m) => {
    dropped.push(m.trim());
    return "";
  });
  return { answer: tidyAfterMarkers(a), dropped };
}

// ---------------------------------------------------------------- figures
// A claim's figures are read by the shared reader (./numbers.ts: Indian and Western grouping, lakh and crore, signs,
// pp and x); what they are compared with are the records of the cited passages in the evidence store
// (`ev.figures`, made when the passage was shown), never a re-reading of the prose.

/** The text with its citation markers blanked (same length), so no id reads as a number. */
export const unmarked = (s: string) => s.replace(MARKER, (m) => " ".repeat(m.length));

/** The figures a claim states. */
export const figuresOf = (claim: string): ReadFigure[] => readFigures(unmarked(claim));

/**
 * The records behind a citation id: a passage id ("S3.2") gives the figures of that passage, a source id ("S3") those
 * of its shown passages, a calculation ("C2") its result, its converted and percent forms and the numbers its
 * expression holds. A passage the store holds no record for is read on the spot.
 */
function recordsFor(ev: EvidenceStore, ids: string[]): (Figure | ReadFigure)[] {
  const out: (Figure | ReadFigure)[] = [];
  for (const id of ids) {
    const hit = resolveCitation(ev, id);
    if (!hit) continue;
    if (hit.source.kind === "calc") {
      out.push(...ev.figures.filter((f) => f.id === id || f.id.startsWith(`${id}:`)));
      // The numbers the calculation was worked from are as good as its result (a rate the analyst typed).
      for (const p of hit.passages) out.push(...readFigures(p.text, { every: true }));
      continue;
    }
    for (const p of hit.passages) {
      const own = ev.figures.filter((f) => f.passage === p.id);
      out.push(...(own.length ? own : readFigures(p.text, { every: true })));
    }
  }
  return out;
}

/** The records (never re-read prose) of the passages and calculations a claim cites. */
export function citedRecords(ev: EvidenceStore, ids: string[]): Figure[] {
  const out: Figure[] = [];
  for (const id of ids) {
    const hit = resolveCitation(ev, id);
    if (!hit) continue;
    if (hit.source.kind === "calc") {
      out.push(...ev.figures.filter((f) => f.id === id || f.id.startsWith(`${id}:`)));
      continue;
    }
    for (const p of hit.passages) out.push(...ev.figures.filter((f) => f.passage === p.id));
  }
  return out;
}

/**
 * The texts a claim's figures are looked for in, beside the records: each cited passage as written, and, where the
 * passage's page holds more of the claim's figures than the passage does, the span of that page the checker reads
 * (claim-span.ts). A calculation has its records only.
 */
function citedTexts(
  ev: EvidenceStore,
  ids: string[],
  claimText: string
): { passages: string[]; spans: string[] } {
  const passages: string[] = [];
  const spans: string[] = [];
  for (const id of ids) {
    const hit = resolveCitation(ev, id);
    if (!hit || hit.source.kind === "calc") continue;
    for (const p of hit.passages) {
      passages.push(p.text);
      const span = claimSpan(ev, p.id, claimText, SPAN_CHARS);
      if (span && !spans.includes(span.text)) spans.push(span.text);
    }
  }
  return { passages, spans };
}

/**
 * The claim's figures that nothing cited backs, as written: no record of the cited passages, and no figure of the
 * span of their page the checker reads, backs it, and its digits are not written in either. The last is the figure as
 * the page prints it, grouping aside: "176 771" for "176,771", which the shared reader (rightly) does not read as one
 * number.
 */
function missingFigures(
  claimText: string,
  records: (Figure | ReadFigure)[],
  cited: { passages: string[]; spans: string[] } = { passages: [], spans: [] }
): ReadFigure[] {
  const fromSpans = cited.spans.flatMap((t) => readFigures(t, { every: true }));
  const texts = [...cited.passages, ...cited.spans];
  return figuresOf(claimText).filter(
    (f) =>
      !records.some((s) => backs(f, s)) &&
      !fromSpans.some((s) => backs(f, s)) &&
      !writtenIn(f, texts)
  );
}

// ---------------------------------------------------------------- claims

/**
 * What a citation mark covers, for the claim check: the sentences that state a figure, from the mark before it (or the
 * start of its paragraph, list item or table row) up to itself. So a sentence with a figure and no mark of its own is
 * checked against the first mark after it on its line, and against none when its line has no mark after it: a mark
 * never reaches back across a line break or past the mark before it. Moe writes a paragraph, an item or a row as one
 * line. A sentence with no figure is never covered. Marks written side by side ("[S1][S2]", "[S1], [S2]") are one
 * mark. Returns that mark as written, the whole run (`marks` matched from `from` to the line's end), or null.
 *
 * This decides only what the judge reads against which passages. It never makes a sentence material for a slide or a
 * simpledoc: those keep a sentence only on its own mark (deck-material.ts citedOnly, filing/figure-check.ts).
 */
export function coveringMark(text: string, from: number, marks: RegExp): string | null {
  const end = text.indexOf("\n", from);
  const rest = text.slice(from, end < 0 ? text.length : end);
  const one = new RegExp(marks.source, marks.flags.replace("g", ""));
  const first = one.exec(rest);
  if (!first) return null;
  // The marks right after it, with nothing but spaces, commas or semicolons between, belong to the same run.
  const next = new RegExp(`^[\\s,;]*(?:${marks.source})`, marks.flags.replace("g", ""));
  let stop = first.index + first[0].length;
  for (let m = next.exec(rest.slice(stop)); m; m = next.exec(rest.slice(stop))) stop += m[0].length;
  return rest.slice(first.index, stop);
}

/** Sentences of one line. Citation markers are set aside first (their ids contain dots), and a marker written after
 *  the full stop stays with the sentence before it. Decimals and common abbreviations do not end a sentence. */
function sentences(line: string): string[] {
  const saved: string[] = [];
  const prot = line.replace(MARKER, (m) => `${saved.push(m) - 1}`);
  const out: string[] = [];
  let start = 0;
  // eslint-disable-next-line no-control-regex -- control characters 0x01 and 0x02 wrap citation markers set aside while splitting
  for (const m of prot.matchAll(/[.!?]+["')\]]*(?:\s*\d+)*\s+(?=[A-Z0-9"“(*])/g)) {
    const before = prot.slice(start, m.index!);
    if (/\b(?:e\.g|i\.e|vs|Rs|Inc|Ltd|Co|approx|No|Mr|Ms|Dr|St|U\.S)$/i.test(before)) continue;
    const end = m.index! + m[0].length;
    out.push(prot.slice(start, end).trim());
    start = end;
  }
  if (prot.slice(start).trim()) out.push(prot.slice(start).trim());
  // eslint-disable-next-line no-control-regex -- control characters 0x01 and 0x02 wrap citation markers set aside while splitting
  return out.map((s) => s.replace(/(\d+)/g, (_, k) => saved[+k]));
}

/**
 * Splits an answer into checkable units: sentences of prose, list items, and table rows. Headings are skipped. A
 * sentence that states a figure and carries no mark takes the ids of the mark that covers it (coveringMark), so its
 * figures are checked against what that mark cites. A sentence with no figure is left as written: it is never sent to
 * the check or the rewrite for a mark it does not carry.
 */
function units(answer: string): { raw: string; covered: string[] }[] {
  const out: { raw: string; covered: string[] }[] = [];
  const lines = answer.split("\n").map((l) => l.trim());
  const isRule = (l?: string) => !!l && /^\|?\s*:?-{3,}/.test(l);
  lines.forEach((l, k) => {
    if (!l || /^#{1,6}\s/.test(l) || isRule(l)) return;
    // A table's header row names columns; it states nothing to check.
    if (l.startsWith("|")) {
      if (!isRule(lines[k + 1])) out.push({ raw: l, covered: [] });
      return;
    }
    let at = 0;
    for (const raw of sentences(l)) {
      const found = l.indexOf(raw, at);
      if (found >= 0) at = found + raw.length;
      const mark =
        found >= 0 && !markerIds(raw).length && figuresOf(raw).length
          ? coveringMark(l, at, MARKER)
          : null;
      out.push({ raw, covered: mark ? markerIds(mark) : [] });
    }
  });
  return out;
}

/**
 * The answer's claims. A unit that is only citation marks states nothing: it is no claim, so it is never checked,
 * counted or labelled.
 *
 * `said` is the analyst's own messages in this chat (their words only: never Moe's answers or a passage they quoted).
 * A growth rate they wrote there ("at 6% growth"), stated in a claim that says it is theirs or a projection ("your 6%
 * annual growth", "a 6% growth assumption"), is theirs: no source states it, so it is neither missing from the
 * passages the claim cites nor a figure that wants a citation. The rule is the filing's (filing/derived.ts
 * analystRateOf): one rule for what the analyst gave, wherever Moe's figures are checked. R4, staging 12 Nov, run
 * a066a444: "…with your 6% annual growth assumption applied through 2029[F1.8]" was judged supported, then marked
 * partial here for "6%". A claim that states the same per cent as a source's fact ("revenue grew 6% in 2024") says
 * nothing of it being theirs: it is checked against its passages as any figure is (an analyst who asks "did it grow
 * 6%?" gets no pass for a 6% the source does not state).
 */
export function extractClaims(
  answer: string,
  ev: EvidenceStore,
  said: readonly string[] = []
): Claim[] {
  const rates = analystRates(said);
  const raws = (figs: ReadFigure[], claim: string) =>
    figs.filter((f) => !rates.length || !analystRateOf(f, claim, rates)).map((f) => f.raw);
  return units(answer)
    .map((u) => ({ ...u, text: stripMarkers(u.raw.replace(/^[-*]\s+|^\d+\.\s+/, "")) }))
    .filter((u) => /[\p{L}\p{N}]/u.test(u.text))
    .map(({ raw, covered, text }, i) => {
      const cites = [...new Set([...markerIds(raw), ...covered])];
      const records = cites.length ? recordsFor(ev, cites) : [];
      return {
        i,
        raw,
        text,
        cites,
        missingNumbers: cites.length
          ? raws(missingFigures(raw, records, citedTexts(ev, cites, text)), text)
          : [],
        uncitedNumbers: cites.length ? [] : raws(figuresOf(raw), text),
      };
    });
}
