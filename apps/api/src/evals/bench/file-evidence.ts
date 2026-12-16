// What the bench reads out of a made file's bytes: the slide plan a PowerPoint carries (re-verified by code, no model)
// and the paragraphs and headings of a Word file. Pure over bytes, so load.ts reads the store and the grader (grade.ts)
// only ever sees this data.
import { strFromU8, unzipSync } from "fflate";
import { coverSubtitleOf } from "../../slide-maker/make.js";
import { planOf } from "../../slide-maker/plan-file.js";
import { readFacts } from "../../slide-maker/facts.js";
import { verifyFacts, labelFailures } from "../../slide-maker/claims.js";
import { consistencyFailures } from "../../slide-maker/checks.js";
import { deckMeasures, exhibitOf, type MeasuredJob } from "../../slide-maker/measures.js";
import type { PlanFile } from "../../slide-maker/types.js";
import type { DeckMeasures, MessageKind } from "@simplesurface/shared";
import { CHART_KINDS } from "@simplesurface/shared/design";
import { messageKindOf, mismatchedSlides, slideBlocks } from "../../slide-maker/message-blocks.js";

/** The failures code finds when it checks a stored slide plan again against its own facts. */
export type PlanVerdict = {
  /** verifyFacts: a figure's quote not in the source, period or unit not next to it, no label, no fact. */
  facts: string[];
  /** labelFailures: the label or period shown next to a figure is not its fact's own. */
  labels: string[];
  /** consistencyFailures: one thing with two values, two leaders, a summary figure no body slide shows. */
  consistency: string[];
};

/** A chart block of a stored slide plan and how much of it traces to a fact. */
export type ChartEvidence = {
  /** The page it is on (1 is the cover). */
  slide: number;
  type: string;
  title: string;
  /** Numbers the block draws (a ref, or a calc over refs). 0 for a chart drawn from a report table (`from_table`). */
  values: number;
  /** Of those, the ones whose refs are all in the plan's facts. */
  withFact: number;
  /** Every value has a fact; a chart drawn from a table counts when the table is named (the table's cells are the report's, cited there). */
  traced: boolean;
};

const CHART_TYPES = new Set<string>(CHART_KINDS);

/** The chart blocks of a plan with the traceability of their values; pure over the stored plan file. */
export function chartsOf(file: PlanFile): ChartEvidence[] {
  const known = readFacts(file.facts).figures;
  const out: ChartEvidence[] = [];
  const first = file.plan.cover === false ? 1 : 2;
  const isObj = (v: unknown): v is Record<string, unknown> =>
    !!v && typeof v === "object" && !Array.isArray(v);
  file.plan.slides.forEach((s, i) => {
    const blocks = isObj(s.slide) && Array.isArray(s.slide.blocks) ? s.slide.blocks : [];
    for (const b of blocks) {
      if (!isObj(b) || typeof b.type !== "string" || !CHART_TYPES.has(b.type)) continue;
      let values = 0;
      let withFact = 0;
      const walk = (v: unknown): void => {
        if (Array.isArray(v)) return v.forEach(walk);
        if (!isObj(v)) return;
        if (typeof v.ref === "string" && Object.keys(v).length === 1) {
          values++;
          if (known.has(v.ref.replace(/^\{|\}$/g, "").trim())) withFact++;
          return;
        }
        if (typeof v.calc === "string" && Array.isArray(v.of)) {
          values++;
          if (
            v.of.every((r) => typeof r === "string" && known.has(r.replace(/^\{|\}$/g, "").trim()))
          )
            withFact++;
          return;
        }
        Object.values(v).forEach(walk);
      };
      walk(b);
      const fromTable = typeof b.from_table === "string" && b.from_table !== "";
      out.push({
        slide: i + first,
        type: b.type,
        title: typeof b.title === "string" ? b.title : "",
        values,
        withFact,
        traced: values === withFact && (values > 0 || fromTable),
      });
    }
  });
  return out;
}

