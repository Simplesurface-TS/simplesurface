/**
 * The jobs area's outputs, through the sites' own functions on fixed fixtures (taken on the code before these reads
 * moved to the store): the offer's report and balance lines (document-agents/offer.ts), the start refusals and the
 * sign-off (lib/file-jobs.ts), the chat-file refusals, the runner's caps and ended notes, the material picked
 * (file-maker/material.ts), the Excel maker's limits and caps (file-maker/loop.ts, job.ts, outcome.ts).
 *
 * Every start ends in a refusal, so no fixture leaves a job running in the background; the runs are runFileJob on a
 * plan of our own, awaited to the end.
 */
import type { FileFormat } from "@simplesurface/shared";
import { blockedReason, buildOffer, lowBalance } from "../../../document-agents/offer.js";
import type { AgentDeps, AgentResult, DocumentAgent } from "../../../document-agents/types.js";
import {
  createOffer,
  endedNote,
  jobCapUsd,
  readJob,
  runFileJob,
  saveCard,
  signOffFor,
  startJob,
  type FileJobRecord,
  type FileOfferRecord,
  type FileServices,
  type JobPlan,
} from "../../../lib/file-jobs.js";
import { offerForThread } from "../../../routes/moe/files.js";
import { gatherMaterial, pickAnswers } from "../../../file-maker/material.js";
import { makeFile, prepareInputs, userPrompt } from "../../../file-maker/loop.js";
import { makeChatFile, makerLimitsOf } from "../../../file-maker/job.js";
import {
  NO_FIGURES,
  outcomeOf,
  resultLine,
  type FileOutcome,
} from "../../../file-maker/outcome.js";
import type { ThreadMessage } from "../../../moe-next/update/material.js";
import type { CallOpts, CallResult } from "../../../moe-next/llm.js";
import type { BoxDriver, BoxRun, BoxSession } from "../../../file-maker/types.js";
import {
  DOC_ID,
  THREAD,
  USER,
  WS,
  fakeServices,
  outlineOfRows,
} from "../../../document-agents/__tests__/helpers.js";
import { json } from "./harness.js";

const NOW = new Date("2026-10-21T10:00:00.000Z");
const svcOf = (over: Parameters<typeof fakeServices>[0] = {}) =>
  fakeServices({ now: () => NOW, ...over });

/** One outline row, as a deck offer stores it. */
const ROW = { id: "r1", title: "The market", from: { answers: [1] }, fromLabel: "From: answer 1" };

const say = (out: unknown) => {
  const o = out as { status?: unknown; error?: unknown; message?: unknown; extra?: unknown };
  return "error" in (o ?? {})
    ? {
        status: o.status,
        error: o.error,
        message: o.message,
        ...(o.extra && (o.extra as { signOff?: unknown }).signOff
          ? { signOff: (o.extra as { signOff: unknown }).signOff }
          : {}),
      }
    : { started: true };
};

/** An offer row as stored, with what each start fixture needs. */
function offerRow(
  over: Partial<FileOfferRecord> & { id: string }
): Omit<FileOfferRecord, "createdAt" | "updatedAt"> {
  return {
    kind: "offer",
    tier: "casual",
    workspaceId: WS,
    userId: USER,
    threadId: THREAD,
    documentId: DOC_ID,
    format: "pptx",
    status: "open",
    estimateUsd: 0.1,
    quoteUsd: 0.12,
    ...over,
    detail: {
      documentTitle: "Coffee pods",
      units: "about 6 slides",
      questions: [],
      partsWithMaterial: 2,
      partsTotal: 3,
      alternatives: [],
      blocked: null,
      balanceUsd: 4.1,
      jobId: null,
      ...over.detail,
    },
  };
}

