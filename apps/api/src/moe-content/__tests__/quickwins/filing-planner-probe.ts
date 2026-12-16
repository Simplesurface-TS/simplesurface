/**
 * The filing planner's numbers and words: its call (update/engine.ts runPlanner), the size caps of its prompt
 * (update/prompts.ts), and the lead's checks on what it proposes (filing/lead.ts). Taken on the code before they moved
 * to the store. Long prompts are pinned by length and hash, with the lines that show a cut.
 */
import { createHash } from "node:crypto";
import type { DocMap, DocMapSection } from "@simplesurface/simpledoc";
import type { Nudge, NudgeRecord } from "@simplesurface/shared";
import { runPlanner, UpdatePlanError, type ModelCall } from "../../../moe-next/update/engine.js";
import { mapText, plannerSystem, plannerUserMessage } from "../../../moe-next/update/prompts.js";
import {
  buildMaterial,
  type SessionSourceRow,
  type ThreadMessage,
} from "../../../moe-next/update/material.js";
import {
  asksToMake,
  candidateNudge,
  cleanNext,
  decideNudge,
  leadOf,
  threadDigest,
} from "../../../moe-next/filing/lead.js";
import type { ReportFacts } from "../../../moe-next/briefing.js";
import type { CallOpts } from "../../../moe-next/llm.js";
import { reportDoc, result, SOURCES, THREAD } from "../../../moe-next/update/__tests__/fixtures.js";
import { json } from "./harness.js";

const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);

/** A long text by length and hash, with every line that says it was cut (or carries a marker). */
const pin = (s: string) => ({
  length: s.length,
  sha: sha(s),
  head: s.slice(0, 300),
  cuts: s.split("\n").filter((l) => /left out|not listed|⟦|…$/.test(l)),
});

/* ───────────── the planner call ───────────── */

const material = () => buildMaterial({ messages: THREAD, sources: SOURCES, documentId: "doc" });

function recorder(reply: (n: number) => string): ModelCall & { calls: CallOpts[] } {
  const calls: CallOpts[] = [];
  const fn = (async (o: CallOpts) => {
    calls.push(o);
    return result(reply(calls.length));
  }) as ModelCall & { calls: CallOpts[] };
  fn.calls = calls;
  return fn;
}

const opts = (calls: CallOpts[]) =>
  calls.map((c) => ({ maxTokens: c.maxTokens, timeoutMs: c.timeoutMs, effort: c.effort }));

async function plannerCalls() {
  const { map } = reportDoc();
  const input = { map, analystEdited: new Set<string>(), instructions: "", material: material() };
  // Never a usable reply: as many calls as the attempts allow, then an error carrying them.
  const bad = recorder(() => "not json");
  let error = "";
  try {
    await runPlanner({ ...input, call: bad });
  } catch (e) {
    error = e instanceof UpdatePlanError ? `UpdatePlanError (${e.calls.length} calls)` : String(e);
  }
  // Twelve valid changes, the most the reply's schema takes.
  const many = Array.from({ length: 12 }, (_, i) => ({
    kind: "add_section",
    afterSid: null,
    title: `Part ${i + 1}`,
    label: `Add part ${i + 1}`,
    uses: ["A1"],
  }));
  const good = recorder(() => JSON.stringify({ changes: many }));
  const out = await runPlanner({ ...input, call: good });
  // The first reply points nowhere, the second is right: one retry.
  const retry = recorder((n) =>
    n === 1
      ? JSON.stringify({ changes: [{ kind: "replace_section", targetSid: "nope", label: "x" }] })
      : JSON.stringify({ changes: many.slice(0, 1) })
  );
  const retried = await runPlanner({ ...input, call: retry });
  return {
    bad: { calls: opts(bad.calls), error },
    many: { calls: opts(good.calls), kept: out.changes.map((c) => c.label) },
    retried: { calls: retry.calls.length, kept: retried.changes.length },
  };
}

/* ───────────── the prompt's caps ───────────── */

const para = (i: number, words = 30) =>
  Array.from({ length: words }, (_, k) => `word${(i * 31 + k) % 97}`).join(" ") + ".";

