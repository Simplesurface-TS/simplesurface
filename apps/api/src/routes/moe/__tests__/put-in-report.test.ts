/**
 * #96 — Moe puts things into the report itself (routes/moe/put-in-report.ts), through the buttons' own filing steps
 * (file.ts createFiler). The thread is kept in memory (its messages, filings and state, as file-store.ts stores them),
 * the report is a Y.Doc behind the filing port, billing is spied on, and every model is scripted: no database, no
 * paid call.
 *
 * Replay: the staging thread of 12 Oct — a numbered contents list (answer A), then "Send the toc to a simple.doc". Moe
 * calls the tool on its previous answer: it is filed as any answer is (no parts guessed from the list's shape), in a
 * report made for it; no text to paste.
 *
 * Replay: the local thread of 14 Oct — "First, can you create a simple.doc with a TOC". Moe writes the TOC into the tool
 * (`content`): a report is made then and there under Moe's title, with one planned part per entry and no model call;
 * no card asks what the report is for. Moe decides whether to file, and code checks the analyst's message asks for it.
 */
import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { CallOpts, CallResult, ReplyMsg as Msg } from "../../../moe-next/llm.js";
import type { StoredFiling } from "../../../moe-next/filing/engine.js";
import type * as FileStore from "../file-store.js";
import type { ThreadFileState } from "../file-store.js";
import type { ThreadMessageRow } from "../update-store.js";
import type { Payer } from "../../../lib/credits/payer.js";
import type { TraceDecision } from "@simplesurface/shared";

/* ── the thread in memory ── */
const THREAD = { id: "00000000-0000-4000-8000-0000000096a1", workspaceId: "w" };
let rows: ThreadMessageRow[] = [];
let seqNext = 1;
const push = (row: Omit<ThreadMessageRow, "id" | "createdAt" | "sequenceNum">) => {
  const r = { ...row, id: randomUUID(), createdAt: new Date(), sequenceNum: seqNext++ };
  rows.push(r as ThreadMessageRow);
  return r;
};

vi.mock("../update-store.js", () => ({
  loadThread: vi.fn(async () => THREAD),
  loadThreadMessages: vi.fn(async () => rows.map((r) => ({ ...r }))),
  loadSessionSources: vi.fn(async () => sources()),
}));
vi.mock("../file-store.js", async (orig) => {
  const actual = await orig<typeof FileStore>();
  return {
    ...actual,
    appendFiling: vi.fn(async (_db: unknown, _ctx: unknown, _run: string, s: StoredFiling) => {
      const r = push({
        role: "assistant",
        segments: [],
        toolCalls: [
          { tool_use_id: s.filing.id, name: "moe_file", output: s.filing, input: s.internals },
        ] as never,
      });
      return { id: r.id, sequenceNum: r.sequenceNum };
    }),
    updateFiling: vi.fn(async (_db: unknown, _ctx: unknown, messageId: string, s: StoredFiling) => {
      const at = rows.findIndex((r) => r.id === messageId);
      rows[at] = {
        ...rows[at]!,
        toolCalls: [
          { tool_use_id: s.filing.id, name: "moe_file", output: s.filing, input: s.internals },
        ] as never,
      };
    }),
    saveState: vi.fn(
      async (
        _db: unknown,
        _ctx: unknown,
        _run: string,
        found: { messageId: string | null },
        state: ThreadFileState
      ) => {
        const call = { tool_use_id: "moe_file_state:t", name: "moe_file_state", output: state };
        const at = rows.findIndex((r) => r.id === found.messageId);
        if (at >= 0) {
          rows[at] = { ...rows[at]!, toolCalls: [call] };
          return { messageId: found.messageId, state };
        }
        const r = push({ role: "assistant", segments: [], toolCalls: [call] });
        return { messageId: r.id, state };
      }
    ),
  };
});
// The lead's briefing is not part of this: the filing runs without it, as it does when it fails.
vi.mock("../briefing.js", () => ({
  gatherBriefing: vi.fn(async () => {
    throw new Error("no briefing in this test");
  }),
}));
vi.mock("../../../db/with-rls.js", () => ({
  withRLS: (_db: unknown, _ctx: unknown, fn: (tx: unknown) => unknown) => fn({}),
}));
// Show and Undo (file.ts routes) check the workspace role: the caller is an editor here.
vi.mock("../../../lib/authz.js", () => ({
  requireWorkspaceAccess: vi.fn(async () => ({ role: "owner" })),
}));

/* ── billing, spied ── */
const billing = { unmetered: false };
const recordUsageEvent = vi.fn(async () => ({ inserted: true }));
const settleUsageForRun = vi.fn(async () => ({ alreadySettled: false }));
vi.mock("../../../lib/credits/enforcement.js", () => ({
  isUnmeteredUser: vi.fn(async () => billing.unmetered),
  shouldBlockForTrialExpiry: () => false,
}));
vi.mock("../../../lib/credits/ledger.js", () => ({
  resolveBillingAccountId: vi.fn(async () => ({ accountId: "acc" })),
  getAccountGateState: vi.fn(async () => gate),
}));
vi.mock("../../../lib/credits/metered-usage.js", () => ({
  getBillingPolicy: vi.fn(async () => ({ enforcementMode: "enforce" })),
  // Money M1: the filing's charge rule and the amount its line says.
  chargeStatus: vi.fn(async () => ({ charged: !billing.unmetered })),
  turnUsageTotals: vi.fn(async () => ({ providerCostUsd: 0, customerCostUsd: 0 })),
  donePriceUsd: vi.fn(() => 0),
  recordUsageEvent: (...a: unknown[]) => recordUsageEvent(...(a as [])),
  settleUsageForRun: (...a: unknown[]) => settleUsageForRun(...(a as [])),
}));
vi.mock("../../../lib/credits/metering-write-guard.js", () => ({
  withMeteringRetry: (fn: () => unknown) => fn(),
}));
let gate = { plan: "payg", trialEndsAt: null, hasPurchased: true, balanceCredits: 1000 };
/** The caller's own account pays (collaboration is off in this test). */
const OWN_PAYER: Payer = {
  kind: "own",
  account: { accountId: "acc", ownerType: "user" },
  team: null,
  run: (fn) => fn({} as never),
};

/* ── Moe's own turn: scripted ── */
const moeCalls: CallOpts[] = [];
let script: Msg[] = [];
const reply = (message: Msg, model: CallOpts["model"]): CallResult => ({
  message,
  finish: "stop",
  host: "fireworks",
  model,
  ms: 1,
  inTok: 10,
  cachedTok: 0,
  outTok: 5,
  thinkTok: 0,
  usd: 0.0001,
});
vi.mock("../../../moe-next/llm.js", () => ({
  chat: vi.fn(async (o: CallOpts) => {
    moeCalls.push({ ...o, messages: [...o.messages] });
    return reply(script.shift() ?? { role: "assistant", content: "Done." }, o.model);
  }),
  chatJSON: vi.fn(async (o: CallOpts) => ({
    data: { results: [], replacements: [] },
    calls: [reply({ role: "assistant", content: "{}" }, o.model)],
  })),
}));

import { ThreadQueue } from "../../../moe-next/filing/queue.js";
import { model, yReport, DOC, type Script } from "../../../moe-next/filing/__tests__/helpers.js";
import { ANSWER_A, TRAIL_SOURCES } from "../../../moe-next/filing/__tests__/trail-fixture.js";
import { runAgentTurn } from "../../../moe-next/run.js";
import { MOE } from "../../../moe-next/agent.js";
import { createFiler, registerFileRoutes } from "../file.js";
import { fileTarget, stateOf } from "../file-store.js";
import type { FilingPort } from "../../../moe-next/filing/port.js";
import {
  fileForcedAnswer,
  forcedInto,
  putAnswer,
  putInReportTurn,
  stillOpenDoc,
  type PutInReportTurn,
} from "../put-in-report.js";
import { addPassage, newEvidence, webSource } from "../../../moe-next/evidence.js";
import {
  ASKED,
  D63_WRITER_MD,
  S9_PAGES,
  SEQ15_CALC_RECORDS,
  SEQ15_CALCS,
  SEQ15_SEGMENTS,
} from "../../../moe-next/filing/__tests__/atlas-copco-record.js";

// The market-size page also holds the EV figure the test answers cite (a figure no cited page holds is left out).
// `moreSources`: a test's own pages beside them (the annual report of the 12 Nov record).
let moreSources: typeof TRAIL_SOURCES = [];
const sources = () => [
  ...TRAIL_SOURCES.map((s) =>
    s.sourceId === "s2"
      ? { ...s, bodyText: `${s.bodyText ?? ""} The global EV market reached $18.2B in 2025.` }
      : s
  ),
  ...moreSources,
];
const logged: { obj: Record<string, unknown>; msg: string }[] = [];
const fastify = {
  db: {},
  log: {
    info: (obj: Record<string, unknown>, msg: string) => logged.push({ obj, msg }),
    warn: () => undefined,
    error: () => undefined,
  },
  ensureUserBillingAccount: async () => undefined,
} as unknown as FastifyInstance;
const request = { authUser: { id: "u", activeOrgId: null } } as unknown as FastifyRequest;

/** An ordinary answer, cited. */
const SIZE_ANSWER = {
  role: "assistant" as const,
  segments: [
    { type: "text", text: "The global EV market reached $18.2B in 2025" },
    { type: "cite", sourceIds: ["s2"] },
    { type: "text", text: "." },
  ],
  toolCalls: [],
};
const user = (text: string) => ({
  role: "user" as const,
  segments: [{ type: "text", text }],
  toolCalls: [],
});

let report: ReturnType<typeof yReport>;
/** F1: the workspace's simpledocs, as the filer lists them (id and title). */
let workspaceDocs: { id: string; title: string }[] = [];
/** A second simpledoc open beside the chat (11 Nov): the filing port serves both. Null: the one report alone. */
let portOverride: FilingPort | null = null;
let filingModel: ReturnType<typeof model>;

/** The chat voice's line for a refused filing; null = the voice has none (its call fails), so code's line stands. */
let voiceLine: string | null = null;

function setup(filingScript?: Script) {
  moreSources = [];
  voiceLine = null;
  portOverride = null;
  workspaceDocs = [];
  rows = [];
  seqNext = 1;
  moeCalls.length = 0;
  logged.length = 0;
  script = [];
  recordUsageEvent.mockClear();
  settleUsageForRun.mockClear();
  billing.unmetered = false;
  gate = { plan: "payg", trialEndsAt: null, hasPurchased: true, balanceCredits: 1000 };
  report = yReport("", "w");
  filingModel = model(
    filingScript ?? {
      planner: {
        changes: [
          {
            kind: "add_section",
            afterSid: null,
            title: "Market size",
            level: 2,
            label: "Add Market size",
            uses: ["A1"],
          },
        ],
        next: [],
      },
    }
  );
  return createFiler(fastify, {
    call: filingModel,
    docPort: () => portOverride ?? report.port,
    queue: new ThreadQueue(),
    skipApiKeyCheck: true,
    simpledocs: async () => workspaceDocs,
    fastCall: async (o) => {
      if (voiceLine === null) throw new Error("no voice in this test");
      return {
        message: { role: "assistant", content: voiceLine },
        finish: "stop",
        host: "together",
        model: o.model,
        ms: 100,
        inTok: 200,
        cachedTok: 0,
        outTok: 15,
        thinkTok: 0,
        usd: 0.00002,
      };
    },
  });
}

const state = () => stateOf(rows).state;
const filings = () =>
  rows.flatMap((r) => r.toolCalls.filter((t) => t.name === "moe_file").map((t) => t.output));