/** A job row as stored (running), for the runner and the stale read. */
function jobRow(
  over: Partial<FileJobRecord> & { id: string }
): Omit<FileJobRecord, "createdAt" | "updatedAt"> {
  return {
    kind: "job",
    tier: "casual",
    offerId: `offer-of-${over.id}`,
    workspaceId: WS,
    userId: USER,
    threadId: THREAD,
    documentId: null,
    format: "docx",
    status: "running",
    stepIndex: 0,
    estimateUsd: 1,
    quoteUsd: 1.2,
    spentUsd: 0,
    chargedUsd: 0,
    resultDocumentId: null,
    snapshotPath: null,
    snapshotAt: NOW,
    stopRequested: false,
    heartbeatAt: NOW,
    finishedAt: null,
    ...over,
    detail: {
      title: "Coffee pods",
      steps: ["Reading the report", "Writing the file"],
      answers: {},
      onlyPartsWithMaterial: false,
      units: null,
      flags: [],
      fileName: null,
      summary: null,
      endedNote: null,
      spendBySteps: [],
      trace: [],
      ...over.detail,
    },
  };
}

const startAs = (svc: FileServices, offerId: string, answers: Record<string, string> = {}) =>
  startJob(svc, offerId, { userId: USER, answers, onlyPartsWithMaterial: true });

/* ───────────────────────── the offer ───────────────────────── */

const agent = (noun: string, minWords: number) => ({ noun, minWords }) as unknown as DocumentAgent;
const facts = (words: number) => ({
  words,
  quoteUsd: 0,
  balanceUsd: null,
  balanceEnforced: false,
  running: false,
});

function offerLines() {
  return {
    balanceThese: lowBalance(0.05, "these slides"),
    balanceThis: lowBalance(4.1, "this DOCX file"),
    tooShortSlides: blockedReason(agent("slides", 50), facts(3)),
    tooShortWord: blockedReason(agent("DOCX file", 50), facts(3)),
    emptySlides: blockedReason(agent("slides", 1), facts(0)),
    emptyWord: blockedReason(agent("DOCX file", 1), facts(0)),
    notFound: buildOffer({
      offerId: "o1",
      threadId: THREAD,
      documentId: DOC_ID,
      snapshot: null,
      format: "pptx",
      price: (u) => u,
      balanceUsd: 4.1,
      balanceEnforced: true,
      running: false,
    }).blocked,
  };
}

/* ───────────────────────── offers and starts ───────────────────────── */

async function offerRefusals() {
  const { svc } = svcOf();
  const base = {
    threadId: THREAD,
    workspaceId: WS,
    userId: USER,
  };
  // A format no agent makes and the maker does not build.
  const noAgent = await createOffer(svc, {
    ...base,
    documentId: DOC_ID,
    format: "pdf" as FileFormat,
  });
  // No report and no format, on a server with no box (Cloud Run without FILE_BOX_URL).
  const had = process.env.K_SERVICE;
  process.env.K_SERVICE = "qw-probe";
  let noReport: unknown;
  try {
    noReport = await createOffer(svc, { ...base, documentId: null });
  } finally {
    if (had === undefined) delete process.env.K_SERVICE;
    else process.env.K_SERVICE = had;
  }
  const routeNoReport = await offerForThread(svc, { ...base, documentId: null }, "pptx");
  return { noAgent: say(noAgent), noReport: say(noReport), routeNoReport: say(routeNoReport) };
}

