/**
 * The filing engine's numbers and words on fixed inputs: the writers' calls and their material (update/engine.ts),
 * what one update reads (update/material.ts), the guards' lines and headline (update/guards.ts), leaving a clause out
 * (filing/leave-out.ts), and the filing's own lines (filing/engine.ts, filing/undo.ts) through runFiling on a real
 * Y.Doc behind a fake port. Every model call is scripted. Taken on the code before they moved to the store.
 */
import { createHash } from "node:crypto";
import { planUpdate, piecesFor, type ModelCall } from "../../../moe-next/update/engine.js";
import {
  buildMaterial,
  type Material,
  type ThreadMessage,
} from "../../../moe-next/update/material.js";
import { headlineOf, leftOutLine, lostRowLine } from "../../../moe-next/update/guards.js";
import { sentenceRemoval } from "../../../moe-next/filing/leave-out.js";
import { offPlanText, runFiling, undoPlan } from "../../../moe-next/filing/engine.js";
import { undoFilingOnYDoc } from "../../../moe-next/filing/undo.js";
import { putLine } from "../../../moe-next/put-in-report.js";
import type { CallOpts } from "../../../moe-next/llm.js";
import { reportDoc, result, SOURCES, THREAD } from "../../../moe-next/update/__tests__/fixtures.js";
import { DOC, model, yReport } from "../../../moe-next/filing/__tests__/helpers.js";
import type { FilingPort } from "../../../moe-next/filing/port.js";
import { json } from "./harness.js";

const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);

/* ───────────── the writers ───────────── */

/** A scripted model that plans `changes` and writes one plain sentence a change, counting writers at work. */
function writers(changes: unknown[]) {
  const calls: CallOpts[] = [];
  let busy = 0;
  let most = 0;
  const fn = (async (o: CallOpts) => {
    calls.push(o);
    const system = String(o.messages[0]?.content ?? "");
    if (system.includes("You plan")) return result(JSON.stringify({ changes }));
    busy++;
    most = Math.max(most, busy);
    await new Promise((r) => setTimeout(r, 5));
    busy--;
    return result(
      JSON.stringify({ markdown: "Demand stays steady across the regions.", conflicts: [] })
    );
  }) as ModelCall;
  return { fn, calls, most: () => most };
}

const writerOpts = (calls: CallOpts[]) =>
  calls
    .filter((c) => !String(c.messages[0]?.content ?? "").includes("You plan"))
    .map((c) => ({ maxTokens: c.maxTokens, timeoutMs: c.timeoutMs }));

async function writerCalls() {
  const material = buildMaterial({ messages: THREAD, sources: SOURCES, documentId: null });
  const fresh = writers([]);
  await planUpdate({
    proposalId: "p1",
    threadId: "t",
    documentId: null,
    instructions: "",
    material,
    doc: null,
    call: fresh.fn,
    now: () => new Date("2026-10-21T00:00:00Z"),
  });
  const { json: docJson, map } = reportDoc();
  const six = writers(
    Array.from({ length: 6 }, (_, i) => ({
      kind: "add_section",
      afterSid: null,
      title: `Part ${i + 1}`,
      label: `Add part ${i + 1}`,
      uses: ["A1"],
    }))
  );
  await planUpdate({
    proposalId: "p2",
    threadId: "t",
    documentId: "00000000-0000-4000-8000-0000000000d1",
    instructions: "",
    material: buildMaterial({ messages: THREAD, sources: SOURCES, documentId: "d" }),
    doc: { json: docJson, map, analystEdited: [] },
    call: six.fn,
    now: () => new Date("2026-10-21T00:00:00Z"),
  });
  // Fourteen changes given (a contents list Moe wrote): the plan writes at most MAX_CHANGES.
  const forced = writers([]);
  await planUpdate({
    proposalId: "p3",
    threadId: "t",
    documentId: "00000000-0000-4000-8000-0000000000d1",
    instructions: "",
    material: buildMaterial({ messages: THREAD, sources: SOURCES, documentId: "d" }),
    doc: { json: docJson, map, analystEdited: [] },
    call: forced.fn,
    mode: "filing",
    forcedChanges: Array.from({ length: 14 }, (_, i) => ({
      kind: "add_section" as const,
      afterSid: null,
      title: `Part ${i + 1}`,
      label: `Add part ${i + 1}`,
      uses: ["A1"],
    })),
    now: () => new Date("2026-10-21T00:00:00Z"),
  });
  return {
    forced: writerOpts(forced.calls).length,
    newDocument: writerOpts(fresh.calls),
    sixParts: { writers: writerOpts(six.calls), atOnce: six.most() },
  };
}

