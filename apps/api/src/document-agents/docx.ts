/**
 * Word: the report as a .docx (LEAD-CONTRACT.md §4). The Word writer (moe-next/writers/docx.ts) wrapped as a
 * DocumentAgent: no model runs, so it is free and takes seconds. The whole report goes in, "To come" parts too: the
 * file is the report as written. The one check: every citation number in the text has its entry in Sources. The
 * figure check's notes are left out of the file, silently (CEO, 22 Oct: no card line about removed figures).
 */
import { citationNumbersIn } from "@simplesurface/simpledoc";
import { writeDocx } from "../moe-next/writers/docx.js";
import { defineNumber } from "../moe-content/store.js";
import { briefingOf } from "./briefing.js";
import { shapeBrief, type Brief } from "./brief.js";
import { pagesOf } from "./brief-pages.js";
import { estimateBriefUsd, writeBrief } from "./brief-model.js";
import { leaveOutUnsourced } from "./unsourced.js";
import { AgentError, type Briefing, type DocumentAgent, type SpendStep } from "./types.js";

const n = (x: number) => x.toLocaleString("en-US");

/** Words a simpledoc needs before a DOCX file is offered (a simpledoc with words). */
const minWords = defineNumber("setting:docx.min_words", 1);

function unitsOf(b: Pick<Briefing, "parts" | "words">): string {
  return `${n(b.parts.length)} part${b.parts.length === 1 ? "" : "s"}, ${n(b.words)} words`;
}

/**
 * What the card says the file will be (3.5.19: the card reads on the first try): a brief of a length says that
 * length, summary first and Sources last, before what it is made from; a DOCX of the whole simpledoc, its size.
 */
function cardUnits(
  b: Pick<Briefing, "parts" | "words">,
  hints?: { words?: number; pages?: number }
): string {
  const length = hints?.pages
    ? `${n(hints.pages)}-page brief`
    : hints?.words
      ? `Brief of about ${n(hints.words)} words`
      : null;
  if (!length) return unitsOf(b);
  return `${length.charAt(0).toUpperCase()}${length.slice(1)}, summary first, from ${n(b.parts.length)} part${b.parts.length === 1 ? "" : "s"}`;
}

/** "2 citations have no entry in Sources: [7] and [9]." — or nothing when every citation resolves. */
export function unresolvedCitations(b: Pick<Briefing, "parts" | "sources">): string | null {
  const known = new Set(b.sources.map((s) => s.n));
  const cited = new Set<number>();
  for (const p of b.parts) for (const c of citationNumbersIn(p.markdown)) cited.add(c);
  const missing = [...cited].filter((c) => !known.has(c)).sort((a, z) => a - z);
  if (!missing.length) return null;
  const list = missing.map((c) => `[${c}]`);
  const named = list.length === 1 ? list[0] : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;
  return missing.length === 1
    ? `1 citation has no entry in Sources: ${named}.`
    : `${missing.length} citations have no entry in Sources: ${named}.`;
}

/**
 * The brief shaped from the simpledoc's own sentences (brief.ts shapeBrief), cut further while it fills more pages than
 * were asked (3.5.19), each try a tenth shorter. One that still runs over says so: a flag, never a silent miss.
 */
export function fitPages(
  b: Briefing,
  words: number | null,
  pages: number | null,
  opts: { summary?: boolean } = {}
): Brief {
  let brief = shapeBrief(b, words, opts);
  if (!pages || words === null) return brief;
  let target = words;
  for (let i = 0; i < 8 && pagesOf(brief.markdown) > pages && target > 60; i++) {
    target = Math.round(target * 0.9);
    brief = shapeBrief(b, target, opts);
  }
  const filled = pagesOf(brief.markdown);
  if (filled > pages)
    brief = {
      ...brief,
      notes: [
        ...brief.notes,
        `It may run past the ${pages} page${pages === 1 ? "" : "s"} asked (about ${filled}): its ${b.parts.filter((p) => p.hasMaterial).length} parts, the Summary and the Sources need the room.`,
      ],
    };
  return brief;
}

export const docxAgent: DocumentAgent = {
  format: "docx",
  noun: "DOCX file",
  steps: ["Reading the simpledoc", "Writing the DOCX file"],
  get minWords() {
    return minWords();
  },
  skipsEmptyParts: false,
  // A Word file of the whole report costs nothing; a brief of a length is written by a model (about a cent).
  quote: (snapshot, hints, tier) => ({
    usd: hints?.words ? estimateBriefUsd(tier) : 0,
    units: cardUnits(briefingOf(snapshot, { skipEmptyParts: false }), hints),
  }),
  questions: () => [],
  async make(briefing, answers, deps) {
    const started = Date.now();
    deps.onStep(0);
    const flags = [unresolvedCitations(briefing)].filter((f): f is string => !!f);
    deps.signal.throwIfAborted();
    deps.onStep(1);
    // A figure the report marks as having no source goes with its sentence or table row, silently (CEO, 22 Oct).
    const clean = {
      ...briefing,
      parts: briefing.parts.map((p) => ({
        ...p,
        markdown: leaveOutUnsourced(p.markdown).markdown,
      })),
    };
    // The file is a brief of the report: a Summary first, no "To come", about the length asked, Sources last. With a
    // length, a model writes it (checked by code); without one, or when the model's brief misses, the report's own
    // sentences are shaped to fit.
    const asked = Number(answers.words) >= 50 ? Number(answers.words) : null;
    // Asked in pages (3.5.19): the pages are the length, checked on the file's own page (brief-pages.ts).
    const pages = asked !== null && Number(answers.pages) >= 1 ? Number(answers.pages) : null;
    const trace: SpendStep[] = [];
    let brief = null as Brief | null;
    if (asked !== null) {
      const t0 = Date.now();
      const tried = await writeBrief(clean, asked, deps, pages);
      if (tried.usd > 0 || tried.brief)
        trace.push({
          step: tried.brief
            ? "Writing the brief"
            : "Writing the brief (shaped from the simpledoc instead)",
          usd: tried.usd,
          ms: Date.now() - t0,
          model: tried.model,
        });
      brief = tried.brief;
    }
    brief ??= fitPages(clean, asked, pages, { summary: answers.summary === "1" });
    flags.push(...brief.notes);
    const made = await writeDocx({
      title: briefing.title,
      markdown: brief.markdown,
      readImage: deps.readImage,
    });
    if (!made.ok) throw new AgentError(made.reason);
    if (made.note) flags.push(made.note);
    const units = unitsOf(briefing);
    return {
      bytes: Buffer.from(made.bytes),
      fileName: made.fileName,
      mime: made.mimeType,
      units,
      flags,
      summary: `A DOCX file of the simpledoc: ${units}.`,
      trace: [...trace, { step: "DOCX writer", usd: 0, ms: Date.now() - started }],
    };
  },
};
