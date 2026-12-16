/**
 * Smart update — dry run of the planner's input size. NO model call, no network, no database.
 *
 *   pnpm --filter @simplesurface/api exec tsx scripts/update-planner-dry-run.ts [pages | report.md]
 *
 * Builds a generated report (default 200 pages ≈ 221 sections / 110k words, like the foundation's map benchmark)
 * or reads a Markdown report (e.g. builder F's seeded large-doc.mjs output),
 * a typical chat answer, and prints the planner input and a typical writer input in characters and estimated
 * tokens (4 chars a token), with the expected cost of a 3-change update at the update model's price.
 */
import { readFileSync } from "node:fs";
import { documentMap, markdownToDoc } from "@simplesurface/simpledoc";
import { MODELS, costUsd } from "../src/moe-next/models.js";
import { defaultUpdateModel, estimateTokens } from "../src/moe-next/update/engine.js";
import { buildMaterial, type ThreadMessage } from "../src/moe-next/update/material.js";
import {
  plannerUserMessage,
  plannerSystem,
  writerSystem,
  writerUserMessage,
} from "../src/moe-next/update/prompts.js";
import { sectionMarkdown } from "../src/moe-next/update/doc.js";

const arg = process.argv[2] ?? "200";
const fromFile = arg.endsWith(".md");
const pages = fromFile ? 0 : Number(arg);
const sectionsTotal = Math.round((pages * 221) / 200);
const wordsPerSection = 498;

const sid = (i: number) => `s${String(i).padStart(9, "0")}`;
const filler = (n: number, seed: number) =>
  Array.from(
    { length: n },
    (_, k) =>
      ["market", "growth", "segment", "revenue", "share", "demand", "supply", "price"][
        (k + seed) % 8
      ]
  ).join(" ");

const parts: string[] = [
  `# Generated ${pages}-page report <!-- ss {"sid":"title00000"} -->`,
  "",
  filler(80, 0) + ".",
];
for (let i = 1; i < sectionsTotal; i++) {
  const level = i % 5 === 1 ? 2 : 3;
  parts.push("", `${"#".repeat(level)} Section ${i} topic <!-- ss {"sid":"${sid(i)}"} -->`, "");
  parts.push(
    `The segment was worth $${(i * 1.7).toFixed(1)}B in 2024 [${(i % 150) + 1}], up ${i % 30}% on the year [${((i + 7) % 150) + 1}].`
  );
  for (let p = 0; p < 4; p++) parts.push("", filler(wordsPerSection / 4 - 2, i + p) + ".");
}
parts.push("", "## Sources", "");
for (let n = 1; n <= 150; n++)
  parts.push(
    `${n}. [Source ${n}](https://example.com/source-${n}) — https://example.com/source-${n}`
  );
const json = markdownToDoc(fromFile ? readFileSync(arg, "utf8") : parts.join("\n"));
const t0 = performance.now();
const map = documentMap(json);
const mapMs = performance.now() - t0;
const docWords = map.sections.reduce((s, x) => s + x.words, 0);

// A typical deep answer: ~1,500 words, 12 sources.
const answerText = [
  "## What changed in 2025",
  "",
  ...Array.from(
    { length: 12 },
    (_, k) => `The market reached $${18 + k}.${k}B in 2025, ${filler(110, k)}.`
  ),
].join("\n\n");
const thread: ThreadMessage[] = [
  {
    sequenceNum: 1,
    role: "user",
    segments: [{ type: "text", text: "What changed in 2025?" }],
    toolCalls: [],
  },
  {
    sequenceNum: 2,
    role: "assistant",
    segments: answerText
      .split("\n\n")
      .flatMap((p, k) => [
        { type: "text", text: (k ? "\n\n" : "") + p },
        ...(k ? [{ type: "cite", sourceIds: [`s${k}`] }] : []),
      ]),
    toolCalls: [],
  },
];
const sources = Array.from({ length: 12 }, (_, k) => ({
  sourceId: `s${k + 1}`,
  url: `https://news.example.com/article-${k + 1}`,
  title: `Article ${k + 1} on the 2025 market`,
}));
const material = buildMaterial({ messages: thread, sources, documentId: "d" });

const plannerText =
  plannerSystem("update") +
  plannerUserMessage({ map, analystEdited: new Set(), instructions: "", material });
const target = map.sections.find((s) => s.words > 200) ?? map.sections[0]!;
const body = sectionMarkdown(json, target.sid, { body: true }) ?? "";
const writerText =
  writerSystem("replace_section") +
  writerUserMessage({
    kind: "replace_section",
    docTitle: map.title,
    label: "Update the segment size with the 2025 figure",
    heading: null,
    currentSection: body,
    answers: material.answers,
    sources: material.sources,
    sourceNs: new Set(material.answers.flatMap((a) => a.sourceNs)),
    instructions: "",
  });

const price = Object.values(MODELS[defaultUpdateModel()].hosts)[0]!.price;
const plannerIn = estimateTokens(plannerText);
const writerIn = estimateTokens(writerText);
// Output is ASSUMED (no real call made yet): ~600 tokens for the planner, ~900 per writer (incl. low reasoning).
const cost = costUsd(price, plannerIn + 3 * writerIn, 0, 600 + 3 * 900);

console.log(
  `document: ${fromFile ? arg : `${pages} pages`} ≈ ${map.sections.length} sections, ${docWords.toLocaleString("en-US")} words (map in ${mapMs.toFixed(0)} ms)`
);
console.log(
  `planner input: ${plannerText.length.toLocaleString("en-US")} chars ≈ ${plannerIn.toLocaleString("en-US")} tokens`
);
console.log(
  `  of which the map: ≈ ${estimateTokens(plannerUserMessage({ map, analystEdited: new Set(), instructions: "", material: { ...material, answers: [], sources: [] } })).toLocaleString("en-US")} tokens`
);
console.log(
  `  (the raw documentMap as JSON would be ≈ ${estimateTokens(JSON.stringify(map)).toLocaleString("en-US")} tokens — never sent)`
);
console.log(
  `writer input (one section + material): ${writerText.length.toLocaleString("en-US")} chars ≈ ${writerIn.toLocaleString("en-US")} tokens`
);
console.log(
  `expected cost of a 3-change update on ${defaultUpdateModel()}: $${cost.toFixed(4)} (planner + 3 writers)`
);