/** One content slide as the titles judge reads it: where it sits, its headline, what it shows and how many figures it names. */
type DeckTitle = {
  /** The page it is on (1 is the cover). */
  page: number;
  section: string;
  /** The planned headline with each figure ref ({A1:n3}) shown as "[figure]". */
  headline: string;
  /** What the slide shows as its exhibit: chart, table, tiles or words. */
  exhibit: "chart" | "table" | "tiles" | "words";
  /** Figure refs written in the headline. */
  refs: number;
  /** The kind of point the plan declares for the slide; absent when none (the look judge's hint reads it). */
  message?: MessageKind;
  /** Set when the message and the drawn blocks disagree (`mismatchedSlides`, the one function); drawn = its block types. */
  mismatch?: { drawn: string[] };
};

/** What a deck says before and in its titles, from the plan in the file (the chat is not read). */
export type DeckTitles = {
  /** The cover's title and subtitle (the one sentence answer, else the question, as the renderer draws it); null when the plan has no cover. */
  cover: { title: string; subtitle: string | null } | null;
  /** Who reads the deck, in the analyst's words; null when none was given. */
  reader: string | null;
  /** The content slides' headlines, in order. */
  slides: DeckTitle[];
};

/** What a file's bytes gave the grader; every field is null when the bytes were not read or hold nothing of the kind. */
export type FileEvidence = {
  /** pptx: slides in the embedded plan, the cover included. */
  slides: number | null;
  /** pptx: the plan checked again; null when there is no plan to check. */
  planVerdict: PlanVerdict | null;
  /** pptx: the chart blocks of the embedded plan and how far their values trace to facts; null when there is no plan. */
  charts: ChartEvidence[] | null;
  /** pptx: what code measures about the deck (coverage, rhythm, sources...), frozen now; null when there is no plan. */
  measures: DeckMeasures | null;
  /** docx: the text, one paragraph per line. */
  docxText: string | null;
  /** docx: the text of every heading paragraph (the title excluded), in order. */
  docxHeadings: string[] | null;
  /** pptx: the cover and the headlines in order (the titles judge's input); null when there is no plan. */
  titles: DeckTitles | null;
  /** Why nothing was read: "the file is not in the store", "no slide plan in the file". Null when the bytes were read. */
  readNote: string | null;
};

export const NOT_READ: FileEvidence = {
  slides: null,
  planVerdict: null,
  charts: null,
  measures: null,
  docxText: null,
  docxHeadings: null,
  titles: null,
  readNote: null,
};

const FIGURE_REF = /\{[^{}\s:]+:n\d+\}/g;

/** The cover and the headlines of a stored plan, in order; pure over the plan file. */
export function titlesOf(file: PlanFile): DeckTitles {
  const { plan } = file;
  const first = plan.cover === false ? 1 : 2;
  const off = new Set(mismatchedSlides(plan.slides));
  return {
    cover: plan.cover === false ? null : { title: plan.title, subtitle: coverSubtitleOf(plan) },
    reader: plan.reader?.trim() ? plan.reader.trim() : null,
    slides: plan.slides.map((s, i) => {
      const headline = String(s.planned.headline ?? "");
      const blocks: string[] = Array.isArray(s.planned.blocks) ? s.planned.blocks : [];
      const message = messageKindOf(s.planned.message);
      return {
        page: i + first,
        section: s.section ?? "",
        headline: headline.replace(FIGURE_REF, "[figure]").replace(/\s+/g, " ").trim(),
        exhibit: exhibitOf(blocks),
        refs: headline.match(FIGURE_REF)?.length ?? 0,
        ...(message ? { message } : {}),
        ...(off.has(i) ? { mismatch: { drawn: slideBlocks(s.slide) } } : {}),
      };
    }),
  };
}

/** Slides in a plan, the cover included (the count the job's `made` also holds). */
export const slidesInPlan = (plan: PlanFile["plan"]): number =>
  plan.slides.length + (plan.cover === false ? 0 : 1);