async function startRefusals() {
  const out: Record<string, unknown> = {};
  {
    const { svc } = svcOf();
    out.offerGone = say(await startAs(svc, "no-such-offer"));
  }
  {
    const { svc } = svcOf();
    await svc.store.insertOffer(offerRow({ id: "declined", status: "declined" }));
    out.declined = say(await startAs(svc, "declined"));
  }
  {
    // Two files are being made already; past the limit, a format no agent makes is refused next (nothing starts).
    const { svc } = svcOf();
    svc.store.countRunning = async () => 2;
    await svc.store.insertOffer(offerRow({ id: "busy", format: "pdf" as FileFormat }));
    out.tooMany = say(await startAs(svc, "busy"));
  }
  {
    const { svc } = svcOf();
    await svc.store.insertOffer(offerRow({ id: "pdf", format: "pdf" as FileFormat }));
    out.noAgent = say(await startAs(svc, "pdf"));
  }
  {
    const { svc } = svcOf({ loadReport: async () => null });
    await svc.store.insertOffer(offerRow({ id: "gone", format: "docx" }));
    out.reportGone = say(await startAs(svc, "gone"));
  }
  {
    // A 45-row outline (held to 39 rows and the cover): the sign-off, with its cap.
    const { svc } = svcOf();
    const offer = (await createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: DOC_ID,
      format: "pptx",
      hints: { outline: outlineOfRows(45) },
    })) as { offerId: string };
    out.signOff = say(await startAs(svc, offer.offerId));
    // S6: the card was changed elsewhere since this screen read it (a save, then a Start, on an older version).
    await saveCard(svc, offer.offerId, { cardVersion: 0, outline: [{ id: "r1", title: "" }] });
    out.cardChangedSave = say(
      await saveCard(svc, offer.offerId, { cardVersion: 0, outline: [{ id: "r2", title: "" }] })
    );
    out.cardChangedStart = say(
      await startJob(svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: true,
        cardVersion: 0,
      })
    );
  }
  {
    // S6: a card that is no longer open can't be changed.
    const { svc } = svcOf();
    await svc.store.insertOffer(offerRow({ id: "put-away", status: "declined" }));
    out.cardClosed = say(await saveCard(svc, "put-away", { cardVersion: 0, outline: [] }));
  }
  {
    // 3.5.16: a long deck's storyline is the analyst's to edit; a colleague's change to it is refused.
    const { svc } = svcOf();
    const offer = (await createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: DOC_ID,
      format: "pptx",
      hints: { outline: outlineOfRows(20) },
    })) as { offerId: string };
    out.storylineTheirs = say(
      await saveCard(
        svc,
        offer.offerId,
        { cardVersion: 0, outline: [{ id: "r1", title: "" }] },
        "a-colleague"
      )
    );
  }
  {
    // A change card's new slide that names nothing: flagged on the card, and Start waits for it (C3b).
    const { svc } = svcOf();
    const offer = (await createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: null,
      format: "pptx",
      hints: {
        edit: {
          fileId: "00000000-0000-4000-8000-00000000f11e",
          changes: [{ kind: "add", slide: 5, change: "the top players" }],
        },
      },
    })) as { offerId: string };
    out.changeFlagged = say(await startAs(svc, offer.offerId));
  }
  {
    // A change naming a simpledoc part with nothing in it: flagged on the card, and Start waits for it (4 Nov).
    const { svc } = svcOf();
    const offer = (await createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: "00000000-0000-4000-8000-0000000000d0",
      format: "pptx",
      hints: {
        edit: {
          fileId: "00000000-0000-4000-8000-00000000f11e",
          changes: [{ slide: 3, change: "name the suppliers", from: { parts: ["Suppliers"] } }],
        },
      },
    })) as { offerId: string };
    out.slideFlagged = say(await startAs(svc, offer.offerId));
  }
  {
    // The gate says no, with no balance line: the plain one.
    const { svc } = svcOf({
      gate: async () => ({ ok: false, body: { error: "account_paused" } }),
    });
    await svc.store.insertOffer(
      offerRow({
        id: "gated",
        documentId: null,
        detail: { fromChat: true, outline: [ROW] } as never,
      })
    );
    out.gated = say(await startAs(svc, "gated"));
  }
  {
    // Out of budget: the balance line, through the agent's noun.
    const { svc } = svcOf({
      gate: async () => ({ ok: false, body: { error: "out_of_budget" } }),
      balance: async () => ({ balanceUsd: 0.03, enforced: true }),
    });
    await svc.store.insertOffer(
      offerRow({
        id: "broke",
        documentId: null,
        detail: { fromChat: true, outline: [ROW] } as never,
      })
    );
    out.broke = say(await startAs(svc, "broke"));
  }
  return out;
}

