/**
 * The research area's outputs, through the real sites on fixed fixtures: the research loop and the image reader on a
 * scripted wire (research-wire.ts), the search and read tools on a scripted Exa, the page check, ranges, doubts, the
 * canvas placement and placer, the timeouts' arithmetic, and the citation check's model calls (quickwins.test.ts mocks
 * chatJSON: its recorded calls are read here). Taken on the code before any read moved to the store.
 */
import type { ToolExecutionContext } from "@simplesurface/registry";
import { MOE } from "../../../moe-next/agent.js";
import { runAgentTurn, type TurnResult } from "../../../moe-next/run.js";
import { readImages } from "../../../moe-next/vision.js";
import { chatJSON, firstByteMs, type Msg } from "../../../moe-next/llm.js";
import { runTool, type Activity, type ToolCtx } from "../../../moe-next/tools.js";
import { newEvidence, webSource, addPassage } from "../../../moe-next/evidence.js";
import { judgePage, wallPhraseCount } from "../../../moe-next/page-check.js";
import { expandRanges, type Claim } from "../../../moe-next/cite.js";
import { ratioDoubts } from "../../../moe-next/doubts.js";
import type { CanvasBlock } from "@simplesurface/shared";
import { buildPlacement, changeOnCanvas, type CanvasBoard } from "../../../moe-next/canvas.js";
import { createCanvasPlacer, createCanvasTools } from "../../../routes/moe/canvas-placement.js";
import { judge, repair } from "../../../moe-next/check.js";
import { fallbackLine } from "../../../moe-next/fallback.js";
import { json } from "./harness.js";
import { onWire, reply, type WireReply, type WireRequest } from "./research-wire.js";

const isModel = (r: WireRequest) => !r.url.includes("api.exa.ai");

/** A model call as the probe keeps it: its limits and every message after the system prompt and the question. */
function modelCall(r: WireRequest) {
  const b = r.body;
  const msgs = (b.messages as Msg[]) ?? [];
  return {
    max_tokens: b.max_tokens,
    temperature: b.temperature,
    tool_choice: b.tool_choice ?? null,
    after: msgs.slice(2).map((m) => ({
      role: m.role,
      content: m.content,
      ...(m.tool_calls?.length ? { calls: m.tool_calls.length } : {}),
    })),
  };
}

const lines = (acts: Activity[]) => acts.map((a) => `${a.kind}: ${a.text}`);
const turnOut = (t: TurnResult | { error: string }) =>
  "error" in t ? t : { answer: t.answer, stats: t.stats, activity: lines(t.activity) };

/** A model that answers the loop's calls in order from `script`. */
function scripted(script: WireReply[]) {
  let n = 0;
  return (r: WireRequest): WireReply => {
    if (!isModel(r)) return { json: {} };
    return script[n++] ?? reply("Out of script.");
  };
}

const calc = (k: number) => ({
  name: "calculate",
  args: { expression: `${k} + 1`, label: `sum ${k}` },
});
/** Exactly 601 characters: an answer-sized draft at a threshold of 600, not at 650. */
const DRAFT = `Draft answer. ${"a".repeat(587)}`;
const BUDGET = { rounds: 3, searches: 2, reads: 2, minutes: 2 };