/**
 * The stored plan checked again: every slide's facts, labels and the whole set's consistency, the way `editSlide`
 * re-verifies the other slides. Facts a slide declared count for the slides after it, as they did when it was made.
 */
export function planVerdictOf(file: PlanFile): PlanVerdict {
  const facts = readFacts(file.facts);
  for (const s of file.plan.slides)
    for (const d of verifyFacts(s.slide, facts).verified) facts.declared.set(d.ref, d);
  const out: PlanVerdict = { facts: [], labels: [], consistency: [] };
  // Pages count from the cover, as the file's own page numbers do.
  const first = file.plan.cover === false ? 1 : 2;
  file.plan.slides.forEach((s, i) => {
    for (const f of verifyFacts(s.slide, facts).failures)
      out.facts.push(`slide ${i + first}: ${f}`);
    for (const f of labelFailures(s.slide, facts)) out.labels.push(`slide ${i + first}: ${f}`);
  });
  const set = consistencyFailures(
    file.plan.slides.map((s, index) => ({ index, raw: s.slide, summary: s.summary })),
    facts
  );
  for (const [index, list] of [...set.entries()].sort((a, b) => a[0] - b[0]))
    for (const f of list) out.consistency.push(`slide ${index + first}: ${f}`);
  return out;
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};
const unescapeXml = (s: string): string =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1]!.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });

/** Every paragraph of a Word file's body, in order: its style name (null when none) and its text. */
export function docxParagraphs(bytes: Uint8Array): { style: string | null; text: string }[] {
  const parts = unzipSync(bytes, { filter: (f) => f.name === "word/document.xml" });
  const xml = parts["word/document.xml"];
  if (!xml) throw new Error("no word/document.xml");
  const doc = strFromU8(xml);
  const out: { style: string | null; text: string }[] = [];
  for (const m of doc.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)) {
    const p = m[0];
    const style = /<w:pStyle w:val="([^"]*)"/.exec(p)?.[1] ?? null;
    let text = "";
    for (const run of p.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br\/>/g))
      text += run[1] !== undefined ? unescapeXml(run[1]) : run[0] === "<w:tab/>" ? "\t" : " ";
    out.push({ style, text: text.replace(/\s+$/g, "") });
  }
  return out;
}

/** The deck's measures; a failure to measure leaves the rest of the evidence standing. */
function measuresOrNull(file: PlanFile, job?: MeasuredJob): DeckMeasures | null {
  try {
    return deckMeasures(file, job);
  } catch {
    return null;
  }
}

/** What the grader needs from a made file's bytes. Never throws: a file that cannot be read says why. */
export function evidenceOf(
  format: string,
  bytes: Buffer | Uint8Array | null,
  job?: MeasuredJob
): FileEvidence {
  if (!bytes) return { ...NOT_READ, readNote: "the file is not in the store" };
  try {
    if (format === "pptx") {
      const file = planOf(Buffer.from(bytes));
      if (!file)
        return {
          ...NOT_READ,
          readNote:
            "the file holds no slide plan (it was saved again by hand, or made before plans were kept)",
        };
      return {
        ...NOT_READ,
        titles: titlesOf(file),
        slides: slidesInPlan(file.plan),
        planVerdict: planVerdictOf(file),
        charts: chartsOf(file),
        measures: measuresOrNull(file, job),
      };
    }
    if (format === "docx") {
      const paras = docxParagraphs(bytes);
      return {
        ...NOT_READ,
        docxText: paras.map((p) => p.text).join("\n"),
        docxHeadings: paras
          .filter((p) => p.style !== null && /^Heading\d$/.test(p.style) && p.text.trim())
          .map((p) => p.text.replace(/\s+/g, " ").trim()),
      };
    }
    return NOT_READ;
  } catch (err) {
    return {
      ...NOT_READ,
      readNote: `the file could not be read: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