describe("put_in_report: the replay (staging thread, 12 Oct)", () => {
  it('"Send the toc to a simple.doc": Moe files its previous answer, a numbered list, as an ordinary answer', async () => {
    const filer = setup();
    push(user("Give me a table of contents for a US market entry report."));
    const a = push({ role: "assistant", segments: ANSWER_A.segments, toolCalls: [] });
    const q = push(user("Send the toc to a simple.doc"));

    const emitted: { messageId?: string; current: boolean; filing: unknown }[] = [];
    const turn = putInReportTurn(fastify, filer, request, {
      threadId: THREAD.id,
      questionSeq: q.sequenceNum,
      message: "Send the toc to a simple.doc",
      openDocumentId: null,
      emit: (out) => emitted.push(out),
      step: () => undefined,
    });
    script = [
      {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "p1",
            type: "function",
            function: { name: "put_in_report", arguments: JSON.stringify({ answer: "previous" }) },
          },
        ],
      },
      {
        role: "assistant",
        content: "Your list is now in the report.",
      },
    ];
    const done = await runAgentTurn({
      agent: MOE,
      question: "Send the toc to a simple.doc",
      depth: "quick",
      putInReport: turn.tool,
    });

    // Filed as any answer is: where the planner put it, never one part per line of the list.
    const md = report.md();
    const headings = [...md.matchAll(/^## (.+)$/gm)].map((m) => m[1]!.trim());
    expect(headings.filter((h) => h !== "Sources")).toEqual(["Market size"]);
    expect(state().documentId).toBe(DOC);

    // The line Moe was given, and the line under answer A (not under this turn's answer).
    const toolReply = String(moeCalls[1]!.messages.find((m) => m.role === "tool")?.content);
    expect(toolReply).toMatch(
      /^Started a new simpledoc, ".+"\. Filed in ".+": new part Market size\b.*\.$/
    );
    expect(emitted).toEqual([expect.objectContaining({ messageId: a.id, current: false })]);
    expect(emitted[0]!.filing).toMatchObject({ forMessageId: a.id });
    expect(emitted[0]!.filing).not.toHaveProperty("fromList");
    const paid = filingModel.calls.length;
    // Moe's answer has nothing to paste.
    expect(done.answer).not.toMatch(/paste|copy/i);

    // The answer is saved; then the filing after each answer adds nothing (no model call): nothing goes in twice.
    const answer = push({
      role: "assistant",
      segments: [{ type: "text", text: done.answer }],
      toolCalls: [],
    });
    await turn.finish(answer);
    expect(state().consumedThroughSeq).toBe(answer.sequenceNum);
    const after = await filer.fileNow(request, {
      thread: THREAD,
      documentId: DOC,
      forceSeq: null,
      createdReport: false,
      billing: { unmetered: false, charged: true, accountId: "acc", payer: OWN_PAYER },
    });
    expect(after).toBeNull();
    expect(filingModel.calls).toHaveLength(paid);
    expect(filings()).toHaveLength(1);
  });
});

describe("put_in_report: the same as the buttons", () => {
  it("another answer is a forced filing, metered once; with no report one is made first", async () => {
    const filer = setup();
    push(user("How big is the EV market?"));
    const a = push(SIZE_ANSWER);
    const out = await putAnswer(fastify, filer, request, {
      thread: THREAD,
      seq: a.sequenceNum,
      openDocumentId: null,
    });
    expect(out.stored?.filing).toMatchObject({
      createdReport: true,
      forMessageId: a.id,
      entries: [expect.objectContaining({ kind: "new_part", where: "Market size" })],
    });
    expect(out.line).toMatch(
      /^Started a new simpledoc, ".+"\. Filed in ".+": new part Market size with .+\.$/
    );
    expect(report.md()).toMatch(
      /## Market size\n\nThe global EV market reached \$18\.2B .*\[\[1\]\]\(https:\/\/example\.com\/market-size\)/
    );
    // Each paid call of the filing recorded once, settled once (as POST /moe/file does).
    const paid = filingModel.calls.length;
    expect(paid).toBeGreaterThan(0);
    expect(recordUsageEvent).toHaveBeenCalledTimes(paid);
    expect(settleUsageForRun).toHaveBeenCalledTimes(1);
    expect(state()).toMatchObject({ documentId: DOC, consumedThroughSeq: a.sequenceNum });
  });

  it("an empty balance: nothing is added, the line says why, no report is made", async () => {
    const filer = setup();
    gate = { ...gate, balanceCredits: 0 };
    push(user("How big is the EV market?"));
    const a = push(SIZE_ANSWER);
    const out = await putAnswer(fastify, filer, request, {
      thread: THREAD,
      seq: a.sequenceNum,
      openDocumentId: null,
    });
    expect(out.line).toBe("Your balance is empty, so nothing was added.");
    expect(out.stored?.filing).toMatchObject({ notFiled: out.line, forMessageId: a.id });
    expect(filingModel.calls).toHaveLength(0);
    expect(state().documentId).toBeNull();
    expect(state().consumedThroughSeq).toBe(0);
  });

  it("an empty balance, in the chat voice's words when it has them", async () => {
    const filer = setup();
    voiceLine = "Nothing went into the report: your balance is empty.";
    gate = { ...gate, balanceCredits: 0 };
    push(user("How big is the EV market?"));
    const a = push(SIZE_ANSWER);
    const out = await putAnswer(fastify, filer, request, {
      thread: THREAD,
      seq: a.sequenceNum,
      openDocumentId: null,
    });
    expect(out.line).toBe("Nothing went into the report: your balance is empty.");
    expect(out.stored?.filing).toMatchObject({ notFiled: out.line, forMessageId: a.id });
    expect(filingModel.calls).toHaveLength(0);
  });

  it("a filing Moe makes in a turn is charged to that turn's question; a button's filing is its own ask (walk 11 Nov)", async () => {
    const filer = setup();
    push(user("Size the EV market and put it in the report"));
    const q = rows[0]!;
    const turn = putInReportTurn(fastify, filer, request, {
      threadId: THREAD.id,
      questionSeq: q.sequenceNum,
      message: "Size the EV market and put it in the report",
      openDocumentId: null,
      emit: () => undefined,
      step: () => undefined,
    });
    await turn.tool({ answer: "this" });
    const answer = push(SIZE_ANSWER);
    await turn.finish(answer);
    const asksOf = () =>
      (
        recordUsageEvent.mock.calls as unknown as Array<[unknown, { metadata?: { ask?: string } }]>
      ).map((c) => c[1].metadata?.ask);
    expect(asksOf().length).toBeGreaterThan(0);
    // One question, one Billing row: the filing's charge carries the question's ask (asks.ts turnAsk), as the answer's do.
    expect(new Set(asksOf())).toEqual(new Set([`${THREAD.id}:turn-${q.sequenceNum}`]));

    recordUsageEvent.mockClear();
    push(user("And the battery market?"));
    const b = push({ ...SIZE_ANSWER });
    await putAnswer(fastify, filer, request, {
      thread: THREAD,
      seq: b.sequenceNum,
      openDocumentId: DOC,
    });
    expect(asksOf().length).toBeGreaterThan(0);
    for (const ask of asksOf()) expect(ask).toMatch(new RegExp(`^${THREAD.id}:filing:`));
  });

  it("no such answer: nothing is added, said plainly", async () => {
    const filer = setup();
    const q = push(user("Put your last answer in the report"));
    const emitted: unknown[] = [];
    const turn = putInReportTurn(fastify, filer, request, {
      threadId: THREAD.id,
      questionSeq: q.sequenceNum,
      message: "Put your last answer in the report",
      openDocumentId: null,
      emit: (o) => emitted.push(o),
      step: () => undefined,
    });
    expect(await turn.tool({ answer: "previous" })).toEqual({
      text: "There is no such answer in this chat, so nothing was added.",
      step: undefined,
    });
    expect((await turn.tool({ answer: "the table" })).text).toMatch(/^Say which answer/);
    expect(emitted).toEqual([]);
    expect(filings()).toHaveLength(0);
  });

  it('"this": the answer is filed once, after it is saved, in place of the filing after each answer', async () => {
    const filer = setup();
    push(user("Size the EV market and put it in the report"));
    const q = rows[0]!;
    const emitted: { messageId?: string; current: boolean }[] = [];
    const turn = putInReportTurn(fastify, filer, request, {
      threadId: THREAD.id,
      questionSeq: q.sequenceNum,
      message: "Size the EV market and put it in the report",
      openDocumentId: null,
      emit: (o) => emitted.push(o),
      step: () => undefined,
    });
    const told = await turn.tool({ answer: "this" });
    expect(told.text).toMatch(/^This answer goes into the simpledoc as soon as you finish it/);
    expect(filings()).toHaveLength(0);

    const answer = push(SIZE_ANSWER);
    await turn.finish(answer);
    expect(emitted).toEqual([expect.objectContaining({ messageId: answer.id, current: true })]);
    expect(filings()).toHaveLength(1);
    const paid = filingModel.calls.length;
    expect(recordUsageEvent).toHaveBeenCalledTimes(paid);

    // The filing after each answer then has nothing to read: no model call, no second filing.
    const after = await filer.fileNow(request, {
      thread: THREAD,
      documentId: DOC,
      forceSeq: null,
      createdReport: false,
      billing: { unmetered: false, charged: true, accountId: "acc", payer: OWN_PAYER },
    });
    expect(after).toBeNull();
    expect(filingModel.calls).toHaveLength(paid);
    expect(filings()).toHaveLength(1);
  });
});

describe("the button covers the answer it filed (as the tool does)", () => {
  const autoFiling = (filer: ReturnType<typeof setup>) =>
    filer.fileNow(request, {
      thread: THREAD,
      documentId: DOC,
      forceSeq: null,
      createdReport: false,
      billing: { unmetered: false, charged: true, accountId: "acc", payer: OWN_PAYER },
    });

  it('"Add to report": the answer it filed, and older ones, are covered', async () => {
    const filer = setup();
    push(user("An earlier question"));
    push(SIZE_ANSWER);
    push(user("How big is the EV market?"));
    const b = push(SIZE_ANSWER);
    const report2 = await filer.reportFor(request, {
      thread: THREAD,
      messages: rows.map((r) => ({ ...r })),
      sources: TRAIL_SOURCES,
      seq: b.sequenceNum,
      openDocumentId: null,
    });
    expect(report2.ok).toBe(true);
    const stored = await filer.fileNow(request, {
      thread: THREAD,
      documentId: DOC,
      forceSeq: b.sequenceNum,
      createdReport: true,
      billing: { unmetered: false, charged: true, accountId: "acc", payer: OWN_PAYER },
      forMessageId: b.id,
    });
    expect(stored?.filing.entries.length).toBeGreaterThan(0);
    expect(state().consumedThroughSeq).toBe(b.sequenceNum);
    const calls = filingModel.calls.length;
    expect(await autoFiling(filer)).toBeNull();
    expect(filingModel.calls).toHaveLength(calls);
  });
});

/* ── content Moe writes (14 Oct) ── */

const toolCall = (args: Record<string, unknown>): Msg => ({
  role: "assistant",
  content: "",
  tool_calls: [
    {
      id: "p1",
      type: "function",
      function: { name: "put_in_report", arguments: JSON.stringify(args) },
    },
  ],
});