async function loop(): Promise<Record<string, string>> {
  const turn = (
    script: WireReply[],
    extra: { budget?: typeof BUDGET; reportSpentUsd?: number } = {}
  ) => {
    const acts: Activity[] = [];
    return onWire(scripted(script), () =>
      runAgentTurn({
        agent: MOE,
        question: "How big is the capsule market?",
        depth: "quick",
        today: "2026-10-21",
        budget: extra.budget ?? BUDGET,
        ...(extra.reportSpentUsd !== undefined ? { reportSpentUsd: extra.reportSpentUsd } : {}),
        onActivity: (a) => acts.push(a),
      })
    );
  };
  // Nothing at all (the nudge); seven calls in one round with a draft beside them; then a one-line note.
  const a = await turn([reply(""), reply(DRAFT, [1, 2, 3, 4, 5, 6, 7].map(calc)), reply("Done.")], {
    budget: { ...BUDGET, rounds: 4 },
  });
  // Two rounds of tools, then a host that keeps calling tools while it is told to write.
  const b = await turn(
    [
      reply(null, [calc(1)]),
      reply(null, [calc(2)]),
      reply(null, [calc(3)]),
      reply(null, [calc(4)]),
      reply("Final answer, on the third try."),
    ],
    { budget: { ...BUDGET, rounds: 2 } }
  );
  // This chat is at its budget before the first round.
  const c = await turn([reply("Short answer.")], { reportSpentUsd: 1_000_000 });
  // 12 Nov: a tool call written as text, then working notes, then an answer with a notes lead and the loop's words.
  const d = await turn(
    [
      reply('<tool_call>{"name":"search","arguments":{"query":"capsules"}}</tool_call>'),
      reply("Let me look. Let me check the table. Let me verify the second source."),
      reply(
        "I have what I need. The market is large; I ran out of tool budget, and its source check left the rest out."
      ),
    ],
    { budget: { ...BUDGET, rounds: 4 } }
  );
  /** A reply that spent its whole allowance thinking: no text, finish "length" (staging 12 Nov, 79450186). */
  const spent: WireReply = {
    json: {
      choices: [{ message: { role: "assistant", content: null }, finish_reason: "length" }],
      usage: { prompt_tokens: 0, completion_tokens: 16_000 },
    },
  };
  // 12 Nov: a round spent thinking, after which the turn thinks less.
  const e = await turn([reply(null, [calc(1)]), spent, reply("Short answer.")], {
    budget: { ...BUDGET, rounds: 4 },
  });
  const out = (r: Awaited<ReturnType<typeof turn>>) =>
    json({ turn: turnOut(r.out), calls: r.requests.filter(isModel).map(modelCall) });
  return {
    "loop-draft.txt": out(a),
    "loop-forced.txt": out(b),
    "loop-report-budget.txt": out(c),
    "loop-not-answer.txt": out(d),
    "loop-think-less.txt": out(e),
  };
}

async function images(): Promise<Record<string, string>> {
  const r = await onWire(
    () => reply("Bar chart of revenue by region.\n\n| Region | Revenue |\n|---|---|\n| EU | 12 |"),
    () => readImages([{ mediaType: "image/png", dataBase64: "iVBORw0KGgo=" }], { onCall: () => {} })
  );
  const req = r.requests[0]!;
  const content = (req.body.messages as { content: { type: string; text?: string }[] }[])[0]!
    .content;
  return {
    "image-reader.txt": json({
      readings: r.out,
      url: req.url,
      max_tokens: req.body.max_tokens,
      temperature: req.body.temperature,
      prompt: content.find((p) => p.type === "text")?.text,
    }),
  };
}

const h = (n: number, c: string) => c.repeat(Math.ceil(n / c.length)).slice(0, n);
const PROSE =
  "Revenue grew steadily across every region in the year under review, the company said in its annual report. ";
/** A 10,000-character page of prose paragraphs. */
const LONG_PAGE = h(10_000, `${PROSE.repeat(4).trim()}\n\n`);

function exa(r: WireRequest): WireReply {
  if (r.url.endsWith("/search"))
    return {
      json: {
        results: [
          {
            url: "https://www-statista-com.libproxy.mit.edu/statistics/1",
            title: "Proxy",
            highlights: ["A proxy copy of a page that the reader cannot check at all."],
          },
          {
            url: "https://www.statista.com/statistics/2",
            title: "Capsule market",
            publishedDate: "2025-03-01",
            highlights: [h(40, "forty "), h(41, "forty-one "), h(1000, "capsule sales rose. ")],
          },
        ],
        costDollars: { total: 0.008 },
      },
    };
  const url = (r.body.urls as string[])[0]!;
  const text = url.includes("wall")
    ? "Please enable JavaScript to continue reading this article."
    : url.includes("empty")
      ? ""
      : LONG_PAGE;
  return {
    json: {
      results: [{ url, title: "A page", text, highlights: [] }],
      statuses: [{ status: "success" }],
      costDollars: { total: 0.001 },
    },
  };
}