async function chatRefusals() {
  const out: Record<string, unknown> = {};
  const material = async () => ({
    answer: "Revenue was 3,454 [1].",
    answerNumbers: [1],
    sources: [],
    uploads: [],
    notes: [],
    usd: 0,
  });
  const maker = { chat: async () => ({}) as never, box: { kind: "fake" } as unknown as BoxDriver };
  {
    const { svc } = svcOf();
    await svc.store.insertOffer(offerRow({ id: "x1", format: "xlsx", documentId: null }));
    out.xlsxNoMaker = say(await startAs(svc, "x1"));
  }
  {
    const { svc } = svcOf({ maker, material });
    await svc.store.insertOffer(offerRow({ id: "x2", format: "xlsx", documentId: null }));
    await svc.store.insertJob(jobRow({ id: "j-x2", offerId: "x2", format: "xlsx" }));
    out.xlsxRunning = say(await startAs(svc, "x2"));
  }
  {
    const { svc } = svcOf({ deckSources: undefined });
    await svc.store.insertOffer(
      offerRow({ id: "s1", documentId: null, detail: { fromChat: true, outline: [ROW] } as never })
    );
    out.slidesNoMaterial = say(await startAs(svc, "s1"));
  }
  {
    const { svc } = svcOf({ material });
    await svc.store.insertOffer(
      offerRow({ id: "s2", documentId: null, detail: { fromChat: true, outline: [ROW] } as never })
    );
    await svc.store.insertJob(jobRow({ id: "j-s2", offerId: "s2", format: "pptx" }));
    out.slidesRunning = say(await startAs(svc, "s2"));
  }
  {
    // A deck's outline: every row removed on the card; a row with nothing to draw on; slides with no outline.
    const { svc } = svcOf();
    await svc.store.insertOffer(
      offerRow({ id: "s3", documentId: null, detail: { fromChat: true, outline: [ROW] } as never })
    );
    out.outlineEmpty = say(
      await startJob(svc, "s3", {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: false,
        outline: [],
      })
    );
    await svc.store.insertOffer(
      offerRow({
        id: "s4",
        documentId: null,
        detail: { fromChat: true, outline: [{ ...ROW, flag: "Nothing to draw on yet." }] } as never,
      })
    );
    out.outlineFlagged = say(await startAs(svc, "s4"));
    out.outlineNeeded = say(
      await createOffer(svc, {
        threadId: THREAD,
        workspaceId: WS,
        userId: USER,
        documentId: DOC_ID,
        format: "pptx",
      })
    );
  }
  return out;
}

/* ───────────────────────── the runner ───────────────────────── */

const MADE: AgentResult = {
  bytes: Buffer.from("PK fake"),
  fileName: "Coffee pods.docx",
  mime: "application/octet-stream",
  units: "1 page",
  flags: [],
  summary: "Made.",
  trace: [],
  resultLine: "Made.",
};

/** Runs one job to its end on `make`; what the row says after, and what `make` saw. */
async function runOn(
  row: ReturnType<typeof jobRow>,
  make: (deps: AgentDeps, seen: Record<string, unknown>) => Promise<AgentResult>
) {
  const { svc } = svcOf();
  const job = (await svc.store.insertJob(row)) as FileJobRecord;
  const seen: Record<string, unknown> = {};
  const plan: JobPlan = {
    steps: row.detail.steps,
    noun: "DOCX file",
    leftOut: [],
    make: (deps) => make(deps, seen),
  };
  await runFileJob(svc, plan, job);
  const after = (await svc.store.getJob(job.id))!;
  return {
    status: after.status,
    chargedUsd: after.chargedUsd,
    endedNote: after.detail.endedNote,
    flags: after.detail.flags,
    resultLine: after.detail.resultLine ?? null,
    seen,
  };
}