/** A thread of `n` questions, each answered with headed parts of long prose, citing many sources. */
function bigThread(
  n: number,
  chars: number
): { messages: ThreadMessage[]; sources: SessionSourceRow[] } {
  const sources: SessionSourceRow[] = Array.from({ length: 30 }, (_, i) => ({
    sourceId: `s${i + 1}`,
    url: `https://example${i + 1}.com/page`,
    title: `Source ${i + 1} with a long title about the market and its many players in each region`,
  }));
  const messages: ThreadMessage[] = [];
  for (let q = 0; q < n; q++) {
    messages.push({
      sequenceNum: q * 2 + 1,
      role: "user",
      segments: [{ type: "text", text: `Question ${q + 1}: ${para(q, 70)}` }],
      toolCalls: [],
    });
    const segments: ThreadMessage["segments"] = [];
    let text = "";
    for (let p = 0; text.length < chars; p++) {
      const chunk = `${p % 4 === 0 ? `\n\n## Part ${p} of answer ${q + 1}\n\n` : "\n\n"}${para(p + q)}`;
      text += chunk;
      segments.push({ type: "text", text: chunk });
      segments.push({ type: "cite", sourceIds: [`s${(p % 30) + 1}`] });
    }
    messages.push({ sequenceNum: q * 2 + 2, role: "assistant", segments, toolCalls: [] });
  }
  return { messages, sources };
}

const section = (i: number, o: Partial<DocMapSection> = {}): DocMapSection => ({
  sid: `sec${String(i).padStart(5, "0")}`,
  number: String(i),
  level: 2 + (i % 3),
  title: `Section ${i} on the market for electric vehicles and their batteries in every region`,
  headline: null,
  words: 100 + i,
  hash: `h${i}`,
  tables: [
    {
      tid: null,
      caption: null,
      columns: ["Year", "Revenue (USD bn)", "Share", "Units"],
      rowCount: 4,
    },
  ],
  charts: [],
  citations: [1, 2],
  figures: ["$1.1B", "$2.2B", "33%", "4.4 million", "55 units"].map((text) => ({
    text,
    sentence: text,
    citations: [1],
  })),
  ...o,
});

const docMap = (n: number): DocMap => ({
  title: "EV Market Report",
  sections: Array.from({ length: n }, (_, i) => section(i + 1)),
  sources: [],
  preambleWords: 10,
});

function prompts() {
  const { messages, sources } = bigThread(6, 24_000);
  const mat = buildMaterial({ messages, sources, documentId: "doc" });
  const map = docMap(80);
  const planned = Array.from({ length: 60 }, (_, i) => `${i + 1}. Planned part ${i + 1}`).join(
    "\n"
  );
  const lead = {
    briefing: `WORKSPACE BRIEFING\n${para(1, 200)}`,
    chat: Array.from({ length: 40 }, (_, i) => `Q: ${para(i, 20)}`).join("\n"),
  };
  const base = {
    map,
    analystEdited: new Set([map.sections[3]!.sid]),
    instructions: "Put the market figures in part 2.",
    material: mat,
    planned,
    placeholders: new Set([map.sections[5]!.sid]),
    nextPart: { sid: map.sections[5]!.sid, where: "6 · Section 6" },
    lead,
  };
  // Small enough that the total cap leaves the chat whole: the chat's own cap shows.
  const small = bigThread(1, 3_000);
  const smallBase = {
    ...base,
    map: docMap(5),
    material: buildMaterial({ ...small, documentId: "doc" }),
    placeholders: new Set<string>(),
    nextPart: null,
  };
  return {
    systemLength: plannerSystem("filing").length,
    filing: pin(plannerUserMessage({ ...base, mode: "filing", force: true })),
    // A briefing past every other cap: the whole prompt is cut at its total.
    filingHuge: pin(
      plannerUserMessage({
        ...base,
        mode: "filing",
        lead: {
          ...lead,
          briefing: `WORKSPACE BRIEFING
${para(2, 4_000)}`,
        },
      })
    ),
    filingSmall: pin(plannerUserMessage({ ...smallBase, mode: "filing" })),
    update: pin(plannerUserMessage({ ...base, mode: "update" })),
    // A small map: full detail, lines cut at their cap, a few figures each.
    mapSmall: mapText(docMap(3), new Set(["sec00002"]), new Set(["sec00003"])),
    // A map over the budget at every detail level: deep sections dropped, then lines cut off.
    mapBig: pin(mapText(docMap(900), new Set(), new Set())),
    // Just over the budget at full detail, under it lean.
    mapLean: pin(mapText(docMap(205), new Set(), new Set())),
  };
}

/* ───────────── the lead ───────────── */

const NEXT = [
  "Which suppliers can commit capacity for three years?",
  "How do European prices compare with US prices for H100 rental by quarter since 2023?",
  "Can you add this to the report?",
  "Who leads in India?",
  "Should the 92% figure in Supply-side tiers be corrected to 86%?",
  "What did BYD earn in 2025?",
  "How fast is the market growing?",
  "Which firms entered last year?",
];