/** Pieces of 30,000, 30,000 and 500 characters: the third fits only above 60,500. */
function pieces() {
  const answer = (id: string, chars: number) => ({
    id,
    seq: 1,
    question: null,
    markdown: "x".repeat(chars),
    sourceNs: [],
    parts: [],
  });
  const material = {
    answers: [answer("A1", 500), answer("A2", 30_000), answer("A3", 30_000)],
  } as unknown as Material;
  return piecesFor(material, ["A1", "A2", "A3"]).map((p) => [p.id, p.markdown.length]);
}

/* ───────────── what one update reads ───────────── */

function material() {
  const messages: ThreadMessage[] = [];
  for (let i = 0; i < 9; i++) {
    messages.push({
      sequenceNum: i * 2 + 1,
      role: "user",
      segments: [{ type: "text", text: `Question ${i + 1}?` }],
      toolCalls: [],
    });
    // The first answer is long: cut at a paragraph near 40,000 characters.
    const text =
      i === 0
        ? Array.from({ length: 50 }, (_, p) => `Paragraph ${p}. ${"word ".repeat(160)}`).join(
            "\n\n"
          )
        : `Answer ${i + 1}.`;
    messages.push({
      sequenceNum: i * 2 + 2,
      role: "assistant",
      segments: [{ type: "text", text }],
      toolCalls: [],
    });
  }
  const m = buildMaterial({ messages, sources: SOURCES, documentId: null });
  return {
    answers: m.answers.map((a) => [a.id, a.seq, a.markdown.length, sha(a.markdown)]),
    leftBehind: m.leftBehind ?? 0,
  };
}

/* ───────────── guards and leaving out ───────────── */

const LONG_SENTENCE =
  "The global market for electric vehicle batteries grew quickly over the last three years as prices fell and " +
  "makers in China, Korea and Japan added capacity, while Europe lagged on cells but led on recycling plans for 2030.";

function guards() {
  return {
    leftOut: leftOutLine("It may hit [[2]](https://x.org) $40B by 2030 [2]."),
    leftOutLong: leftOutLine(`${LONG_SENTENCE} ${LONG_SENTENCE}`),
    lostRow: lostRowLine("| BYD | 4.3m | [2] |"),
    headline165: headlineOf(`${LONG_SENTENCE.slice(0, 165)}.`),
    headline: headlineOf(`${LONG_SENTENCE} More text.`),
    headlineShort: headlineOf("Prices fell by a third [1]."),
  };
}

/** Sentences whose figure sits in a later clause: what is left has two, three, four or five words. */
const CLAUSES = [
  "Sales rose, reaching $5m in 2024.",
  "Sales rose sharply, reaching $5m in 2024.",
  "Car sales rose sharply, reaching $5m in 2024.",
  "Car sales rose very sharply, reaching $5m in 2024.",
  "Sales rose; prices hit $40 a unit.",
];

function leaveOut() {
  return CLAUSES.map((s) => {
    const at = s.indexOf("$");
    const r = sentenceRemoval(s, [{ start: at, end: at + 3 }]);
    return [s, r.level, r.count];
  });
}

/* ───────────── the filing's own lines ───────────── */

const report = (market: string) =>
  [
    "# EV Market Report",
    "",
    "Electric cars are a fast-growing share of new-car sales.",
    "",
    "## 1 · Market size",
    "",
    market,
    "",
    "## 2 · Players",
    "",
    "BYD leads.",
    "",
    "## 3 · Outlook",
    "",
    "Growth continues.",
    "",
    "## Sources",
    "",
    "1. [IEA Global EV Outlook](https://www.iea.org/r) — https://www.iea.org/r",
    "",
  ].join("\n");

const FILING_THREAD: ThreadMessage[] = [
  {
    sequenceNum: 1,
    role: "user",
    segments: [{ type: "text", text: "How big is the EV market?" }],
    toolCalls: [],
  },
  {
    sequenceNum: 2,
    role: "assistant",
    segments: [
      { type: "text", text: "The global EV market reached $18.2B in 2025" },
      { type: "cite", sourceIds: ["s1"] },
      { type: "text", text: "." },
    ],
    toolCalls: [],
  },
];