function turnFor(filer: ReturnType<typeof setup>, question: string, before?: string) {
  const q = push(user(question));
  const emitted: { filing: { id: string }; messageId?: string; current: boolean }[] = [];
  const turn = putInReportTurn(fastify, filer, request, {
    threadId: THREAD.id,
    questionSeq: q.sequenceNum,
    message: question,
    ...(before ? { before } : {}),
    openDocumentId: null,
    emit: (o) => emitted.push(o),
    step: () => undefined,
  });
  return { turn, emitted };
}

/** What Moe read this turn: one page. */
function evidence() {
  const ev = newEvidence();
  const s = webSource(ev, { url: "https://example.com/market-size", title: "EV market size" });
  addPassage(ev, s, "The global EV market reached $18.2B in 2025.");
  return ev;
}

const TOC = "1. Executive summary\n2. Market size\n3. Competitors\n4. Recommendation";

describe("put_in_report: content Moe writes", () => {
  it("the replay: a TOC with no report makes the report under Moe's title, one planned part per entry", async () => {
    const filer = setup();
    push(user("I advise a client on US market entry; I provide advisory services via a report."));
    push(SIZE_ANSWER);
    const question = "Let's expand on this. First, can you create a simple.doc with a TOC";
    const { turn, emitted } = turnFor(filer, question);
    script = [
      toolCall({ content: TOC, title: "US market entry" }),
      { role: "assistant", content: "The TOC is in the new report." },
    ];
    const done = await runAgentTurn({
      agent: MOE,
      question,
      depth: "quick",
      putInReport: turn.tool,
    });

    const headings = [...report.md().matchAll(/^## (.+)$/gm)].map((m) => m[1]!.trim());
    expect(headings).toEqual([
      "1 · Executive summary",
      "2 · Market size",
      "3 · Competitors",
      "4 · Recommendation",
    ]);
    expect(report.md().match(/To come/g)).toHaveLength(4);
    expect(state().documentId).toBe(DOC);
    // Code only: no filing model call, nothing metered.
    expect(filingModel.calls).toHaveLength(0);
    expect(recordUsageEvent).not.toHaveBeenCalled();

    const toolReply = String(moeCalls[1]!.messages.find((m) => m.role === "tool")?.content);
    expect(toolReply).toBe(
      'Started a new simpledoc, "US market entry". Filed in "US market entry": 4 new parts with nothing in them ' +
        "yet: 1 · Executive summary, 2 · Market size, 3 · Competitors, 4 · Recommendation."
    );
    // Its line goes under this turn's answer, and names it once the answer is saved (a reload shows it there).
    expect(emitted).toEqual([expect.objectContaining({ current: true })]);
    expect(emitted[0]!.messageId).toBeUndefined();
    const answer = push({
      role: "assistant",
      segments: [{ type: "text", text: done.answer }],
      toolCalls: [],
    });
    await turn.finish(answer);
    expect(filings()).toEqual([
      expect.objectContaining({ forMessageId: answer.id, createdReport: true }),
    ]);
    // Logged with the length of the analyst's message and whether it held the ask words, never the words.
    const line = logged.find((l) => l.msg === "moe: filed")?.obj;
    expect(line).toMatchObject({
      what: "content",
      entries: 4,
      analystChars: question.length,
      askWords: true,
    });
    expect(line).not.toHaveProperty("analyst");
  });

  it("prose content is filed as an answer is: cited figures kept with their source, uncited ones left out", async () => {
    const filer = setup();
    push(user("How big is the EV market?"));
    push(SIZE_ANSWER);
    const { turn } = turnFor(filer, "Write the market size part into the report");
    const out = await turn.tool(
      {
        content:
          "The global EV market reached $18.2B in 2025 [S1.1]. China holds 60% of it. Growth is steady.",
        title: "EV market",
      },
      evidence()
    );
    // A new report under Moe's title; the planner put the part where it fits.
    expect(out.text).toMatch(
      /^Started a new simpledoc, "EV market"\. Filed in "EV market": new part Market size with a paragraph\./
    );
    expect(out.text).toContain("I left out 1 sentence: its figure had no source.");
    // The writers never saw the uncited figure; the report cites the page Moe read.
    expect(filingModel.calls.length).toBeGreaterThan(0);
    for (const c of filingModel.calls)
      expect(c.messages.map((m) => String(m.content)).join("\n")).not.toContain("60%");
    expect(report.md()).toMatch(
      /## Market size\n\nThe global EV market reached \$18\.2B .*\[\[1\]\]\(https:\/\/example\.com\/market-size\)/
    );
    expect(filings()).toEqual([expect.objectContaining({ createdReport: true })]);
    // Metered as the button is.
    expect(recordUsageEvent).toHaveBeenCalledTimes(filingModel.calls.length);
  });

  it("content naming a part of the report goes into that part", async () => {
    const filer = setup();
    push(user("Size the market"));
    push(SIZE_ANSWER);
    const first = turnFor(filer, "Create a simple.doc with a TOC");
    await first.turn.tool({ content: TOC, title: "US market entry" }, newEvidence());
    const { turn } = turnFor(filer, "Now write part 2");
    const out = await turn.tool(
      { content: "The global EV market reached $18.2B in 2025 [S1.1].", part: "2" },
      evidence()
    );
    expect(out.text).toMatch(/Filed in "US market entry": planned part 2 · Market size written/);
    expect(report.md()).toMatch(/## 2 · Market size\n\nThe global EV market reached \$18\.2B/);
    expect(report.md().match(/To come/g)).toHaveLength(3);
  });

  it("an answer and content at once, or content with nothing left: nothing is added, said so Moe can put it right", async () => {
    const filer = setup();
    const { turn, emitted } = turnFor(filer, "Put it in the report");
    expect(await turn.tool({ answer: "previous", content: "x" })).toEqual({
      text: "Give either an answer or content, not both. Nothing was added.",
    });
    const out = await turn.tool({ content: "China holds 60% of it." }, evidence());
    expect(out.text).toBe(
      "Nothing was added. I left out 1 sentence: its figure had no source. What went: “China holds 60% of it”."
    );
    expect(emitted).toEqual([]);
    expect(filings()).toHaveLength(0);
    expect(state().documentId).toBeNull();
  });
});

describe("content's table rows and a writer that found nothing (5 Dec walk)", () => {
  const TABLE = "| Year | Installations |\n| --- | --- |\n| 2025 | 98,000 |";

  // Workspace D setup turn (chat a1f2ddc3): "I left out 1 table row", and an empty table in the simpledoc. T12's rule:
  // a filed table row is never left out.
  it("a one-row table that cites nothing goes in as written, and the line says to check it, once", async () => {
    const filer = setup({
      planner: {
        changes: [
          {
            kind: "add_section",
            afterSid: null,
            title: "Installations",
            level: 2,
            label: "Add Installations",
            uses: ["A1"],
          },
        ],
        next: [],
      },
      writer: () => ({ markdown: TABLE, conflicts: [] }),
    });
    const { turn } = turnFor(filer, "Put the installations table in the simpledoc");
    const out = await turn.tool({ content: TABLE, title: "UK heat pumps" }, newEvidence());
    expect(out.text).toMatch(
      /^Started a new simpledoc, "UK heat pumps"\. Filed in "UK heat pumps"/
    );
    expect(out.text).toContain(
      "I kept 1 table row from the answer as written; the sources cited don't show its figure. Check the table “Year · Installations”."
    );
    expect(out.text).not.toContain("I left out");
    expect(report.md()).toContain("| 2025 | 98,000 |");
    // The writer was given the row.
    expect(JSON.stringify(filingModel.calls.map((c) => c.messages))).toContain("98,000");
  });

  it("a row the writer gave a source column is named once; a row that never went in is not named", async () => {
    const filer = setup({
      planner: {
        changes: [
          {
            kind: "add_section",
            afterSid: null,
            title: "Installations",
            level: 2,
            label: "Add Installations",
            uses: ["A1"],
          },
        ],
        next: [],
      },
      writer: () => ({
        markdown: "| Year | Installations | Source |\n| --- | --- | --- |\n| 2025 | 98,000 | — |",
        conflicts: [],
      }),
    });
    const { turn } = turnFor(filer, "Put the installations table in the simpledoc");
    const out = await turn.tool({ content: TABLE, title: "UK heat pumps" }, newEvidence());
    expect(out.text.match(/I kept 1 table row/g)).toHaveLength(1);
    expect(out.text).not.toMatch(/I kept 2/);

    const other = setup({
      planner: {
        changes: [
          {
            kind: "add_section",
            afterSid: null,
            title: "Installations",
            level: 2,
            label: "Add Installations",
            uses: ["A1"],
          },
        ],
        next: [],
      },
      writer: () => ({ markdown: "Installations rose in 2025.", conflicts: [] }),
    });
    const second = turnFor(other, "Put the installations table in the simpledoc");
    const out2 = await second.turn.tool({ content: TABLE, title: "UK heat pumps" }, newEvidence());
    expect(out2.text).toMatch(/Filed in "UK heat pumps"/);
    expect(out2.text).not.toMatch(/I kept/);
  });

  // R2b guard: the walk's writer, given no material it could use, wrote a refusal that was filed as "a paragraph".
  it("a writer that writes that it found nothing: nothing of it goes in, and the line never says Filed", async () => {
    const filer = setup({
      planner: {
        changes: [
          {
            kind: "add_section",
            afterSid: null,
            title: "Market size",
            level: 2,
            label: "Add Market size",
            uses: ["A1"],
          },
        ],
        next: [],
      },
      writer: () => ({
        markdown:
          "I could not find any figures for this in the material. I have left this section empty until a source is found.",
        conflicts: [],
      }),
    });
    push(user("How big is the EV market?"));
    push(SIZE_ANSWER);
    const { turn, emitted } = turnFor(filer, "Add that to the simpledoc");
    const out = await turn.tool({ answer: "previous", title: "EV market" });
    expect(out.text).toBe(
      'Started a new simpledoc, "EV market". Nothing was added: there was nothing to write.'
    );
    expect(out.text).not.toMatch(/Filed/);
    expect(out).not.toHaveProperty("filed");
    expect(report.md()).not.toMatch(/could not find|left this section empty/);
    expect(emitted.every((e) => !(e.filing as { entries?: unknown[] }).entries?.length)).toBe(true);
  });
});

describe("Moe decides; the analyst's words are on the record, never a gate (11 Nov)", () => {
  /** A turn whose tool tells the Bench's record what it decided, for each call. */
  function recordedTurn(filer: ReturnType<typeof setup>, question: string) {
    const decisions: TraceDecision[] = [];
    const q = push(user(question));
    const turn = putInReportTurn(fastify, filer, request, {
      threadId: THREAD.id,
      questionSeq: q.sequenceNum,
      message: question,
      openDocumentId: null,
      emit: () => undefined,
      step: () => undefined,
      decided: (_args, d) => decisions.push(d),
    });
    return { turn, decisions };
  }

  it("the walk: a brief asked for as a .docx is filed with no listed ask word, and the record warns of it", async () => {
    const filer = setup();
    push(user("How big is the EV market?"));
    push(SIZE_ANSWER);
    const { turn, decisions } = recordedTurn(
      filer,
      "Write a one-page brief on the EV market and give it to me as a .docx."
    );
    const out = await turn.tool(
      { content: "The global EV market reached $18.2B in 2025 [S1.1].", title: "EV market brief" },
      evidence()
    );
    expect(out.text).toMatch(/^Started a new simpledoc/);
    expect(state().documentId).not.toBeNull();
    expect(decisions).toEqual([
      expect.objectContaining({ guard: "askWords", verdict: "warn", matched: null }),
    ]);
    const line = logged.find((l) => l.msg === "moe: filed");
    expect(line?.obj).toMatchObject({ what: "content", askWords: false });
  });

  it("'keep this' and 'save that brief' are not refused: Moe's call files the previous answer", async () => {
    for (const words of ["keep this", "save that brief"]) {
      const filer = setup();
      push(user("How big is the EV market?"));
      const a = push(SIZE_ANSWER);
      const { turn, decisions } = recordedTurn(filer, words);
      const out = await turn.tool({ answer: "previous" });
      expect(out.text, words).toMatch(/^Started a new simpledoc/);
      expect(decisions.at(-1), words).toMatchObject({ guard: "askWords" });
      expect(
        filings().some((f) => (f as { forMessageId?: string }).forMessageId === a.id),
        words
      ).toBe(true);
    }
  });

  it("a message with the ask words is on the record as a pass, with the words it matched", async () => {
    const filer = setup();
    push(user("How big is the EV market?"));
    push(SIZE_ANSWER);
    const { turn, decisions } = recordedTurn(filer, "Put the previous answer in the report");
    await turn.tool({ answer: "previous" });
    expect(decisions).toEqual([
      expect.objectContaining({ guard: "askWords", verdict: "pass", matched: "report" }),
    ]);
  });

  it("a short yes to Moe's own question counts as the ask", async () => {
    const filer = setup();
    push(user("How big is the EV market?"));
    push(SIZE_ANSWER);
    const { turn } = turnFor(filer, "Yes", "Should I put the previous answer in the report?");
    const out = await turn.tool({ answer: "previous" });
    expect(out.text).toMatch(/^Started a new simpledoc/);
  });

  it("a filing the analyst asked for goes through, logged with the length of the analyst's message, not their words", async () => {
    const filer = setup();
    push(user("How big is the EV market?"));
    const a = push(SIZE_ANSWER);
    const question = `Add the previous answer to the report. ${"More detail please. ".repeat(10)}`;
    const { turn, emitted } = turnFor(filer, question);
    const out = await turn.tool({ answer: "previous" });
    expect(out.text).toMatch(/^Started a new simpledoc/);
    expect(emitted).toEqual([expect.objectContaining({ messageId: a.id, current: false })]);
    const line = logged.find((l) => l.msg === "moe: filed");
    expect(line?.obj).toMatchObject({ what: "an earlier answer", entries: 1 });
    expect(line?.obj).toMatchObject({ analystChars: question.length, askWords: true });
    expect(JSON.stringify(logged)).not.toContain("Add the previous answer");
  });
});

/* ── 11 Nov: where new work goes when another simpledoc is open beside a new chat ── */

const OPEN_DOC = "00000000-0000-4000-8000-0000000000e1";
const OPEN_TITLE = "Atlas Copco 5-year revenue model";

/** The analyst's unrelated simpledoc, open beside the chat; the filing port serves it and the new one. */
function openBeside() {
  const open = yReport("## Revenue model\n\nAtlas Copco revenue grows 5% a year.", "w");
  portOverride = {
    ...report.port,
    load: async (id) => {
      const d = await (id === OPEN_DOC ? open.port : report.port).load(id);
      return d.ok && id === OPEN_DOC ? { ...d, title: OPEN_TITLE } : d;
    },
    applySections: (id, body) =>
      (id === OPEN_DOC ? open.port : report.port).applySections(id, body),
  };
  return open;
}

function turnBeside(filer: ReturnType<typeof setup>, question: string) {
  const q = push(user(question));
  const emitted: { filing: { id: string }; messageId?: string; current: boolean }[] = [];
  const decisions: TraceDecision[] = [];
  const turn = putInReportTurn(fastify, filer, request, {
    threadId: THREAD.id,
    questionSeq: q.sequenceNum,
    message: question,
    openDocumentId: OPEN_DOC,
    emit: (o) => emitted.push(o),
    step: () => undefined,
    decided: (_a, d) => decisions.push(d),
  });
  return { turn, emitted, decisions };
}

const ASK =
  "Write a one-page brief on the vacuum pump market in Europe and give it to me as a .docx.";

describe("put_in_report: a new chat with another simpledoc open beside it (11 Nov)", () => {
  it("Moe says neither: nothing is filed, and Moe is told both choices with the open one's title", async () => {
    const filer = setup();
    const open = openBeside();
    const before = open.md();
    push(user("How big is the EV market?"));
    push(SIZE_ANSWER);
    const { turn, decisions } = turnBeside(filer, ASK);
    for (const args of [{ answer: "previous" }, { content: "Text for the brief." }]) {
      const out = await turn.tool(args);
      expect(out.text).toContain(`"${OPEN_TITLE}" is open beside it`);
      expect(out.text).toMatch(/`which_simpledoc`: "open" .* or "new"/);
      expect(out.text).toMatch(/ask them once/);
    }
    expect(decisions.filter((d) => d.guard === "simpledoc").map((d) => d.verdict)).toEqual([
      "refused",
      "refused",
    ]);
    expect(filings()).toHaveLength(0);
    expect(state().documentId).toBeNull();
    expect(open.md()).toBe(before);
    expect(filingModel.calls).toHaveLength(0);
  });

  it('"new": a new simpledoc for this chat under Moe\'s title; the open one is untouched, and the DOCX is of the new one', async () => {
    const filer = setup();
    const open = openBeside();
    const before = open.md();
    push(user("How big is the vacuum pump market in Europe?"));
    push(SIZE_ANSWER);
    const { turn } = turnBeside(filer, ASK);
    // R10: the analyst's words never asked for a new simpledoc, so "new" beside an open one is asked once first.
    const asked = await turn.tool({
      answer: "previous",
      which_simpledoc: "new",
      title: "Vacuum pumps in Europe",
    });
    expect(asked.text).toContain(
      `"${OPEN_TITLE}" (document://${OPEN_DOC}) is open beside the chat`
    );
    expect(filings()).toHaveLength(0);
    const out = await turn.tool({
      answer: "previous",
      which_simpledoc: "new",
      title: "Vacuum pumps in Europe",
      instead_of: `document://${OPEN_DOC}`,
    });
    expect(out.text).toMatch(/^Started a new simpledoc, "Vacuum pumps in Europe"\./);
    expect(filings()[0]).toMatchObject({
      createdReport: true,
      documentId: DOC,
      documentTitle: "Vacuum pumps in Europe",
    });
    expect(open.md()).toBe(before);
    expect(report.md()).toMatch(/## Market size/);
    // The chat's simpledoc is now the new one, with the other still open: the DOCX card is made from it
    // (files.ts dbThread reads fileTarget).
    expect(state().documentId).toBe(DOC);
    expect(fileTarget(state(), OPEN_DOC)).toEqual({ documentId: DOC, adopt: false });

    // "new" again in the same turn goes on into the simpledoc this turn started.
    push(SIZE_ANSWER);
    const again = await turn.tool({ answer: "previous", which_simpledoc: "new" });
    expect(again.text).not.toMatch(/^Started a new simpledoc/);
    expect(filings().at(-1)).toMatchObject({ documentId: DOC, createdReport: false });
  });

  it('"open": filed into the simpledoc open beside the chat, which becomes the chat\'s', async () => {
    const filer = setup();
    const open = openBeside();
    push(user("How big is the EV market?"));
    push(SIZE_ANSWER);
    const { turn } = turnBeside(filer, "Add that to the revenue model");
    const out = await turn.tool({ answer: "previous", which_simpledoc: "open" });
    expect(out.text).toMatch(new RegExp(`^Filed in "${OPEN_TITLE}"`));
    expect(filings()[0]).toMatchObject({ createdReport: false, documentId: OPEN_DOC });
    expect(open.md()).toMatch(/## Market size/);
    expect(report.md()).not.toMatch(/Market size/);
    expect(state().documentId).toBe(OPEN_DOC);
  });

  it('"this": the choice is settled at the call, while Moe can still ask; "new" files the answer into a new one', async () => {
    const filer = setup();
    const open = openBeside();
    const before = open.md();
    const asked = turnBeside(filer, ASK);
    const told = await asked.turn.tool({ answer: "this" });
    expect(told.text).toContain(`"${OPEN_TITLE}" is open beside it`);
    expect(told).not.toHaveProperty("filed");

    const { turn } = turnBeside(filer, ASK);
    const ok = await turn.tool({
      answer: "this",
      which_simpledoc: "new",
      title: "Vacuum pumps",
      instead_of: `document://${OPEN_DOC}`,
    });
    expect(ok.text).toMatch(/^This answer goes into the simpledoc/);
    const answer = push(SIZE_ANSWER);
    await turn.finish(answer);
    expect(filings()[0]).toMatchObject({ createdReport: true, documentTitle: "Vacuum pumps" });
    expect(open.md()).toBe(before);
  });
});

/** Moe's question back after the `which` line (the walk's, word for word): text, no citation, no figure. */
const WHICH_QUESTION = {
  role: "assistant" as const,
  segments: [
    {
      type: "text",
      text:
        `The simpledoc open beside this chat is "${OPEN_TITLE}", which is about Atlas Copco (compressor and vacuum ` +
        "technique revenue). The EV market answer is a different subject — do you want it added there anyway, or in " +
        "a new simpledoc of its own?",
    },
  ],
  toolCalls: [],
};

describe("R2b: the call again after Moe asked where it goes files the answer, never Moe's question (5 Dec walk)", () => {
  /** The walk's chat 2a4549c9: an answer, "Add that…" sent back with the `which` line, Moe's question, the chip. */
  async function askedWhich(filer: ReturnType<typeof setup>, question = WHICH_QUESTION) {
    openBeside();
    push(user("How big is the EV market?"));
    const answer = push(SIZE_ANSWER);
    const ask = turnBeside(filer, "Add that to the simpledoc.");
    const which = await ask.turn.tool({ answer: "previous" });
    expect(which.text).toContain(`"${OPEN_TITLE}" is open beside it`);
    push(question);
    return { answer, ask };
  }
  const said = (text: string) => ({
    role: "assistant" as const,
    segments: [{ type: "text", text }],
    toolCalls: [],
  });

  it('the chip turn\'s "previous" files the answer the first call named, into a new simpledoc', async () => {
    const filer = setup();
    const { answer } = await askedWhich(filer);
    expect(state().heldAnswer).toEqual({
      seq: answer.sequenceNum,
      askedAt: answer.sequenceNum + 1,
    });
    const chip = turnBeside(filer, "Start a new simpledoc for it");
    const out = await chip.turn.tool({
      answer: "previous",
      which_simpledoc: "new",
      title: "EV market 2025",
    });
    expect(out.text).toMatch(
      /^Started a new simpledoc, "EV market 2025"\. Filed in "EV market 2025"/
    );
    expect(chip.emitted).toHaveLength(1);
    expect(chip.emitted[0]!.messageId).toBe(answer.id);
    // The filer wrote from the answer, with its source: never from Moe's question.
    const material = JSON.stringify(filingModel.calls.map((c) => c.messages));
    expect(material).toContain("18.2B");
    expect(material).not.toContain("Atlas Copco (compressor");
    expect(report.md()).toMatch(/## Market size/);
  });

  it('"2 back" in the chip turn names the same answer, as before', async () => {
    const filer = setup();
    const { answer } = await askedWhich(filer);
    const chip = turnBeside(filer, "Start a new simpledoc for it");
    await chip.turn.tool({ answer: "2 back", which_simpledoc: "new", title: "EV market 2025" });
    expect(chip.emitted[0]!.messageId).toBe(answer.id);
  });

  it('a later turn is not held: "previous" there is the newest answer', async () => {
    const filer = setup();
    await askedWhich(filer);
    push(user("Something else: how big is the market in China?"));
    const newer = push(SIZE_ANSWER);
    const later = turnBeside(filer, "Add that to the simpledoc in a new simpledoc");
    await later.turn.tool({ answer: "previous", which_simpledoc: "new", title: "EV in China" });
    expect(later.emitted[0]!.messageId).toBe(newer.id);
  });

  it("the held answer is let go once it is filed (S2)", async () => {
    const filer = setup();
    await askedWhich(filer);
    const chip = turnBeside(filer, "Start a new simpledoc for it");
    await chip.turn.tool({ answer: "previous", which_simpledoc: "new", title: "EV market 2025" });
    expect(state().heldAnswer ?? null).toBeNull();
  });

  it("N5: a hold stays at the end of the asking turn, and goes when the next turn ends without using it", async () => {
    const filer = setup();
    const { answer, ask } = await askedWhich(filer);
    const held = { seq: answer.sequenceNum, askedAt: answer.sequenceNum + 1 };
    // The asking turn ends: its own hold is for the next turn.
    await ask.turn.release(state().heldAnswer ?? null);
    expect(state().heldAnswer).toEqual(held);
    // The next turn files nothing (the analyst asked something else) and ends: the hold goes.
    const next = turnBeside(filer, "Actually, how big is the market in China?");
    await next.turn.release(state().heldAnswer ?? null);
    expect(state().heldAnswer ?? null).toBeNull();
  });

  it("N5: a turn that did not read the state reads it at its end; one that saw no hold reads nothing", async () => {
    const filer = setup();
    await askedWhich(filer);
    const none = turnBeside(filer, "Thanks.");
    // Saw no hold as it began: nothing is read or written.
    await none.turn.release(null);
    expect(state().heldAnswer).not.toBeNull();
    // Not read: read now, and the earlier turn's hold goes.
    await none.turn.release(undefined);
    expect(state().heldAnswer ?? null).toBeNull();
  });

  it("the hold stays while an older answer is filed: only the held one going in lets it go", async () => {
    const filer = setup();
    push(user("How big is the EV market in China?"));
    const older = push(SIZE_ANSWER);
    const { answer } = await askedWhich(filer);
    const chip = turnBeside(filer, "Start a new simpledoc for it");
    await chip.turn.tool({ answer: "3 back", which_simpledoc: "new", title: "EV in China" });
    expect(chip.emitted[0]!.messageId).toBe(older.id);
    expect(state().heldAnswer).toEqual({
      seq: answer.sequenceNum,
      askedAt: answer.sequenceNum + 1,
    });
  });

  // B1 (review of #1401): Moe's question in shapes the length, list and "last sentence" rules missed.
  for (const question of [
    "I can add this to the open simpledoc, UK heat pumps, or start a new one on the German market. Which would you like?",
    "Where should this go?\n\n- **UK heat pumps** (open)\n- a new simpledoc?",
    // S3 (re-review of #1401): a question that ends on a numbered list, with no "?" at the end.
    "Where should it go?\n\n1. UK heat pumps\n2. German market\n3. A new simpledoc",
  ])
    it(`the chip turn files the held answer after the question ${JSON.stringify(question.slice(0, 30))}…`, async () => {
      const filer = setup();
      const { answer } = await askedWhich(filer, said(question));
      const chip = turnBeside(filer, "Start a new simpledoc for it");
      const out = await chip.turn.tool({
        answer: "previous",
        which_simpledoc: "new",
        title: "EV market 2025",
      });
      expect(out.text).toMatch(/^Started a new simpledoc, "EV market 2025"\./);
      expect(chip.emitted[0]!.messageId).toBe(answer.id);
      expect(JSON.stringify(filingModel.calls.map((c) => c.messages))).not.toContain(
        "Which would you like"
      );
    });

  it("Moe's own question in the asking turn is never filed: nothing is added, and Moe hears why", async () => {
    const filer = setup();
    const { answer } = await askedWhich(filer);
    // The held answer is gone (hidden since): "previous" in the chip turn reaches Moe's question alone.
    rows.splice(
      rows.findIndex((r) => r.id === answer.id),
      1
    );
    const ask = turnBeside(filer, "Start a new simpledoc for it");
    const out = await ask.turn.tool({ answer: "previous", which_simpledoc: "new", title: "EV" });
    expect(out.text).toBe(
      "Nothing was added: that message is a question you asked the analyst, not an answer. Name the answer it was " +
        'about by how far back it is ("2 back", "3 back").'
    );
    expect(out).not.toHaveProperty("filed");
    expect(ask.emitted).toHaveLength(0);
    expect(filings()).toHaveLength(0);
    expect(state().documentId).toBeNull();
    expect(filingModel.calls).toHaveLength(0);
  });

  // B2 (review of #1401): real answers with no citation and no figure that close on an offer are filed.
  for (const text of [
    "Revenue grew last year. Would you like me to break it down by region and by quarter for the board?",
    "Yes, it is cheaper to run than a gas boiler in most homes. Do you want the running-cost comparison?",
    "Heat pumps move heat rather than make it, so a home uses far less energy for the same warmth, and they run on " +
      "electricity, which gets cleaner as the grid adds wind and solar. Gas boilers burn fuel on site. The obstacles " +
      "to switching are upfront cost, the number of trained installers and older homes that need insulation before " +
      "a heat pump can keep them warm. Would you like me to go deeper on the costs and the installer shortage and " +
      "then add all of it to the simpledoc as a new part?",
  ])
    it(`a real answer ending on an offer is filed: ${JSON.stringify(text.slice(0, 30))}…`, async () => {
      const filer = setup();
      push(user("Tell me about it."));
      const answer = push(said(text));
      const { turn, emitted } = turnBeside(filer, "Put it in a new simpledoc");
      const out = await turn.tool({ answer: "previous", which_simpledoc: "new", title: "Notes" });
      expect(out.text).not.toMatch(/^Nothing was added: that message is a question/);
      expect(emitted).toHaveLength(1);
      expect(emitted[0]!.messageId).toBe(answer.id);
      expect(filings()).toHaveLength(1);
    });
});

describe("one simpledoc per piece of work: Moe names one, and a new one is checked against the titles (F1)", () => {
  /** A turn in a new chat with nothing open beside it. */
  const turnAlone = (filer: ReturnType<typeof setup>, question: string) => {
    const q = push(user(question));
    return putInReportTurn(fastify, filer, request, {
      threadId: THREAD.id,
      questionSeq: q.sequenceNum,
      message: question,
      openDocumentId: null,
      emit: () => undefined,
      step: () => undefined,
    });
  };
  const ready = () => {
    const filer = setup();
    const earlier = openBeside();
    workspaceDocs = [{ id: OPEN_DOC, title: OPEN_TITLE }];
    push(user("How big is the EV market?"));
    push(SIZE_ANSWER);
    return { filer, earlier };
  };

  it("Moe names a simpledoc of the workspace by its address: it goes in there, and the chat follows it", async () => {
    const { filer, earlier } = ready();
    const turn = turnAlone(filer, "Add that to my Atlas Copco model");
    const out = await turn.tool({ answer: "previous", simpledoc: `document://${OPEN_DOC}` });
    expect(out.text).toMatch(new RegExp(`^Filed in "${OPEN_TITLE}"`));
    expect(filings()[0]).toMatchObject({ createdReport: false, documentId: OPEN_DOC });
    expect(earlier.md()).toMatch(/## Market size/);
    expect(state().documentId).toBe(OPEN_DOC);
  });

  it("an address that is not a simpledoc of the workspace: nothing is filed, and Moe is told", async () => {
    const { filer } = ready();
    const turn = turnAlone(filer, "Add that to my notes");
    const out = await turn.tool({
      answer: "previous",
      simpledoc: "document://00000000-0000-4000-8000-0000000000ff",
    });
    expect(out.text).toMatch(/is not a simpledoc of this workspace/);
    expect(filings()).toHaveLength(0);
    expect(state().documentId).toBeNull();
  });

  it('"new" with the title of one the workspace has (case and punctuation aside): it goes into that one', async () => {
    const { filer } = ready();
    const turn = turnAlone(filer, ASK);
    const out = await turn.tool({
      answer: "previous",
      which_simpledoc: "new",
      title: "atlas copco: 5-year revenue model",
    });
    expect(out.text).not.toMatch(/^Started a new simpledoc/);
    expect(filings()[0]).toMatchObject({ createdReport: false, documentId: OPEN_DOC });
  });

  it("a new one with no word on where, titled as one the workspace has, goes there too", async () => {
    const { filer } = ready();
    const turn = turnAlone(filer, ASK);
    await turn.tool({
      content: "A note for the model.",
      title: "Atlas Copco 5-year revenue model",
    });
    expect(filings().at(-1)).toMatchObject({ documentId: OPEN_DOC });
  });

  it("a close title is asked once; with the analyst's no (`instead_of`) a new one is made", async () => {
    const { filer } = ready();
    const turn = turnAlone(filer, ASK);
    const asked = await turn.tool({
      answer: "previous",
      which_simpledoc: "new",
      title: "Atlas Copco revenue model",
    });
    expect(asked.text).toContain(`called "${OPEN_TITLE}" (document://${OPEN_DOC})`);
    expect(asked.text).toMatch(/Ask the analyst once/);
    expect(filings()).toHaveLength(0);

    const made = await turn.tool({
      answer: "previous",
      which_simpledoc: "new",
      title: "Atlas Copco revenue model",
      instead_of: `document://${OPEN_DOC}`,
    });
    expect(made.text).toMatch(/^Started a new simpledoc, "Atlas Copco revenue model"\./);
    expect(filings()[0]).toMatchObject({ createdReport: true, documentId: DOC });
  });

  it("an unrelated title starts a new one as before", async () => {
    const { filer } = ready();
    const turn = turnAlone(filer, ASK);
    const out = await turn.tool({
      answer: "previous",
      which_simpledoc: "new",
      title: "Vacuum pumps in Europe",
    });
    expect(out.text).toMatch(/^Started a new simpledoc, "Vacuum pumps in Europe"\./);
  });
});

describe("a new simpledoc's title (11 Nov)", () => {
  it("Add to simpledoc on an answer with no heading: never its first sentence, never the analyst's question (R10)", async () => {
    const filer = setup();
    push(user("What was the EV market worth in 2025, and how did it compare with 2024?"));
    const a = push(SIZE_ANSWER);
    const out = await putAnswer(fastify, filer, request, {
      thread: THREAD,
      seq: a.sequenceNum,
      openDocumentId: null,
    });
    expect(out.stored?.filing.documentTitle).toBe("Untitled simpledoc");
  });

  it("an answer with a heading is named by its heading (R10)", async () => {
    const filer = setup();
    push(user("How big is the EV market?"));
    const a = push({
      ...SIZE_ANSWER,
      segments: [{ type: "text", text: "## EV market size\n\n" }, ...SIZE_ANSWER.segments],
    });
    const out = await putAnswer(fastify, filer, request, {
      thread: THREAD,
      seq: a.sequenceNum,
      openDocumentId: null,
    });
    expect(out.stored?.filing.documentTitle).toBe("EV market size");
  });

  it("the first part never repeats the simpledoc's title: the planner is told once, then code names the part", async () => {
    const filer = setup();
    // The planner names the part as the simpledoc ("Market size" is Moe's title here), every time.
    push(user("How big is the EV market?"));
    const a = push(SIZE_ANSWER);
    const out = await putAnswer(fastify, filer, request, {
      thread: THREAD,
      seq: a.sequenceNum,
      openDocumentId: null,
      title: "Market size",
    });
    expect(out.stored?.filing.documentTitle).toBe("Market size");
    const planner = filingModel.calls.filter((c) =>
      String(c.messages[0]?.content).includes("You plan")
    );
    expect(planner).toHaveLength(2);
    expect(String(planner[0]!.messages[1]?.content)).toMatch(/Title: Market size/);
    expect(String(planner[1]!.messages.at(-1)?.content)).toMatch(
      /repeats the simpledoc's own title/
    );
    const headings = [...report.md().matchAll(/^## (.+)$/gm)].map((m) => m[1]!.trim());
    expect(headings.filter((h) => h !== "Sources")).toEqual(["Findings"]);
  });
});

describe("the title rule never costs a filing (11 Nov review)", () => {
  /** A filer whose planner replies are `plan(n)` for the n-th planner call, else the scripted filing model's. */
  const filerWith = (plan: (n: number, o: CallOpts) => CallResult | null) => {
    let n = 0;
    const call = (async (o: CallOpts) => {
      if (String(o.messages[0]?.content ?? "").includes("You plan")) {
        const got = plan(++n, o);
        if (got) return got;
      }
      return filingModel(o);
    }) as typeof filingModel;
    return {
      filer: createFiler(fastify, {
        call,
        docPort: () => report.port,
        queue: new ThreadQueue(),
        skipApiKeyCheck: true,
      }),
      plans: () => n,
    };
  };

  it("a bad second reply never loses the plan: the first stands, its part named by code", async () => {
    setup();
    const { filer, plans } = filerWith((n, o) =>
      n === 2 ? reply({ role: "assistant", content: "not json" }, o.model) : null
    );
    push(user("How big is the EV market?"));
    const a = push(SIZE_ANSWER);
    const out = await putAnswer(fastify, filer, request, {
      thread: THREAD,
      seq: a.sequenceNum,
      openDocumentId: null,
      title: "Market size",
    });
    expect(plans()).toBe(2);
    expect(out.stored?.filing.entries).toEqual([
      expect.objectContaining({ kind: "new_part", where: "Findings" }),
    ]);
    expect(report.md()).toMatch(/## Findings\n\nThe global EV market reached \$18\.2B/);
  });

  it("a part the simpledoc already has under its own title is not renamed, and the planner is not sent back", async () => {
    setup();
    // The simpledoc "EV" (the test port's name) already has a part called "EV".
    report = yReport("## EV\n\nThe market was small in 2020.", "w");
    const { filer, plans } = filerWith(() => null);
    filingModel = model({
      planner: {
        changes: [
          {
            kind: "add_section",
            afterSid: null,
            title: "EV",
            level: 2,
            label: "Add to EV",
            uses: ["A1"],
          },
        ],
        next: [],
      },
    });
    push(user("How big is the EV market?"));
    const a = push(SIZE_ANSWER);
    await putAnswer(fastify, filer, request, {
      thread: THREAD,
      seq: a.sequenceNum,
      openDocumentId: DOC,
    });
    expect(plans()).toBe(1);
    expect(report.md()).not.toMatch(/## Findings/);
  });
});

/* ── 11 Nov: a second simpledoc in the same chat (branching off) ── */

const DOC2 = "00000000-0000-4000-8000-00000000f002";

/** Another cited answer (the scripted writer files the cited figure, whatever the answer). */
const PUMP_ANSWER = SIZE_ANSWER;

/**
 * Two simpledocs behind the filing port: the chat's first (`report`, DOC) and the one "new" starts (DOC2). A third
 * would be a bug (one "new" per switch), so it fails.
 */
function twoDocs() {
  const second = yReport("", "w");
  let made = 0;
  const of = (id: string) => (id === DOC2 ? second.port : report.port);
  portOverride = {
    ...report.port,
    load: (id) => of(id).load(id),
    applySections: (id, body) => of(id).applySections(id, body),
    undoFiling: (id, plan) => of(id).undoFiling(id, plan),
    createSimpleDocFromMarkdown: async (w, t, md) => {
      made++;
      if (made === 1) return report.port.createSimpleDocFromMarkdown(w, t, md);
      if (made === 2) {
        const r = await second.port.createSimpleDocFromMarkdown(w, t, md);
        return r.ok ? { ok: true, documentId: DOC2 } : r;
      }
      return { ok: false, status: 500, error: "a third simpledoc" };
    },
  };
  return { second, made: () => made };
}

/** The filing routes (file.ts), registered on a fake server: Show and Undo by their handlers. */
async function fileRoutes() {
  const handlers = new Map<string, (req: unknown, reply: unknown) => Promise<unknown>>();
  const server = {
    ...fastify,
    authenticate: async () => undefined,
    get: (path: string, _o: unknown, h: never) => handlers.set(`GET ${path}`, h),
    post: (path: string, _o: unknown, h: never) => handlers.set(`POST ${path}`, h),
  } as unknown as FastifyInstance;
  await registerFileRoutes(server, {
    call: filingModel,
    docPort: () => portOverride ?? report.port,
    queue: new ThreadQueue(),
    skipApiKeyCheck: true,
  });
  const call = async (key: string, filingId: string) => {
    const out = { status: 200, body: undefined as unknown };
    const reply = {
      status(c: number) {
        out.status = c;
        return reply;
      },
      send(b: unknown) {
        out.body = b;
        return reply;
      },
    };
    await handlers.get(key)!({ ...request, params: { filingId } }, reply);
    return out as { status: number; body: Record<string, unknown> };
  };
  return {
    show: (id: string) => call("GET /moe/file/:filingId", id),
    undo: (id: string) => call("POST /moe/file/:filingId/undo", id),
  };
}

describe('put_in_report: "new" in a chat that has its own simpledoc (11 Nov, branching off)', () => {
  it("starts a second simpledoc and the chat follows it; Show and Undo on the first one's filing still work; the next add goes to the newest", async () => {
    const filer = setup();
    const { second } = twoDocs();
    push(user("How big is the EV market?"));
    push(SIZE_ANSWER);
    const first = await turnFor(filer, "Keep this").turn.tool({ answer: "previous" });
    expect(first.text).toMatch(/^Started a new simpledoc/);
    expect(state().documentId).toBe(DOC);
    const firstFiling = filings()[0] as { id: string; documentId: string };
    expect(firstFiling.documentId).toBe(DOC);
    const firstMd = report.md();
    expect(firstMd).toMatch(/## Market size/);

    // A new piece of work, branched off in the same chat.
    push(user("Now the vacuum pump market in Europe"));
    push(PUMP_ANSWER);
    const { turn } = turnFor(filer, "Put that in a separate simpledoc");
    const out = await turn.tool({
      answer: "previous",
      which_simpledoc: "new",
      title: "Vacuum pumps in Europe",
    });
    expect(out.text).toMatch(/^Started a new simpledoc, "Vacuum pumps in Europe"\./);
    expect(out.text).not.toMatch(/already has its own|new chat/);
    expect(filings()[1]).toMatchObject({
      createdReport: true,
      documentId: DOC2,
      documentTitle: "Vacuum pumps in Europe",
    });
    expect(second.md()).toMatch(/\$18\.2B/);
    expect(report.md()).toBe(firstMd);
    // The chat follows the newest: the Add to simpledoc button, /update, charts and the DOCX read this.
    expect(state().documentId).toBe(DOC2);
    expect(fileTarget(state(), DOC)).toEqual({ documentId: DOC2, adopt: false });

    // Show and Undo on the first simpledoc's filing: by the filing's own document, not the chat's.
    const routes = await fileRoutes();
    const shown = await routes.show(firstFiling.id);
    expect(shown.body).toMatchObject({ id: firstFiling.id, documentId: DOC });
    const undone = await routes.undo(firstFiling.id);
    expect(undone.status).toBe(200);
    expect(undone.body).toMatchObject({ undone: true, documentId: DOC });
    expect(report.md()).not.toMatch(/\$18\.2B/);
    expect(second.md()).toMatch(/\$18\.2B/);
    expect(state().documentId).toBe(DOC2);

    // The answer of the switching turn is covered: "add everything" puts nothing in twice, in either simpledoc.
    const answer = push({
      role: "assistant",
      segments: [{ type: "text", text: "Done." }],
      toolCalls: [],
    });
    await turn.finish(answer);
    const paid = filingModel.calls.length;
    const again = await filer.fileNow(request, {
      thread: THREAD,
      documentId: DOC2,
      forceSeq: null,
      createdReport: false,
      billing: { unmetered: false, charged: true, accountId: "acc", payer: OWN_PAYER },
    });
    expect(again).toBeNull();
    expect(filingModel.calls).toHaveLength(paid);

    // The next "add that" (no `which_simpledoc`) goes to the newest, and starts nothing.
    push(user("And who sells them?"));
    push(SIZE_ANSWER);
    const count = filings().length;
    const next = await turnFor(filer, "add that").turn.tool({ answer: "previous" });
    // The same figure is in the new simpledoc already: read there, nothing new (never the first one, never a third).
    expect(next.text).toMatch(/^Not added: nothing new for the simpledoc/);
    expect(filings()).toHaveLength(count + 1);
    expect(filings().at(-1)).toMatchObject({ createdReport: false, documentId: DOC2 });
    expect(report.md()).not.toMatch(/\$18\.2B/);
  });

  it('"new" on an answer already filed into the first simpledoc files it into the new one', async () => {
    const filer = setup();
    const { second } = twoDocs();
    push(user("How big is the EV market?"));
    push(SIZE_ANSWER);
    await turnFor(filer, "Keep this").turn.tool({ answer: "previous" });
    expect(state().consumedThroughSeq).toBeGreaterThan(0);
    const out = await turnFor(filer, "Start a fresh simpledoc with that").turn.tool({
      answer: "previous",
      which_simpledoc: "new",
      title: "EV brief",
    });
    expect(out.text).toMatch(/^Started a new simpledoc, "EV brief"\. Filed in "EV brief"/);
    expect(second.md()).toMatch(/\$18\.2B/);
    expect(state().documentId).toBe(DOC2);
  });

  it('"new" twice in the turn that switched goes on into the one it started; "Keep it in the chat" is lifted', async () => {
    const filer = setup();
    const { second, made } = twoDocs();
    push(user("How big is the EV market?"));
    push(SIZE_ANSWER);
    await turnFor(filer, "Keep this").turn.tool({ answer: "previous" });
    // The analyst had said "Keep it in the chat" to the first simpledoc's offer.
    const s = rows.find((r) => r.toolCalls.some((t) => t.name === "moe_file_state"))!;
    s.toolCalls = [
      { ...s.toolCalls[0]!, output: { ...(s.toolCalls[0]!.output as object), offPlanMuted: true } },
    ] as never;
    expect(state().offPlanMuted).toBe(true);
    const before = state().consumedThroughSeq;

    push(user("Vacuum pumps now"));
    push(PUMP_ANSWER);
    const { turn } = turnFor(filer, "Separate simpledoc for this, and add the content too");
    await turn.tool({ answer: "previous", which_simpledoc: "new", title: "Pumps" });
    const more = await turn.tool({ content: TOC, which_simpledoc: "new" });
    expect(made()).toBe(2);
    expect(more.text).not.toMatch(/^Started a new simpledoc/);
    expect(filings().at(-1)).toMatchObject({ documentId: DOC2, createdReport: false });
    expect(second.md()).toMatch(/\$18\.2B/);
    // The switch lifts the earlier simpledoc's "Keep it in the chat"; the covered marker never goes back.
    expect(state().offPlanMuted).toBe(false);
    expect(state().consumedThroughSeq).toBeGreaterThanOrEqual(before);
  });

  it('"this" with "new", then an earlier answer into the new one: no third simpledoc, and the turn files that answer only', async () => {
    const filer = setup();
    const { made } = twoDocs();
    push(user("How big is the EV market?"));
    push(SIZE_ANSWER);
    await turnFor(filer, "Keep this").turn.tool({ answer: "previous" });

    const { turn } = turnFor(filer, "Start a separate simpledoc on pumps with this answer");
    const told = await turn.tool({ answer: "this", which_simpledoc: "new", title: "Pumps" });
    expect(told.text).toMatch(/^This answer goes into the simpledoc/);
    push(PUMP_ANSWER);
    await turn.tool({ answer: "previous", which_simpledoc: "new", title: "Pumps" });
    expect(made()).toBe(2);
    const answer = push(SIZE_ANSWER);
    const filed = filings().length;
    await turn.finish(answer);
    expect(made()).toBe(2);
    // One ask, one filing (staging 12 Nov, round 4a35af2c): the turn put an earlier answer in, so its own reply is
    // not filed as well.
    expect(filings()).toHaveLength(filed);
    expect(filings().at(-1)).toMatchObject({ documentId: DOC2, createdReport: true });
    expect(state().documentId).toBe(DOC2);
  });
});

describe("an answer written at the chat's budget, asked for in the simpledoc (walk 11 Nov)", () => {
  const asked =
    "Research the regulatory drivers in the EU (Ecodesign, F-gas, energy-efficiency rules) that affect industrial vacuum pumps, and put it into the simpledoc";

  const forced = { forcedWrite: true, filedThisTurn: 0, thisAsked: false, message: asked };

  it("is filed by code when the turn could not call the tool and filed nothing", () => {
    expect(fileForcedAnswer(forced)).toBe(true);
  });

  it("is left to Moe when it could call tools, when something was filed, or when nothing was asked", () => {
    expect(fileForcedAnswer({ ...forced, forcedWrite: false })).toBe(false);
    expect(fileForcedAnswer({ ...forced, filedThisTurn: 1 })).toBe(false);
    expect(
      fileForcedAnswer({
        ...forced,
        message: "Research the regulatory drivers in the EU for industrial vacuum pumps",
      })
    ).toBe(false);
  });

  it("Moe's own earlier this (its place and title) is never asked for again over it", async () => {
    expect(fileForcedAnswer({ ...forced, thisAsked: true })).toBe(false);
    const filer = setup();
    push(user(asked));
    const turn = putInReportTurn(fastify, filer, request, {
      threadId: THREAD.id,
      questionSeq: rows[0]!.sequenceNum,
      message: asked,
      openDocumentId: null,
      emit: () => undefined,
      step: () => undefined,
    });
    expect(turn.thisAsked()).toBe(false);
    await turn.tool({ answer: "this", title: "EU rules for vacuum pumps" });
    expect(turn.thisAsked()).toBe(true);
  });

  it('code\'s "this" files the answer once it is saved, charged to the question', async () => {
    const filer = setup();
    push(user(asked));
    const q = rows[0]!;
    const turn = putInReportTurn(fastify, filer, request, {
      threadId: THREAD.id,
      questionSeq: q.sequenceNum,
      message: asked,
      openDocumentId: null,
      emit: () => undefined,
      step: () => undefined,
    });
    // What the orchestrator does when fileForcedAnswer says so, before finish.
    await turn.tool({ answer: "this" });
    const answer = push(SIZE_ANSWER);
    await turn.finish(answer);
    expect(filings()).toHaveLength(1);
  });
});

/* ── staging 12 Nov, thread 8fbc4efa: the answer filed as it is saved ── */
describe("an answer filed as it is saved keeps its worked-out figures (staging 12 Nov, seq 15)", () => {
  const S9 = {
    sourceId: "s9",
    url: "https://www.atlascopcogroup.com/annual-report-2024.pdf",
    title: "Annual report 2024",
    excerpt: null,
    bodyText: S9_PAGES,
  };
  /** The planner files the answer into a part of its own; the writer's reply is the record's (round d63a9b99). */
  const record: Script = {
    planner: {
      changes: [
        {
          kind: "add_section",
          afterSid: null,
          title: "Compressor Technique revenue",
          level: 2,
          label: "Add the revenue table",
          what: "revenue forecasts at 6% growth",
          uses: ["A1"],
        },
      ],
      next: [],
    },
    writer: () => ({ markdown: D63_WRITER_MD, conflicts: [] }),
  };
  const revenueCells = () =>
    report
      .md()
      .split("\n")
      .filter((l) => /^\| 20\d\d \|/.test(l))
      .map((l) => l.split("|")[3]!.trim());

  async function fileSeq15(message: string, calcs?: Parameters<PutInReportTurn["finish"]>[1]) {
    const filer = setup(record);
    moreSources = [S9];
    const q = push(user(message));
    const turn = putInReportTurn(fastify, filer, request, {
      threadId: THREAD.id,
      questionSeq: q.sequenceNum,
      message,
      openDocumentId: null,
      emit: () => undefined,
      step: () => undefined,
    });
    await turn.tool({ answer: "this" });
    // Saved as the record has it when the filing read it: the answer, and no run summary yet.
    const answer = push({ role: "assistant", segments: SEQ15_SEGMENTS as never, toolCalls: [] });
    await turn.finish(answer, calcs);
  }

  it("files the forecast rows with the calculations the answer ran, handed over as it is saved", async () => {
    // No rate in the analyst's words here: only the calculations can back the forecasts.
    await fileSeq15(
      "Make a table of Compressor Technique revenue for 2024–2029 and put it into the simpledoc.",
      {
        calcs: SEQ15_CALCS,
        calcRecords: SEQ15_CALC_RECORDS,
      }
    );
    expect(revenueCells()).toEqual([
      "78,259",
      "82,954.5",
      "87,931.8",
      "93,207.7",
      "98,800.2",
      "104,728.2",
    ]);
  });

  it("files them on the analyst's own rate when no calculation is at hand (the record's words)", async () => {
    await fileSeq15(ASKED["14"]!);
    expect(revenueCells()).toEqual([
      "78,259",
      "82,954.5",
      "87,931.8",
      "93,207.7",
      "98,800.2",
      "104,728.2",
    ]);
  });

  it("leaves out forecasts nothing backs, and keeps the reported figure", async () => {
    await fileSeq15(
      "Make a table of Compressor Technique revenue for 2024–2029 and put it into the simpledoc."
    );
    expect(revenueCells()).toEqual(["78,259", "", "", "", "", ""]);
  });
});

describe("a source document's name is not an ask for the simpledoc (staging 12 Nov, round 4bf88aa2)", () => {
  const forced = { forcedWrite: true, filedThisTurn: 0, thisAsked: false };

  it("never files an answer about the annual report by code", () => {
    expect(fileForcedAnswer({ ...forced, message: ASKED["1"]! })).toBe(false);
    for (const message of [
      "What does the 10-K report say about margins?",
      "Summarise the quarterly report",
      "Which analyst report is most bearish?",
    ])
      expect(fileForcedAnswer({ ...forced, message }), message).toBe(false);
  });

  it("still files when the analyst asks for the simpledoc in any of its words", () => {
    for (const message of [
      "put this in the report",
      "add it to my report",
      "Using the annual report, find the 2024 margin and put it in the report",
      ASKED["14"]!,
    ])
      expect(fileForcedAnswer({ ...forced, message }), message).toBe(true);
  });
});

/* ── staging 12 Nov re-walk after #1106 (thread 152cf6dd) ── */
describe("code's filing of an answer written with no tools says where it goes (round 6ef4ad0c)", () => {
  it("into the simpledoc open beside a chat that has none, as the analyst's 'the simpledoc' means", async () => {
    const filer = setup();
    const open = openBeside();
    const { turn, decisions } = turnBeside(filer, ASKED["14"]!);
    // The record: code's call named no simpledoc, was refused with Moe's question, and nothing went in.
    const refused = await turn.tool({ answer: "this" });
    expect(refused.text).toContain(`"${OPEN_TITLE}" is open beside it`);
    // Now: code says it.
    expect(forcedInto(ASKED["14"]!)).toBe("open");
    const told = await turn.tool({ answer: "this", which_simpledoc: forcedInto(ASKED["14"]!) });
    expect(told.text).toMatch(/^This answer goes into the simpledoc/);
    expect(decisions.at(-1)).toMatchObject({ verdict: "pass" });
    const answer = push(SIZE_ANSWER);
    await turn.finish(answer);
    expect(filings()[0]).toMatchObject({ documentId: OPEN_DOC, createdReport: false });
    expect(open.md()).toMatch(/Market size/);
  });

  it("into a new simpledoc when the analyst's words ask for one", () => {
    expect(forcedInto(ASKED["17"]!)).toBe("new");
    expect(forcedInto(ASKED["20"]!)).toBe("new");
    expect(forcedInto("put it into the simpledoc")).toBe("open");
    expect(forcedInto("Add that Vacuum Technique orders answer to the simpledoc.")).toBe("open");
  });
});

describe("one ask, one filing: a turn that put an earlier answer in never files its own (round 4a35af2c)", () => {
  const ADD_THAT = "Add that Vacuum Technique orders answer to the simpledoc.";

  it('"this" after "previous" in the same turn is refused, and nothing more goes in', async () => {
    const filer = setup();
    push(user("How big is the EV market?"));
    push(SIZE_ANSWER);
    const { turn } = turnFor(filer, ADD_THAT);
    const first = await turn.tool({ answer: "previous" });
    expect(first.text).toMatch(/Filed in/);
    const again = await turn.tool({ answer: "this" });
    expect(again.text).toMatch(/^Nothing more was added: this turn already put that answer/);
    const reply = push({
      role: "assistant",
      segments: [{ type: "text", text: "The orders discussion was added." }],
      toolCalls: [],
    });
    await turn.finish(reply);
    expect(filings()).toHaveLength(1);
  });

  it('"this" asked first, then "previous": the earlier answer was the ask, and "this" is not filed at the end', async () => {
    const filer = setup();
    push(user("How big is the EV market?"));
    push(SIZE_ANSWER);
    const { turn } = turnFor(filer, ADD_THAT);
    await turn.tool({ answer: "this" });
    await turn.tool({ answer: "previous" });
    await turn.finish(push(SIZE_ANSWER));
    expect(filings()).toHaveLength(1);
  });

  it("an earlier answer the first pass put in counts in the correction round's own tool", async () => {
    const filer = setup();
    const q = push(user(ADD_THAT));
    const turn = putInReportTurn(fastify, filer, request, {
      threadId: THREAD.id,
      questionSeq: q.sequenceNum,
      message: ADD_THAT,
      openDocumentId: null,
      emit: () => undefined,
      step: () => undefined,
      filedEarlierAnswer: () => true,
    });
    const out = await turn.tool({ answer: "this" });
    expect(out.text).toMatch(/^Nothing more was added/);
    expect(turn.thisAsked()).toBe(false);
  });

  it("content after it still goes in where Moe names it (a sentence the first filing left out, put back)", async () => {
    const europe = "Europe's EV market reached $4.1B in 2025";
    const filer = setup({
      planner: {
        changes: [
          {
            kind: "add_section",
            afterSid: null,
            title: "Market size",
            level: 2,
            label: "Add Market size",
            uses: ["A1"],
          },
        ],
        next: [],
      },
      // The writer writes what it was given.
      writer: (u) => ({
        markdown: u.includes(europe)
          ? `${europe} [1].`
          : "The global EV market reached $18.2B in 2025 [1].",
        conflicts: [],
      }),
    });
    push(user("How big is the EV market?"));
    push(SIZE_ANSWER);
    const { turn } = turnFor(filer, ADD_THAT);
    await turn.tool({ answer: "previous" });
    const ev = newEvidence();
    const page = webSource(ev, { url: "https://example.com/europe-ev", title: "Europe EV market" });
    addPassage(ev, page, `${europe}.`);
    const out = await turn.tool({ content: `${europe} [S1.1].`, part: "1" }, ev);
    expect(out.text).toMatch(/added to part 1 · Market size/);
    expect(out.text).not.toMatch(/new part/);
    expect(report.md()).toMatch(
      /## Market size\n\nThe global EV market[^\n]*\n\nEurope's EV market reached \$4\.1B/
    );
  });
});

/* ── R10 (staging walk 18 Nov): "Add that table to the simpledoc." made a new simpledoc named by a cut chat sentence ── */

describe("the open simpledoc wins; a new one is named for the work (R10)", () => {
  const R10_ASK = "Add that table to the simpledoc.";
  /** A turn whose doc panel a canvas block hid: the open simpledoc is the active, hidden one. */
  const turnHidden = (filer: ReturnType<typeof setup>, question: string) => {
    const q = push(user(question));
    return putInReportTurn(fastify, filer, request, {
      threadId: THREAD.id,
      questionSeq: q.sequenceNum,
      message: question,
      openDocumentId: null,
      hiddenDocumentId: OPEN_DOC,
      emit: () => undefined,
      step: () => undefined,
    });
  };
  const ready = () => {
    const filer = setup();
    const open = openBeside();
    push(user("Give me UK heat pump installations, 2021-2025, as a table."));
    push(SIZE_ANSWER);
    return { filer, open, before: open.md() };
  };

  it("the canvas hid the doc panel and Moe names no simpledoc: nothing new is made; Moe hears the one that was open", async () => {
    const { filer, open, before } = ready();
    const turn = turnHidden(filer, R10_ASK);
    const out = await turn.tool({ answer: "previous" });
    expect(out.text).toContain(`"${OPEN_TITLE}" is open beside it`);
    expect(filings()).toHaveLength(0);
    expect(state().documentId).toBeNull();
    expect(open.md()).toBe(before);
    const into = await turn.tool({ answer: "previous", which_simpledoc: "open" });
    expect(into.text).toMatch(new RegExp(`^Filed in "${OPEN_TITLE}"`));
    expect(filings()[0]).toMatchObject({ createdReport: false, documentId: OPEN_DOC });
    expect(state().documentId).toBe(OPEN_DOC);
  });

  it('open doc + "add that" + Moe asks "new": refused, and the filing goes into the open doc', async () => {
    for (const hidden of [false, true]) {
      const { filer, open } = ready();
      const turn = hidden ? turnHidden(filer, R10_ASK) : turnBeside(filer, R10_ASK).turn;
      const refused = await turn.tool({ answer: "previous", which_simpledoc: "new" });
      expect(refused.text).toContain(
        `"${OPEN_TITLE}" (document://${OPEN_DOC}) is open beside the chat`
      );
      expect(refused.text).toMatch(/`which_simpledoc`: "open"/);
      expect(filings()).toHaveLength(0);
      expect(state().documentId).toBeNull();
      const into = await turn.tool({ answer: "previous", which_simpledoc: "open" });
      expect(into.text).toMatch(new RegExp(`^Filed in "${OPEN_TITLE}"`));
      expect(filings()[0]).toMatchObject({ createdReport: false, documentId: OPEN_DOC });
      expect(open.md()).toMatch(/Market size/);
      expect(report.md()).not.toMatch(/Market size/);
    }
  });

  it('an explicit "put it in a new simpledoc": a new one under Moe\'s title; the open one is untouched', async () => {
    const { filer, open, before } = ready();
    const turn = turnHidden(filer, "Put that table in a new simpledoc.");
    const out = await turn.tool({
      answer: "previous",
      which_simpledoc: "new",
      title: "UK heat pump installations 2021-2025",
    });
    expect(out.text).toMatch(/^Started a new simpledoc, "UK heat pump installations 2021-2025"\./);
    expect(filings()[0]).toMatchObject({
      createdReport: true,
      documentId: DOC,
      documentTitle: "UK heat pump installations 2021-2025",
    });
    expect(open.md()).toBe(before);
  });

  it("a new one with no title from Moe is never named by the answer's first sentence", async () => {
    const { filer } = ready();
    const turn = turnHidden(filer, "Start a new simpledoc with that table.");
    const out = await turn.tool({ answer: "previous", which_simpledoc: "new" });
    expect(out.text).toMatch(/^Started a new simpledoc, "Untitled simpledoc"\./);
    expect(filings()[0]).toMatchObject({ documentTitle: "Untitled simpledoc" });
  });

  it("content with no title and no heading is named neutrally, not by its first sentence", async () => {
    const filer = setup();
    const q = push(user("Put a note in a new simpledoc."));
    const turn = putInReportTurn(fastify, filer, request, {
      threadId: THREAD.id,
      questionSeq: q.sequenceNum,
      message: "Put a note in a new simpledoc.",
      openDocumentId: null,
      emit: () => undefined,
      step: () => undefined,
    });
    const out = await turn.tool({
      content: "I've confirmed there's no single exact 2021 figure published, just a range.",
    });
    expect(out.text).toMatch(/^Started a new simpledoc, "Untitled simpledoc"\./);
  });

  it("a hidden document counts only when this chat had it open beside it on its previous turn", () => {
    const A = OPEN_DOC;
    const hiddenNow = { docPanelOpen: false, activeDocumentId: A };
    expect(stillOpenDoc({ docPanelOpen: true, activeDocumentId: A }, hiddenNow)).toBe(A);
    // Never seen open in this chat (a new chat, a stale active document): it never counts.
    expect(stillOpenDoc(null, hiddenNow)).toBeNull();
    expect(stillOpenDoc({ docPanelOpen: false, activeDocumentId: A }, hiddenNow)).toBeNull();
    expect(stillOpenDoc({ docPanelOpen: true, activeDocumentId: DOC }, hiddenNow)).toBeNull();
    // Shown now: it is the open one, not a hidden one.
    expect(
      stillOpenDoc(
        { docPanelOpen: true, activeDocumentId: A },
        { docPanelOpen: true, activeDocumentId: A }
      )
    ).toBeNull();
  });

  it('T12: beside an open simpledoc, an unasked "new" titled as another simpledoc of the workspace never lands in that one', async () => {
    // Before T12 (28 Nov) this filed into OTHER: a different simpledoc than the one in play, on "Add that table to the
    // simpledoc." Now the one in play wins; #1167's title match still holds once the analyst asked for a new one.
    const { filer, open, before } = ready();
    const OTHER = "00000000-0000-4000-8000-0000000000e2";
    workspaceDocs = [
      { id: OPEN_DOC, title: OPEN_TITLE },
      { id: OTHER, title: "UK heat pump installations 2021-2025" },
    ];
    const turn = turnHidden(filer, R10_ASK);
    const out = await turn.tool({
      answer: "previous",
      which_simpledoc: "new",
      title: "UK heat pump installations, 2021-2025",
    });
    expect(out.text).toContain(`"${OPEN_TITLE}" (document://${OPEN_DOC}) is open beside the chat`);
    expect(filings()).toHaveLength(0);
    expect(open.md()).toBe(before);
    const asked = turnHidden(filer, "Put it in a new simpledoc");
    await asked.tool({
      answer: "previous",
      which_simpledoc: "new",
      title: "UK heat pump installations, 2021-2025",
    });
    expect(filings()[0]).toMatchObject({ createdReport: false, documentId: OTHER });
    expect(open.md()).toBe(before);
  });

  it("a hidden document that is not a simpledoc of the workspace is ignored: a new chat files as before", async () => {
    const filer = setup();
    const NOT_A_SIMPLEDOC = "00000000-0000-4000-8000-0000000000ff";
    // The port's load refuses it, as file-doc-port.ts does for a deck or a sheet.
    portOverride = {
      ...report.port,
      load: async (id) =>
        id === NOT_A_SIMPLEDOC
          ? { ok: false, status: 404, error: "document_not_found" }
          : report.port.load(id),
    };
    push(user("How big is the EV market?"));
    push(SIZE_ANSWER);
    const q = push(user(R10_ASK));
    const turn = putInReportTurn(fastify, filer, request, {
      threadId: THREAD.id,
      questionSeq: q.sequenceNum,
      message: R10_ASK,
      openDocumentId: null,
      hiddenDocumentId: NOT_A_SIMPLEDOC,
      emit: () => undefined,
      step: () => undefined,
    });
    const out = await turn.tool({ answer: "previous", title: "EV market" });
    expect(out.text).toMatch(/^Started a new simpledoc, "EV market"\./);
  });
});

describe('T12 wrong doc: "new" never leaves the simpledoc in play unless the analyst asked (18 Nov E48, 26 Nov E68)', () => {
  it('a chat with its own simpledoc: Moe\'s "new" on an ask for the simpledoc files nothing, and Moe hears which one is in play', async () => {
    const filer = setup();
    const { second, made } = twoDocs();
    push(user("How big is the EV market?"));
    push(SIZE_ANSWER);
    await turnFor(filer, "Keep this").turn.tool({ answer: "previous" });
    expect(state().documentId).toBe(DOC);
    const count = filings().length;
    const firstMd = report.md();

    push(user("Who sells them?"));
    push(PUMP_ANSWER);
    const { turn } = turnFor(filer, "Add this table to the simpledoc");
    const out = await turn.tool({
      answer: "previous",
      which_simpledoc: "new",
      title: "Add this table to the simpledoc as a new",
    });
    expect(out.text).toMatch(/^Nothing was added yet: this chat's simpledoc is "/);
    expect(out.text).toContain(`(document://${DOC})`);
    expect(out.text).toContain("the analyst did not ask for a new simpledoc");
    expect(made()).toBe(1);
    expect(filings()).toHaveLength(count);
    expect(state().documentId).toBe(DOC);
    expect(report.md()).toBe(firstMd);
    expect(second.md()).toBe("");

    // Once Moe has asked and the analyst chose a new one (`instead_of`), the new one is made.
    const branched = await turn.tool({
      answer: "previous",
      which_simpledoc: "new",
      title: "Vacuum pumps in Europe",
      instead_of: `document://${DOC}`,
    });
    expect(branched.text).toMatch(/^Started a new simpledoc, "Vacuum pumps in Europe"\./);
    expect(state().documentId).toBe(DOC2);
  });

  it('a short "yes" to Moe\'s choice ("…or start a new simpledoc?") is no ask for a new one', async () => {
    const filer = setup();
    twoDocs();
    push(user("How big is the EV market?"));
    push(SIZE_ANSWER);
    await turnFor(filer, "Keep this").turn.tool({ answer: "previous" });
    push(PUMP_ANSWER);
    const { turn } = turnFor(
      filer,
      "yes",
      'Should I add this to "EV market", or start a new simpledoc for it?'
    );
    const out = await turn.tool({ answer: "previous", which_simpledoc: "new", title: "Pumps" });
    expect(out.text).toMatch(/^Nothing was added yet: this chat's simpledoc is "/);
    expect(state().documentId).toBe(DOC);
  });
});