async function runner() {
  // A $$ job whose OpenAI call fails: made on the everyday models, and the card says so.
  const fellBack = await runOn(jobRow({ id: "fb", tier: "serious" }), async (deps) => {
    const chat = async (o: CallOpts) => {
      if (o.model === "gpt-6.1-sol") throw new Error("openai: the host did not answer");
      return { message: { role: "assistant", content: "ok" } } as unknown as CallResult;
    };
    await deps.fallback!.chat(chat)({ model: "gpt-6.1-sol", messages: [] });
    deps.onSpend(0.4);
    return MADE;
  });
  // A Word file past 1.5x its estimate (1.55 of 1): the hard stop.
  const hardStop = await runOn(jobRow({ id: "hard" }), async (deps, seen) => {
    deps.onSpend(1.55);
    seen.aborted = deps.signal.aborted;
    deps.signal.throwIfAborted();
    return MADE;
  });
  // Slides stop softly at the limit (1.5); a runaway past twice it (3.05) is aborted.
  const soft = await runOn(
    jobRow({ id: "soft", format: "pptx", detail: { steps: ["Planning", "Writing"] } as never }),
    async (deps, seen) => {
      deps.onSpend(1.6);
      seen.overAt1_6 = deps.overBudget?.() ?? null;
      seen.abortedAt1_6 = deps.signal.aborted;
      deps.onSpend(1.45);
      seen.abortedAt3_05 = deps.signal.aborted;
      return MADE;
    }
  );
  // A signed deck (cap $1.20 with a 20% margin: $1 of provider spend) may spend on to twice that before it stops.
  const signed = await runOn(
    jobRow({
      id: "signed",
      format: "pptx",
      detail: { steps: ["Planning", "Writing"], signedCapUsd: 1.2 } as never,
    }),
    async (deps, seen) => {
      deps.onSpend(2.05);
      seen.overAt2_05 = deps.overBudget?.() ?? null;
      return MADE;
    }
  );
  // A job a restart cut off: read after its beat went stale.
  const { svc } = svcOf();
  await svc.store.insertJob(
    jobRow({ id: "stale", heartbeatAt: new Date(NOW.getTime() - 5 * 60_000) })
  );
  await readJob(svc, "stale");
  const interrupted = (await svc.store.getJob("stale"))!.detail.endedNote;
  const steps = ["Drawing charts", "Checking every figure against its source"];
  return {
    fellBack,
    hardStop,
    soft,
    signed,
    interrupted,
    ended: {
      stop: endedNote("stop", steps, 0, null),
      cap: endedNote("cap", steps, 1, null),
      failed: endedNote("failed", steps, 1, new Error("boom")),
      noSteps: endedNote("stop", [], 3, null),
      saving: endedNote("stop", steps, 3, null, true),
    },
    signOff: {
      39: signOffFor(39),
      40: signOffFor(40),
      45: signOffFor(45, 1.2),
    },
    jobCap: jobCapUsd({ estimateUsd: 1, detail: {} as FileJobRecord["detail"] }),
  };
}

/* ───────────────────────── the material ───────────────────────── */

const text = (t: string) => ({ type: "text", text: t });
const cite = (...ids: string[]) => ({ type: "cite", sourceIds: ids });

const MESSAGES: ThreadMessage[] = [
  { sequenceNum: 1, role: "user", segments: [text("GSK India income?")], toolCalls: [] },
  {
    sequenceNum: 2,
    role: "assistant",
    segments: [text("Income was 379,020 lakh in FY26."), cite("s1")],
    toolCalls: [],
  },
  { sequenceNum: 3, role: "user", segments: [text("And the balance sheet?")], toolCalls: [] },
  {
    sequenceNum: 4,
    role: "assistant",
    segments: [text("Total assets were 427,491 lakh."), cite("s2")],
    toolCalls: [],
  },
  { sequenceNum: 5, role: "user", segments: [text("And cash?")], toolCalls: [] },
  {
    sequenceNum: 6,
    role: "assistant",
    segments: [text("Cash was 12,004 lakh."), cite("s1")],
    toolCalls: [],
  },
  {
    sequenceNum: 7,
    role: "assistant",
    segments: [{ type: "file_offer", offerId: "offer-1" }],
    toolCalls: [],
  },
];