async function file(
  r: ReturnType<typeof yReport>,
  planner: Record<string, unknown>,
  o: { offerOffPlan?: boolean; port?: FilingPort } = {}
) {
  const loaded = await r.port.load(DOC);
  if (!loaded.ok) throw new Error("load");
  const { stored } = await runFiling({
    filingId: "fil-1",
    threadId: "t",
    documentId: DOC,
    docTitle: "EV Market Report",
    doc: { json: loaded.json, map: loaded.map, analystEdited: [] },
    material: buildMaterial({ messages: FILING_THREAD, sources: SOURCES, documentId: DOC }),
    answerAt: null,
    force: false,
    offerOffPlan: o.offerOffPlan ?? true,
    createdReport: false,
    call: model({
      planner,
      writer: (user) => ({
        markdown: /CHANGE: (.*)/.exec(user)?.[1]?.includes("Players")
          ? "Makers keep adding plants."
          : /CHANGE: (.*)/.exec(user)?.[1]?.includes("Outlook")
            ? "Analysts expect steady demand."
            : "The market keeps growing.",
        conflicts: [],
      }),
    }),
    port: o.port ?? r.port,
    lead: null,
  });
  return stored;
}

const shown = (s: Awaited<ReturnType<typeof file>>) => ({
  entries: s.filing.entries.map((e) => [e.kind, e.where]),
  offPlan: s.filing.offPlan?.text ?? null,
  notAdded: s.filing.notAdded?.text ?? null,
  notFiled: s.filing.notFiled,
  notes: s.filing.notes ?? [],
  line: putLine(s.filing),
});

async function filings() {
  const ORIGINAL = report("The global EV market was worth $16.1B in 2023 [1].");
  const detour = {
    changes: [],
    offPlan: { topic: "water use.", title: "Energy and water limits", uses: ["A1"] },
    next: [],
  };
  const offered = await file(yReport(ORIGINAL), detour);
  const notOffered = await file(yReport(ORIGINAL), detour, { offerOffPlan: false });
  const nothing = await file(yReport(ORIGINAL), { changes: [], offPlan: null, next: [] });

  // Every write refused, each for its own reason, one with no result at all.
  const r = yReport(ORIGINAL);
  const refusing: FilingPort = {
    ...r.port,
    applySections: async () =>
      ({
        ok: true,
        response: {
          versionId: "00000000-0000-4000-8000-00000000a001",
          version: 2,
          results: [
            { ok: false, reason: "changed" },
            { ok: false, reason: "missing" },
            { ok: false, reason: "empty" },
          ],
          addedSourceNs: [],
        },
      }) as never,
  };
  const change = (title: string, label: string) => ({
    kind: "append_to_section",
    targetSid: r.sid(title),
    label,
    what: label,
    uses: ["A1"],
  });
  const failed = await file(
    r,
    {
      changes: [
        change("1 · Market size", "Market"),
        change("2 · Players", "Players"),
        change("3 · Outlook", "Outlook"),
        {
          kind: "add_section",
          afterSid: null,
          title: "4 · Prices",
          label: "Prices",
          what: "prices",
          uses: ["A1"],
        },
      ],
      offPlan: null,
      next: [],
    },
    { port: refusing }
  );

  // Undo of a figure whose sentence changed since: refused, with its line.
  const u = yReport(ORIGINAL);
  const undone = undoFilingOnYDoc(u.ydoc, {
    ...undoPlan(nothing),
    filingId: "fil-x",
    figure: { sid: u.sid("1 · Market size"), before: "$16.1B", after: "$99.9B in 2031" },
  });

  return {
    offered: shown(offered),
    notOffered: shown(notOffered),
    nothing: shown(nothing),
    failed: shown(failed),
    offPlanText: [offPlanText("water use"), offPlanText("  Pricing.. ")],
    undone,
  };
}

export async function composeEngine(): Promise<Record<string, string>> {
  return {
    "writers.txt": json({ calls: await writerCalls(), pieces: pieces() }),
    "material.txt": json(material()),
    "guards.txt": json({ guards: guards(), leaveOut: leaveOut() }),
    "filings.txt": json(await filings()),
  };
}