async function toolsProbe(): Promise<Record<string, string>> {
  const acts: Activity[] = [];
  const ctx: ToolCtx = {
    ev: newEvidence(),
    spend: () => {},
    budget: { searches: 5, reads: 10 },
    used: { searches: 0, reads: 0 },
    activity: (a) => acts.push({ at: "", ...a }),
    readDocument: async (ref) =>
      /^doc\d+$/.test(ref)
        ? {
            documentId: ref,
            name: `${ref}.pdf`,
            reading: {
              ok: true,
              passages: Array.from(
                { length: 20 },
                (_, i) => `Page ${i + 1}: passage ${i + 1} on ${i % 3 ? "costs" : "revenue"}.`
              ),
            },
          }
        : null,
  };
  const results: [string, string][] = [];
  const r = await onWire(exa, async () => {
    const call = async (name: string, args: Record<string, unknown>) =>
      results.push([
        `${name} ${JSON.stringify(args)}`,
        (await runTool(name, JSON.stringify(args), ctx)).text,
      ]);
    await call("search", { query: "capsule market size" });
    await call("read", { source: "https://long.example.com/p", pages: "3-4" });
    await call("read", { source: "https://wall.example.com/p" });
    await call("read", { source: "https://empty.example.com/p" });
    await call("read", { source: "https://long.example.com/p", focus: "revenue" });
    for (let k = 1; k <= 9; k++) await call("read", { source: `doc${k}`, focus: "revenue" });
    return null;
  });
  return {
    "tools.txt": json({
      exa: r.requests.map((q) => ({ url: q.url, body: q.body })),
      results: Object.fromEntries(results.map(([k, v], i) => [`${i + 1}. ${k}`, v])),
      activity: lines(acts),
    }),
  };
}

const WALL_SAMPLES = [
  "please enable javascript to view this page",
  "javascript is disabled in your browser",
  "you need to enable cookies",
  "please enable cookies",
  "subscribe now to keep reading",
  "for subscribers only",
  "sign in to continue",
  "log in or subscribe",
  "create a free account to read",
  "register for free to continue",
  "you have reached your free article limit",
  "access denied",
  "403 forbidden",
  "are you a robot?",
  "checking your browser before accessing",
  "complete the captcha",
  "we have detected unusual traffic",
  "your request was blocked",
  "this content is not available in your region",
  "we use cookies to improve your experience",
  "revenue grew 12% in 2024",
  "the company signed in 2023 a deal worth $3 billion",
];

function pageCheck(): Record<string, string> {
  const line = (n: number, lead = "") => (lead + h(n, PROSE)).slice(0, n);
  const texts: Record<string, string> = {
    empty: "",
    garbled: "�".repeat(50),
    wall_one_1250: line(1250, "Please enable JavaScript. "),
    wall_two_3050: line(3050, "Please enable JavaScript. Access denied. "),
    prose_305: line(305),
    menus_3050: h(3050, "Home\nAbout us\nProducts\nContact\n"),
    ok: line(4000),
  };
  return {
    "page-check.txt": json({
      verdicts: Object.fromEntries(Object.entries(texts).map(([k, t]) => [k, judgePage(t)])),
      wallPhrases: WALL_SAMPLES.map((p) => [p, wallPhraseCount(p)]),
    }),
  };
}

function ranges(): Record<string, string> {
  return {
    "ranges.txt": json(
      [
        "Sales [S1–S5].",
        "Shares [S3.1-S3.4].",
        "Thirty [S1–S30].",
        "Thirty-one [S1–S31].",
        "Many [S3.1-S3.31].",
        "Forty [S1–S40].",
      ].map((t) => [t, expandRanges(t)])
    ),
    "doubts.txt": json(
      ratioDoubts(
        `Sales doubled over the period as ${"the market widened and more buyers came in, ".repeat(6)}which the report notes.`
      )
    ),
  };
}

