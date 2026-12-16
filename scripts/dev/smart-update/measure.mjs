#!/usr/bin/env node
/**
 * Runs documentMap on the small and the large fixture and prints how big the map is and how long
 * it takes. No database, no network, no model.
 *
 *   node scripts/dev/smart-update/measure.mjs [--runs 15]
 *
 * Two map sizes are printed. "document map" is the raw documentMap JSON. "planner view" is the
 * one-line-per-section text the Moe planner builds from it (a copy of the format in
 * apps/api/src/moe-next/update/prompts.ts on feat/su-b-moe, 2026-10-07: heading, words, cites, up to
 * 2 tables, charts, 3 figures); if that file changes, this number is only a guide.
 *
 * "Estimated tokens" is characters / 4, a rough rule for English text and JSON. Use it to compare
 * the two documents and the map against the whole document, not as a billing figure.
 */
import { performance } from "node:perf_hooks";
import { generateLargeDoc } from "./large-doc.mjs";
import { loadSimpledoc, loadWorkingDoc, parseArgs, storedDoc } from "./lib.mjs";

const args = parseArgs(process.argv.slice(2));
const RUNS = Math.max(3, Number(args.runs ?? 15));
const tokens = (chars) => Math.round(chars / 4);
const fmt = (n) => n.toLocaleString("en-US");
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

const simpledoc = await loadSimpledoc();

/** One line per section, as the planner prompt shows the map. */
function plannerView(map) {
  const head = `Title: ${map.title ?? "(none)"} · ${map.sections.length} sections · ${map.sources.length} sources`;
  const lines = map.sections.map((s) => {
    const parts = [
      s.sid || "?",
      s.number || "title",
      `${"#".repeat(Math.max(1, s.level))} ${s.title.slice(0, 120)}`,
      `${s.words}w`,
    ];
    if (s.citations.length) parts.push(`${s.citations.length} cites`);
    for (const t of s.tables.slice(0, 2)) {
      parts.push(`table(${t.columns.slice(0, 5).join(", ").slice(0, 80)}; ${t.rowCount} rows)`);
    }
    if (s.charts.length) parts.push(`${s.charts.length} chart`);
    const figs = s.figures.slice(0, 3).map((f) => f.text);
    if (figs.length) parts.push(`figures: ${figs.join(", ")}`);
    return parts.join(" | ");
  });
  return [head, "sid | number | heading | words | …", ...lines].join("\n");
}

function measure(label, markdown) {
  const doc = storedDoc(simpledoc, markdown);
  const docChars = JSON.stringify(doc).length;
  const plainChars = simpledoc.docToMarkdown(doc).length;

  const times = [];
  let map;
  for (let i = 0; i < RUNS; i++) {
    const t0 = performance.now();
    map = simpledoc.documentMap(doc);
    times.push(performance.now() - t0);
  }
  const mapJson = JSON.stringify(map);
  const figureChars = JSON.stringify(map.sections.map((s) => s.figures)).length;
  const sections = map.sections.length;
  const figures = map.sections.reduce((a, s) => a + s.figures.length, 0);
  const tables = map.sections.reduce((a, s) => a + s.tables.length, 0);
  const charts = map.sections.reduce((a, s) => a + s.charts.length, 0);
  const wordsInDoc = simpledoc.wordCount(doc);

  return {
    label,
    wordsInDoc,
    sections,
    tables,
    charts,
    figures,
    sources: map.sources.length,
    plainChars,
    docChars,
    mapChars: mapJson.length,
    mapTokens: tokens(mapJson.length),
    plannerChars: plannerView(map).length,
    figureChars,
    withoutFigureChars: mapJson.length - figureChars,
    medianMs: median(times),
    maxMs: Math.max(...times),
    wholeDocTokens: tokens(plainChars),
  };
}

const small = measure("small (working-doc.md)", loadWorkingDoc());
const { markdown: largeMd, stats } = generateLargeDoc();
const large = measure("large (generated)", largeMd);

for (const m of [small, large]) {
  console.log(`\n${m.label}`);
  console.log(
    `  document        ${fmt(m.wordsInDoc)} words, ${m.sections} sections, ${m.tables} tables, ${m.charts} charts, ${m.sources} sources, ~${fmt(m.wholeDocTokens)} tokens as Markdown`
  );
  console.log(
    `  document map    ${fmt(m.mapChars)} chars, ~${fmt(m.mapTokens)} tokens (${((m.mapChars / m.plainChars) * 100).toFixed(1)}% of the document's Markdown)`
  );
  console.log(
    `    of which figures: ${fmt(m.figures)} figures, ${fmt(m.figureChars)} chars (~${fmt(tokens(m.figureChars))} tokens); the rest ${fmt(m.withoutFigureChars)} chars (~${fmt(tokens(m.withoutFigureChars))} tokens)`
  );
  console.log(
    `  planner view    ${fmt(m.plannerChars)} chars, ~${fmt(tokens(m.plannerChars))} tokens (one line per section: what the Moe planner is shown)`
  );
  console.log(
    `  documentMap     median ${m.medianMs.toFixed(1)} ms, slowest ${m.maxMs.toFixed(1)} ms over ${RUNS} runs`
  );
}

console.log(
  `\nlarge / small    map chars x${(large.mapChars / small.mapChars).toFixed(1)}, words x${(large.wordsInDoc / small.wordsInDoc).toFixed(1)}, planner view x${(large.plannerChars / small.plannerChars).toFixed(1)}, map time x${(large.medianMs / small.medianMs).toFixed(1)}`
);
console.log(`generator stats  ${JSON.stringify(stats)}`);