async function materialPicked() {
  const ids = Array.from({ length: 14 }, (_, i) => `t${i + 1}`);
  const many: ThreadMessage[] = [
    { sequenceNum: 1, role: "user", segments: [text("Every source?")], toolCalls: [] },
    {
      sequenceNum: 2,
      role: "assistant",
      segments: [text("Revenue in each of 14 filings."), cite(...ids)],
      toolCalls: [],
    },
  ];
  const sources = ids.map((id, i) => ({
    sourceId: id,
    url: `https://x.test/${i + 1}`,
    title: `Filing ${i + 1}`,
    bodyText: `Revenue ${i + 1}`,
    readStatus: "cut",
  }));
  const reads: string[] = [];
  const got = await gatherMaterial({
    messages: many,
    sessionSources: sources,
    req: { what: "all" },
    offerId: null,
    uploads: [],
    readFull: async (url) => {
      reads.push(url);
      return { text: `Revenue from ${url}`, usd: 0, how: "page" };
    },
  });
  return {
    underOffer: pickAnswers(MESSAGES, {}, "offer-1").numbers,
    newest: pickAnswers(MESSAGES, {}, null).numbers,
    named: pickAnswers(MESSAGES, { answers: [1] }, "offer-1").numbers,
    fullReads: reads.length,
    sourcesKept: got.sources.length,
  };
}

/* ───────────────────────── the Excel maker ───────────────────────── */

const SCRIPT = "```python\nprint('round')\n```";

function fakeChat(usd = 0.02) {
  const calls: { maxTokens?: number; timeoutMs?: number }[] = [];
  const chat = async (o: CallOpts): Promise<CallResult> => {
    calls.push({ maxTokens: o.maxTokens, timeoutMs: o.timeoutMs });
    return {
      message: { role: "assistant", content: SCRIPT },
      finish: "stop",
      host: "together",
      model: o.model,
      ms: 5,
      inTok: 1000,
      cachedTok: 0,
      outTok: 500,
      thinkTok: 0,
      usd,
    } as CallResult;
  };
  return { chat, calls };
}

function boxRun(problems: string[], file = true): BoxRun {
  return {
    exit: file ? 0 : 1,
    timedOut: false,
    seconds: 1,
    stdout: "Built.",
    stderr: "",
    files: file ? [{ name: "orders.xlsx", bytes: Buffer.from("PK fake") }] : [],
    checks: {
      type: "xlsx",
      file: file ? "orders.xlsx" : null,
      problems: problems.map((message) => ({ check: "ties", message })),
      details: {},
    },
  } as unknown as BoxRun;
}

function fakeBox(runs: BoxRun[]): BoxDriver {
  let n = 0;
  return {
    kind: "fake",
    async open() {
      const session: BoxSession = {
        describeInputs: async () => ({}),
        async run() {
          return runs[Math.min(n++, runs.length - 1)]!;
        },
        async close() {},
      };
      return session;
    },
  } as BoxDriver;
}

const INPUT = {
  format: "xlsx" as const,
  request: "Clean this up so I can use it.",
  answer: "Revenue was 3,454 [1].",
  uploads: [],
  sources: [{ n: 1, title: "Annual report", url: "https://example.com/ar.pdf", text: "Revenue" }],
};