async function canvasProbe(): Promise<Record<string, string>> {
  const ev = newEvidence();
  const cases: Record<string, Record<string, unknown>> = {
    long_title: { kind: "note", title: h(250, "Revenue by region "), text: "A note." },
    no_columns: { kind: "table", title: "T" },
    no_rows: { kind: "table", columns: [{ id: "a", name: "A" }] },
    bad_cite_no_pages: { kind: "text", text: "Sales rose [S9.1]." },
    // C4
    no_from: { kind: "chart" },
    bad_cite_column: {
      kind: "table",
      columns: [{ id: "a", name: "A" }],
      rows: [{ cells: { a: "1" }, sources: { z: "S1.1" } }],
    },
    cite_in_source_column: {
      kind: "table",
      columns: [{ id: "a", name: "A", type: "source" }],
      rows: [{ cells: { a: "" }, sources: { a: "S1.1" } }],
    },
  };
  const ev2 = newEvidence();
  webSource(ev2, { url: "https://www.statista.com/a", title: "A" });
  const sent: unknown[] = [];
  const context = {
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    userId: "user-1",
    workspaceId: "ws-1",
    sessionId: "run-1",
    requestId: "req-1",
    state: {},
    services: { send: (e: unknown) => sent.push(e), getAssistantSequenceNum: () => 4 },
  } as unknown as ToolExecutionContext;
  const place = createCanvasPlacer(context);
  const placed = await Promise.all(
    Array.from({ length: 7 }, () => place({ kind: "note", content: { text: "x" }, sources: {} }))
  );
  return {
    "canvas.txt": json({
      built: Object.fromEntries(Object.entries(cases).map(([k, a]) => [k, buildPlacement(a, ev)])),
      cites_with_a_page: buildPlacement({ kind: "text", text: "Sales rose [S9.1]." }, ev2),
      placer: placed.map((p) => (p.ok ? "ok" : p.message)),
    }),
  };
}

/** C2: the board Moe reads and every answer change_on_canvas gives (refusals and done lines). */
async function boardProbe(): Promise<Record<string, string>> {
  const note = (id: string, y: number, data: Record<string, unknown>): CanvasBlock =>
    ({
      id,
      type: "note",
      x: 0,
      y,
      width: 300,
      height: 100,
      data: { type: "note", content: "Line", category: "insight", collapsed: false, ...data },
      tags: [],
      locked: false,
      createdAt: "2026-10-28T00:00:00.000Z",
      updatedAt: "2026-10-28T00:00:00.000Z",
    }) as CanvasBlock;
  const mine = note("m1", 0, { title: "Mine", sessionId: "run-0" });
  const theirs = note("a1", 200, { title: "Theirs" });
  const image = { ...note("i1", 400, {}), type: "image" } as CanvasBlock;
  const table = {
    ...note("t1", 600, {}),
    type: "table",
    data: { type: "table", columns: [{ id: "a", name: "A" }], rows: [] },
  } as unknown as CanvasBlock;
  const chart = {
    ...note("c1", 800, {}),
    type: "chart",
    data: { type: "chart", kind: "bar", series: [{ name: "A", values: [{ x: "x", y: 1 }] }] },
  } as unknown as CanvasBlock;
  const context = {
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    userId: "user-1",
    workspaceId: "ws-1",
    sessionId: "run-1",
    requestId: "req-1",
    state: {},
    services: { send: () => {}, getAssistantSequenceNum: () => 4 },
  } as unknown as ToolExecutionContext;
  const toolsFor = (saved: CanvasBlock[] | null, connected = true, maxShown = 2) =>
    createCanvasTools(context, {
      board: {
        blocks: [mine, theirs, image, table, chart],
        reread: async () => saved,
        selected: [],
        message: "change it",
        lastAnswer: "",
        connected: () => connected,
        maxShown,
      },
    });
  const make = (saved: CanvasBlock[] | null, connected = true, maxShown = 2) =>
    toolsFor(saved, connected, maxShown).board as CanvasBoard;
  const chartOf = async (ref: string, saved: CanvasBlock[] | null) => {
    const res = await toolsFor(saved).place({
      kind: "chart",
      content: { from: ref },
      sources: {},
      near: ref,
    });
    return res.ok ? "ok" : res.message;
  };
  const ev = newEvidence();
  const ask = (b: CanvasBoard, args: Record<string, unknown>) =>
    changeOnCanvas(args, ev, b).then((r) => r.text);
  const live = make([mine, theirs, image, table, chart]);
  const changed = { ...mine, data: { ...mine.data, content: "Edited" } } as CanvasBlock;
  return {
    "canvas-board.txt": json({
      board: live.text(),
      // C3 — an ask from the canvas: the board says which blocks it is about.
      board_ask: (
        createCanvasTools(context, {
          board: {
            blocks: [mine, theirs],
            reread: async () => [mine, theirs],
            selected: [],
            message: "compare these",
            lastAnswer: "",
            connected: () => true,
            ask: { blockIds: ["a1", "m1"], askedBy: "user-1" },
          },
        }).board as CanvasBoard
      ).text(),
      no_block: await ask(live, { block: "B9", action: "remove" }),
      bad_action: await ask(live, { block: "B1", action: "paint" }),
      no_near: await ask(live, { block: "B1", action: "move" }),
      not_editable: await ask(live, { block: "B3", action: "edit", text: "x" }),
      chart_not_editable: await ask(live, { block: "B5", action: "edit", title: "x" }),
      not_a_table: await chartOf("B1", [mine, theirs, image, table, chart]),
      table_unread: await chartOf("B4", []),
      ask_first: await ask(live, { block: "B2", action: "remove" }),
      changed_since: await ask(make([changed, theirs]), { block: "B1", action: "remove" }),
      gone: await ask(make([theirs]), { block: "B1", action: "remove" }),
      not_connected: await ask(make([mine], false), { block: "B1", action: "remove" }),
      unread: await ask(make(null), { block: "B1", action: "remove" }),
      edited: await ask(make([mine]), { block: "B1", action: "edit", text: "New" }),
      moved: await ask(make([mine]), { block: "B1", action: "move", near: "B2" }),
      removed: await ask(make([mine]), { block: "B1", action: "remove" }),
    }),
  };
}