const MAKE_PHRASES = [
  "Can you add this to the report?",
  "Draft the silicon-share slide next?",
  "and now make the deck",
  "Shall we update part 3?",
  "Do you want me to export a table of prices?",
  "Should the 92% figure in Supply-side tiers be corrected to 86%?",
  "Does it need to be updated for 2025?",
  "How do suppliers price presentation templates?",
  "Who are the largest providers in Europe?",
  "What should be added to the market estimate?",
];

const msg = (seq: number, role: "user" | "assistant", text: string): ThreadMessage => ({
  sequenceNum: seq,
  role,
  segments: [{ type: "text", text }],
  toolCalls: [],
});

function lead() {
  const unseen = (text: string): Nudge => ({
    kind: "unseen",
    text,
    subject: "doc",
    composer: null,
    format: null,
  });
  const report = { documentId: "doc", parts: [], unseen: 4 } as unknown as ReportFacts;
  const nudges: NudgeRecord[] = [{ kind: "unseen", subject: "x", atAnswer: 4, outcome: "shown" }];
  const budget = {
    nudges,
    exploring: false,
    questionPending: false,
    keptInChat: false,
    foundNothing: false,
    candidates: [unseen("Three new blocks are in the report.")],
  };
  const digestThread = [
    msg(1, "user", `First question ${"q".repeat(400)}`),
    msg(2, "assistant", `First answer ${"a ".repeat(400)}`),
    msg(3, "user", "Second question?"),
    msg(
      4,
      "assistant",
      `Latest opening ${"b ".repeat(400)} middle ${"c ".repeat(400)} closing ${"d ".repeat(300)}`
    ),
  ];
  return {
    leadOf: leadOf({ next: NEXT.map((q) => ({ q, startsPart: null })) }).next.map((n) => n.q),
    cleanNext: cleanNext(
      NEXT.map((q) => ({ q, startsPart: null })),
      ["Which suppliers can commit capacity for three years?"]
    ),
    cleanNextAll: cleanNext(
      NEXT.slice(1).map((q) => ({ q, startsPart: "p" })),
      []
    ),
    asksToMake: MAKE_PHRASES.map((p) => [p, asksToMake(p)]),
    nudge: {
      // Four answers since the last nudge, no question: shown at a gap of 4.
      gap4: decideNudge({ ...budget, answers: 8, lastQuestion: null })?.kind ?? null,
      gap3: decideNudge({ ...budget, answers: 7, lastQuestion: null })?.kind ?? null,
      // Eight words is not a short follow-up; seven is.
      words8:
        decideNudge({
          ...budget,
          answers: 9,
          lastQuestion: "one two three four five six seven eight",
        })?.kind ?? null,
      words7:
        decideNudge({ ...budget, answers: 9, lastQuestion: "one two three four five six seven" })
          ?.kind ?? null,
    },
    candidate: {
      at300:
        candidateNudge(
          { kind: "unseen", text: "x".repeat(300), subject: "r" },
          { files: [], report }
        )?.kind ?? null,
      at305:
        candidateNudge(
          { kind: "unseen", text: "x".repeat(305), subject: "r" },
          { files: [], report }
        )?.kind ?? null,
    },
    digest: threadDigest(digestThread),
    digestNewest: threadDigest(digestThread, { maxChars: 1_500, keep: "newest" }),
  };
}

/**
 * A filing whose map is all top-level parts and whose plan is long: the map's lines are cut where they fit and the plan
 * is cut at its cap (added after the first capture, taken on the original prompts.ts).
 */
function flatPrompt() {
  const flat: DocMap = {
    ...docMap(0),
    sections: Array.from({ length: 120 }, (_, i) => section(i + 1, { level: 2 })),
  };
  const planned = Array.from({ length: 120 }, (_, i) => `${i + 1}. Planned part ${i + 1}`).join(
    "\n"
  );
  return pin(
    plannerUserMessage({
      map: flat,
      analystEdited: new Set<string>(),
      instructions: "",
      material: material(),
      planned,
      mode: "filing",
    })
  );
}

export async function composePlanner(): Promise<Record<string, string>> {
  return {
    "planner-prompt-flat.txt": json(flatPrompt()),
    "planner-call.txt": json(await plannerCalls()),
    "planner-prompt.txt": json(prompts()),
    "lead.txt": json(lead()),
  };
}