async function maker() {
  // Every round finds new problems: the loop goes to its last round.
  const rounds = fakeChat();
  const many = await makeFile(INPUT, {
    chat: rounds.chat,
    box: fakeBox(Array.from({ length: 9 }, (_, i) => boxRun([`problem ${i + 1}`]))),
  });
  // A job whose time limit is longer than one call may wait: the call waits at most the call cap.
  const longJob = fakeChat();
  await makeFile(
    INPUT,
    { chat: longJob.chat, box: fakeBox([boxRun([])]) },
    { timeMs: 2_000_000, maxRounds: 1 }
  );
  // An output allowance just over the least a script needs: a call is made (6,000 today).
  const tight = fakeChat();
  const tightOut = await makeFile(
    INPUT,
    { chat: tight.chat, box: fakeBox([boxRun([])]) },
    { maxTokens: 6_200, maxRounds: 1 }
  );
  // The prompt's inline caps: a long answer, a long text upload, many long sources, the whole budget.
  const big: Parameters<typeof prepareInputs>[0] = {
    format: "xlsx",
    request: "Model it.",
    answer: "a".repeat(40_000),
    uploads: [{ name: "notes.txt", bytes: Buffer.from("n".repeat(20_000)) }],
    sources: Array.from({ length: 22 }, (_, i) => ({
      n: i + 1,
      title: `Source ${i + 1}`,
      url: `https://x.test/${i + 1}`,
      text: "s".repeat(6_000),
    })),
  };
  const prompt = userPrompt(big, prepareInputs(big), {});
  const inline = prompt
    .split("\n")
    .filter((l) => l.startsWith("### "))
    .map((l) => l.replace(/\(\d[\d,]* bytes\)/, "(…)"));
  // The stored outcome keeps at most 40 untraced figures and problems.
  const kept = outcomeOf(
    {
      outcome: "problems-left",
      file: null,
      problemsLeft: Array.from({ length: 45 }, (_, i) => `problem ${i}`),
      untraced: Array.from({ length: 45 }, (_, i) => ({ where: `Orders!D${i + 1}`, value: i })),
      details: {},
      summary: "",
      rounds: [],
      spentUsd: 0,
      trace: [],
      stopNote: null,
    } as never,
    { answers: [1], notes: [] }
  );
  // A workbook with no figures from the inputs, twice: not handed over, and the card says why.
  const noDataRun = boxRun([]);
  noDataRun.checks.problems = [
    { check: "no_data", message: "No figures from the inputs." },
  ] as never;
  const empty = await makeFile(INPUT, { chat: fakeChat().chat, box: fakeBox([noDataRun]) });
  const noFigures: FileOutcome = {
    outcome: "failed",
    untraced: [],
    problemsLeft: [],
    spentUsd: 0,
    rounds: [],
    stopNote: NO_FIGURES,
    answers: [1],
    notes: [],
  };
  return {
    rounds: { outcome: many.outcome, rounds: many.rounds.length, calls: rounds.calls.length },
    callTimeoutMs: longJob.calls[0]?.timeoutMs ?? null,
    tight: { outcome: tightOut.outcome, stopNote: tightOut.stopNote, calls: tight.calls.length },
    inline,
    inlineChars: prompt.length,
    kept: { untraced: kept.untraced.length, problemsLeft: kept.problemsLeft.length },
    noFigures: resultLine(noFigures),
    noFiguresMade: {
      outcome: empty.outcome,
      stopNote: empty.stopNote,
      line: resultLine(outcomeOf(empty, { answers: [1], notes: [] })),
    },
  };
}

/** The tier's limits as the chat file job reads them, and what one call of each tier is given. */
async function makerLimits() {
  const out: Record<string, unknown> = {};
  for (const tier of ["casual", "serious"] as const) {
    const fake = fakeChat(0);
    const deps = {
      onStep: () => {},
      onSpend: () => {},
      signal: new AbortController().signal,
      model: { chatJSON: async () => ({}) },
      tier,
    } as unknown as AgentDeps;
    let failed: string | null = null;
    try {
      await makeChatFile({
        format: "xlsx",
        request: { what: "A workbook of the revenue." },
        title: "Revenue",
        material: async () => ({
          answer: "Revenue was 3,454 [1].",
          answerNumbers: [1],
          sources: [],
          uploads: [],
          notes: [],
          usd: 0,
        }),
        maker: { chat: fake.chat, box: fakeBox([boxRun(["same"], false)]) },
        deps,
        capUsd: 50,
      });
    } catch (err) {
      failed = (err as Error).message;
    }
    out[tier] = { limits: makerLimitsOf(tier), firstCall: fake.calls[0] ?? null, failed };
  }
  return out;
}

export async function composeJobs(): Promise<Record<string, string>> {
  return {
    "offer-lines.txt": json(offerLines()),
    "offer-refusals.txt": json(await offerRefusals()),
    "start-refusals.txt": json(await startRefusals()),
    "chat-refusals.txt": json(await chatRefusals()),
    "runner.txt": json(await runner()),
    "material.txt": json(await materialPicked()),
    "maker.txt": json(await maker()),
    "maker-limits.txt": json(await makerLimits()),
  };
}