function timeouts(): Record<string, string> {
  return {
    "first-byte.txt": json({
      default: firstByteMs({}),
      max1500: firstByteMs({ maxTokens: 1500 }),
      max16000: firstByteMs({ maxTokens: 16_000 }),
      max32000: firstByteMs({ maxTokens: 32_000 }),
      max32000_t100000: firstByteMs({ maxTokens: 32_000, timeoutMs: 100_000 }),
    }),
    "fallback.txt": json({ line: fallbackLine() }),
  };
}

/** The calls the mocked chatJSON has had (quickwins.test.ts), from `from` on. */
const jsonCalls = (): { model: string; maxTokens?: number; messages: Msg[] }[] =>
  ((chatJSON as unknown as { mock?: { calls: unknown[][] } }).mock?.calls ?? []).map(
    (c) => c[0] as { model: string; maxTokens?: number; messages: Msg[] }
  );

async function checkProbe(): Promise<Record<string, string>> {
  const ev = newEvidence();
  const src = webSource(ev, { url: "https://www.statista.com/a", title: "A" });
  const p = addPassage(ev, src, "Capsule sales were 1.3 billion euros in 2024.");
  const claim = (i: number, extra: Partial<Claim> = {}): Claim => ({
    i,
    raw: `Claim ${i} [${p.id}].`,
    text: `Claim ${i}.`,
    cites: [p.id],
    missingNumbers: [],
    uncitedNumbers: [],
    ...extra,
  });
  const before = jsonCalls().length;
  await judge(
    Array.from({ length: 9 }, (_, i) => claim(i + 1)),
    ev,
    "glm-5.3-flash",
    () => {}
  );
  const judged = jsonCalls().slice(before);
  const mid = jsonCalls().length;
  const bad = claim(1, { verdict: "unsupported", reason: "not stated" });
  await repair(`Claim 1 [${p.id}].`, [bad], ev, "deepseek-v4-pro", "glm-5.3-flash", () => {});
  const repaired = jsonCalls().slice(mid);
  return {
    "check.txt": json({
      judge: judged.map((c) => ({
        model: c.model,
        maxTokens: c.maxTokens,
        claims: (String(c.messages[1]?.content).match(/### Claim/g) ?? []).length,
      })),
      repair: repaired.map((c) => ({
        model: c.model,
        maxTokens: c.maxTokens,
        system: c.messages[0]?.content,
      })),
    }),
  };
}

export async function composeResearch(): Promise<Record<string, string>> {
  return {
    ...(await loop()),
    ...(await images()),
    ...(await toolsProbe()),
    ...pageCheck(),
    ...ranges(),
    ...(await canvasProbe()),
    ...(await boardProbe()),
    ...timeouts(),
    ...(await checkProbe()),
  };
}
