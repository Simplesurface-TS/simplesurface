/**
 * The Document Engine's job runner (lib/file-jobs.ts) on an in-memory store with fake services: no database, no
 * model, no storage. Offer → start (re-checked, gated) → run (heartbeat, Stop, the 1.5× hard stop, settle once on
 * done) → read (a job a restart cut off is failed with nothing charged).
 */
import { describe, expect, it, vi } from "vitest";
import { liveWorkCount, stopLiveWork } from "../live-work.js";
import { fileJobSchema, fileOfferSchema } from "@simplesurface/shared";
import {
  chargeableUsd,
  createOffer,
  fileJobSummary,
  jobCapUsd,
  providerCapFor,
  readJob,
  runFileJob,
  signOffFor,
  startJob,
  stopJob,
  type FileJobRecord,
  type FileServices,
  type NewJob,
} from "../file-jobs.js";
import { briefingOf } from "../../document-agents/briefing.js";
import { AgentError, type AgentDeps, type DocumentAgent } from "../../document-agents/types.js";
import { SLIDE_STEPS, estimateSlidesUsd } from "../../document-agents/pptx.js";
import {
  DOC_ID,
  EMPTY_MD,
  REPORT_MD,
  THREAD,
  USER,
  WS,
  fakeServices,
  outlineOfRows,
  snapshotOf,
} from "../../document-agents/__tests__/helpers.js";

const LONG = REPORT_MD.replace(
  "Private label holds 21%",
  `${"Private label grew in every discounter we checked this year. ".repeat(14)}Private label holds 21%`
);

const offerInput = (format?: "pptx" | "docx" | "xlsx") => ({
  threadId: THREAD,
  workspaceId: WS,
  userId: USER,
  documentId: DOC_ID,
  format,
});

async function settled(svc: FileServices, jobId: string) {
  await vi.waitFor(
    async () => {
      expect((await svc.store.getJob(jobId))!.status).not.toBe("running");
    },
    { timeout: 3_000, interval: 5 }
  );
  return (await svc.store.getJob(jobId))!;
}

/** A deck offer of `rows` outline rows (the cover makes it rows + 1 slides), over the chat's answers. */
const deckInput = (rows: number) => ({
  ...offerInput("pptx"),
  hints: { outline: outlineOfRows(rows) },
});

/* ───────────────────────── offer and start ───────────────────────── */

describe("createOffer", () => {
  it("stores an offer the web can show, with the format the aim suggests", async () => {
    const md = LONG.replace(
      "For the category director. Should we launch, and with whom.",
      "An overview of the market."
    );
    const { svc, mem } = fakeServices({ md });
    const offer = await createOffer(svc, offerInput());
    const shown = fileOfferSchema.parse(offer);
    expect(shown.format).toBe("docx");
    expect(shown.status).toBe("open");
    expect(shown.jobId).toBeNull();
    expect(shown.balanceUsd).toBe(4.1);
    expect(mem.offers.get(shown.offerId)?.kind).toBe("offer");
  });

  it("an aim that suggests slides makes no deck without its outline: Moe agrees one first", async () => {
    const { svc, mem } = fakeServices({ md: LONG });
    expect(await createOffer(svc, offerInput())).toMatchObject({
      status: 422,
      error: "outline_needed",
    });
    expect(await createOffer(svc, offerInput("pptx"))).toMatchObject({
      status: 422,
      error: "outline_needed",
    });
    expect(mem.offers.size).toBe(0);
  });

  it("offers a spreadsheet from the chat at one price (a typical file plus the margin), no questions", async () => {
    const { svc, mem } = fakeServices();
    const offer = fileOfferSchema.parse(await createOffer(svc, offerInput("xlsx")));
    expect(offer).toMatchObject({
      format: "xlsx",
      units: "a workbook",
      questions: [],
      blocked: null,
    });
    // The fake price adds 20% to the provider cost: a typical file is 17.82¢ of model cost. Kept for the start,
    // never sent with the offer (no price before a run).
    expect(offer).not.toHaveProperty("quoteUsd");
    expect(mem.offers.get(offer.offerId)!.quoteUsd).toBe(0.21384);
  });

  it("shows the report as missing when it can't be read", async () => {
    const { svc } = fakeServices({ loadReport: async () => null });
    const offer = fileOfferSchema.parse(await createOffer(svc, offerInput("docx")));
    expect(offer.blocked?.reason).toBe("no_report");
  });
});

describe("sign-off for big decks", () => {
  it("40 slides or more carry a cap: 1.5x the estimate, rounded up to the nearest $0.50; under 40 nothing", () => {
    expect(signOffFor(39)).toBeNull();
    expect(signOffFor(12)).toBeNull();
    expect(signOffFor(40)).toEqual({ capUsd: 1.5, estimateUsd: 0.68, slides: 40, required: true });
    // The most one file holds is 40: a larger ask (45, 100) is the 40-slide sign-off.
    expect(signOffFor(45)).toEqual({ capUsd: 1.5, estimateUsd: 0.68, slides: 40, required: true });
    expect(signOffFor(100)).toEqual({ capUsd: 1.5, estimateUsd: 0.68, slides: 40, required: true });
    expect(signOffFor(Number.NaN)).toBeNull();
  });

  it("with the billing margin the cap is the most the analyst is charged: 1.5x the margined estimate, up to $0.50", () => {
    // 20% margin: 40 slides expect 82¢ charged, so a cap of 1.5 x that, $1.22, rounds up to $1.50.
    expect(signOffFor(40, 1.2)).toEqual({
      capUsd: 1.5,
      estimateUsd: 0.82,
      slides: 40,
      required: true,
    });
    // A margin of 37%: 40 slides expect 93¢ charged, 1.5 x = $1.40, rounds up to $1.50.
    expect(signOffFor(40, 1.37)).toEqual({
      capUsd: 1.5,
      estimateUsd: 0.93,
      slides: 40,
      required: true,
    });
    // A margin under 1 is no margin.
    expect(signOffFor(40, 0.5)).toEqual(signOffFor(40));
  });

  it("the sign-off is sized from the tier's own estimate: casual is the default, serious reads the tier's slides model", () => {
    expect(signOffFor(40, 1.2, "casual")).toEqual(signOffFor(40, 1.2));
    const serious = signOffFor(40, 1.2, "serious")!;
    expect(serious.estimateUsd).toBe(
      Math.round(estimateSlidesUsd(40, "serious") * 1.2 * 100) / 100
    );
    expect(serious.capUsd).toBeGreaterThanOrEqual(1.5 * serious.estimateUsd - 0.01);
    expect(serious.capUsd * 2).toBe(Math.round(serious.capUsd * 2));
  });

  it("the provider-side cap is the signed cap divided by the margin, and never charges above the signed cap", () => {
    expect(providerCapFor(2, 1.2)).toBe(1.666667);
    expect(providerCapFor(1.5, 1)).toBe(1.5);
    for (const [signed, m] of [
      [1.5, 1.2],
      [2, 1.2],
      [2.5, 1.37],
      [3, 1.15],
      [1.5, 1.333333],
    ] as const) {
      const provider = providerCapFor(signed, m);
      // What settle() charges for it: the provider cost times the margin, to 6 places.
      expect(Math.round(provider * m * 1e6) / 1e6).toBeLessThanOrEqual(signed);
      expect(Math.round(provider * m * 1e6) / 1e6).toBeGreaterThan(signed - 0.00001);
    }
    expect(
      jobCapUsd({ estimateUsd: 1, detail: { signedCapUsd: 2 } as FileJobRecord["detail"] }, 1.2)
    ).toBe(1.666667);
  });

  it("every deck's offer carries its cap (rows plus the cover); a Word file's none", async () => {
    const { svc } = fakeServices();
    // 45 rows asked: held to the 39 rows and the cover one set holds.
    const big = fileOfferSchema.parse(await createOffer(svc, deckInput(45)));
    expect(big.signOff).toEqual({ capUsd: 1.5, estimateUsd: 0.82, slides: 40, required: true });
    expect(big.outline).toHaveLength(39);
    expect(big.questions.some((q) => q.id === "slides")).toBe(false);
    // Live 23 Nov: a deck under 40 slides started with no price said. Its card shows the cap too (Start asks no OK).
    const small = fileOfferSchema.parse(await createOffer(svc, deckInput(11)));
    expect(small.signOff).toMatchObject({ slides: 12 });
    expect(small.signOff!.capUsd).toBeGreaterThan(0);
    expect(JSON.stringify(small)).not.toMatch(/quoteUsd/);
    const word = fileOfferSchema.parse(await createOffer(svc, offerInput("docx")));
    expect(word).not.toHaveProperty("signOff");
  });

  it("a 40+ start without the cap is refused 422 sign_off_required, with the sign-off; nothing is read, made or gated", async () => {
    let reads = 0;
    const base = fakeServices();
    const { svc, calls, mem } = fakeServices({
      deckSources: async (q) => {
        reads++;
        return base.svc.deckSources!(q);
      },
    });
    const offer = fileOfferSchema.parse(await createOffer(svc, deckInput(45)));
    const atOffer = reads;
    for (const acceptCapUsd of [undefined, 1, 99]) {
      const refused = await startJob(svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: true,
        ...(acceptCapUsd !== undefined ? { acceptCapUsd } : {}),
      });
      expect(refused).toMatchObject({
        status: 422,
        error: "sign_off_required",
        extra: { signOff: { capUsd: 1.5, estimateUsd: 0.82, slides: 40 } },
      });
    }
    // The sign-off comes before the outline's material is read again, before the gate and before any job.
    expect(reads).toBe(atOffer);
    expect(calls.gate).toEqual([]);
    expect(mem.jobs.size).toBe(0);
  });

  it("the cap is worked out again for the rows kept: fewer rows start as before", async () => {
    const { svc, mem } = fakeServices();
    const offer = fileOfferSchema.parse(await createOffer(svc, deckInput(39)));
    expect(offer.signOff?.slides).toBe(40);
    // Eleven rows kept on the card: nothing to sign.
    const small = fileJobSchema.parse(
      await startJob(svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: true,
        outline: offer.outline!.slice(0, 11).map((r) => ({ id: r.id, title: r.title })),
      })
    );
    expect(mem.jobs.get(small.id)!.detail).not.toHaveProperty("signedCapUsd");
    expect(JSON.parse(mem.jobs.get(small.id)!.detail.answers.outline!)).toHaveLength(11);
    await settled(svc, small.id);
  });

  it("a deck's look goes from the offer to the job; an unknown look at Start is classic", async () => {
    const { svc, mem } = fakeServices();
    const offer = fileOfferSchema.parse(await createOffer(svc, deckInput(5)));
    expect(offer.look).toBe("classic");
    const started = fileJobSchema.parse(
      await startJob(svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: true,
        look: "classic",
      })
    );
    expect(mem.jobs.get(started.id)!.detail.answers.look).toBe("classic");
    await settled(svc, started.id);
    const again = fileOfferSchema.parse(await createOffer(svc, deckInput(5)));
    const odd = fileJobSchema.parse(
      await startJob(svc, again.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: true,
        look: "no-such-look",
      })
    );
    expect(mem.jobs.get(odd.id)!.detail.answers.look).toBe("classic");
    await settled(svc, odd.id);
  });

  it("an accepted cap starts the job, and becomes its hard budget; a 45 sent at Start is made as 40", async () => {
    const { svc, mem } = fakeServices();
    const offer = fileOfferSchema.parse(await createOffer(svc, deckInput(39)));
    // As if stored when a set held more: 45 rows on the record, all sent back at Start.
    const stored = mem.offers.get(offer.offerId)!;
    stored.detail.outline = outlineOfRows(45).map((r, i) => ({
      id: `r${i + 1}`,
      title: r.title,
      from: r.from,
      fromLabel: "From: answer 1",
    }));
    const job = fileJobSchema.parse(
      await startJob(svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: true,
        outline: stored.detail.outline.map((r) => ({ id: r.id, title: r.title })),
        acceptCapUsd: 1.5,
      })
    );
    const row = mem.jobs.get(job.id)!;
    // The 45 sent is made as 40, the most one set holds: 39 rows and the cover.
    expect(JSON.parse(row.detail.answers.outline!)).toHaveLength(39);
    // The stored number is the cap the analyst signed (margin included); the provider-side cap comes from it.
    expect(row.detail.signedCapUsd).toBe(1.5);
    expect(jobCapUsd(row, 1.2)).toBe(1.25);
    await settled(svc, job.id);
  });
});

describe("a signed deck's charge", () => {
  const SIGNED = 2; // the analyst's cap, margin included; the fake billing margin is 20%

  const signedRun = async (spend: number) => {
    const { svc, calls } = fakeServices();
    const base = jobRecord();
    const { job, done } = await run(
      svc,
      fakeAgent(async (deps) => {
        deps.onSpend(spend);
      }),
      { detail: { ...base.detail, signedCapUsd: SIGNED } }
    );
    await done;
    return { end: (await svc.store.getJob(job.id))!, calls };
  };

  it("spend over the cap is charged exactly the signed cap, margin included", async () => {
    // 1.90 of provider spend would be 2.28 with the margin: over the signed 2.00, and under the runaway guard.
    const { end, calls } = await signedRun(1.9);
    expect(end.status).toBe("done");
    expect(end.spentUsd).toBeCloseTo(1.9, 9);
    // settle is asked for the provider cost that, with the margin, is the signed cap; the true spend is kept.
    expect(calls.settle).toEqual([{ jobId: end.id, billedUsd: 1.666667, spentUsd: 1.9 }]);
    expect(end.chargedUsd).toBe(SIGNED);
  });

  it("spend under the cap is charged what it cost, plus the margin, as before", async () => {
    const { end, calls } = await signedRun(0.5);
    expect(end.status).toBe("done");
    expect(calls.settle[0]).toMatchObject({ billedUsd: 0.5, spentUsd: 0.5 });
    expect(end.chargedUsd).toBeCloseTo(0.6, 9);
    expect(end.chargedUsd).toBeLessThan(SIGNED);
  });

  it("spend past twice the provider-side cap stops the slide maker's calls and hands over the file, charged the signed cap", async () => {
    const { end, calls } = await signedRun(4);
    expect(end.status).toBe("done");
    expect(calls.settle).toEqual([{ jobId: end.id, billedUsd: 1.666667, spentUsd: 4 }]);
    expect(end.chargedUsd).toBe(SIGNED);
  });

  it("a runaway (four times the provider-side cap) is stopped and charged the signed cap, never more", async () => {
    const { end, calls } = await signedRun(8);
    expect(end.status).toBe("failed");
    expect(calls.settle).toEqual([{ jobId: end.id, billedUsd: 1.666667, spentUsd: 8 }]);
    expect(end.chargedUsd).toBe(SIGNED);
  });
});

describe("startJob", () => {
  it("Word: saves the snapshot, starts, makes the file, charges nothing", async () => {
    const { svc, calls, mem } = fakeServices();
    const offer = fileOfferSchema.parse(await createOffer(svc, offerInput("docx")));
    const started = await startJob(svc, offer.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
    });
    const job = fileJobSchema.parse(started);
    expect(job.status).toBe("running");
    expect(job.steps).toEqual(["Reading the simpledoc", "Writing the DOCX file"]);
    expect(mem.offers.get(offer.offerId)).toMatchObject({ status: "started" });
    expect(mem.offers.get(offer.offerId)!.detail.jobId).toBe(job.id);
    expect(calls.putFile[0]).toMatchObject({
      path: `workspaces/${WS}/file-jobs/${job.id}/snapshot.json`,
      mime: "application/json",
    });

    const done = await settled(svc, job.id);
    expect(done.status).toBe("done");
    expect(done.chargedUsd).toBe(0);
    expect(calls.settle).toEqual([]);
    expect(calls.addDocument).toEqual(["Coffee pods, Germany.docx"]);
    const view = fileJobSchema.parse(await readJob(svc, job.id));
    expect(view).toMatchObject({
      status: "done",
      documentId: "00000000-0000-4000-8000-0000000000e1",
      fileName: "Coffee pods, Germany.docx",
      units: "3 parts, 56 words",
      chargedUsd: 0,
      reportChangedSince: false,
      endedNote: null,
    });
  });

  it("a deck of an empty simpledoc is no refusal at the offer: its rows say they have nothing to draw on, and Start waits", async () => {
    const { svc, calls } = fakeServices({ md: EMPTY_MD });
    const offer = fileOfferSchema.parse(
      await createOffer(svc, {
        ...offerInput("pptx"),
        hints: { outline: [{ title: "The market", from: { parts: ["Market size"] } }] },
      })
    );
    expect(offer.blocked).toBeNull();
    expect(offer.outline![0]!.flag).toMatch(/^Nothing to draw on yet/);
    expect(
      await startJob(svc, offer.offerId, { userId: USER, answers: {}, onlyPartsWithMaterial: true })
    ).toMatchObject({ status: 422, error: "outline_flagged" });
    expect(calls.gate).toEqual([]);
  });

  it("402 before anything is spent when the gate refuses, with the balance", async () => {
    const { svc, calls, mem } = fakeServices({
      md: LONG,
      balance: async () => ({ balanceUsd: 0.05, enforced: true }),
      gate: async () => ({ ok: false, body: { error: "out_of_budget", balance: 0, required: 3 } }),
    });
    const offer = fileOfferSchema.parse(await createOffer(svc, deckInput(5)));
    const out = await startJob(svc, offer.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: true,
    });
    expect(out).toMatchObject({
      status: 402,
      error: "out_of_budget",
      extra: { balance: 0, required: 3 },
    });
    expect((out as { message: string }).message).toMatch(
      /^Your balance is 5¢, not enough for these slides\. Add funds to make them\.$/
    );
    expect(mem.jobs.size).toBe(0);
    expect(calls.putFile).toEqual([]);
  });

  it("two decks of one simpledoc are two jobs: the simpledoc is their material, not their report", async () => {
    const { svc } = fakeServices({ md: LONG });
    await svc.store.insertJob(jobRecord({ id: "00000000-0000-4000-8000-000000000101" }));
    const offer = fileOfferSchema.parse(await createOffer(svc, deckInput(5)));
    expect(offer.blocked).toBeNull();
    const job = await startJob(svc, offer.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: true,
    });
    expect(job).toMatchObject({ status: "running" });
    await settled(svc, (job as { id: string }).id);
  });

  it("404 for an unknown offer", async () => {
    const { svc } = fakeServices();
    expect(
      await startJob(svc, "00000000-0000-4000-8000-000000000999", {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: false,
      })
    ).toMatchObject({ status: 404 });
  });
});

/* ───────────────────────── the run ───────────────────────── */

function jobRecord(over: Partial<NewJob> = {}): NewJob {
  return {
    id: "00000000-0000-4000-8000-000000000201",
    kind: "job",
    offerId: "00000000-0000-4000-8000-000000000301",
    workspaceId: WS,
    userId: USER,
    threadId: THREAD,
    documentId: DOC_ID,
    format: "pptx",
    status: "running",
    stepIndex: 0,
    estimateUsd: 0.1,
    quoteUsd: 0.12,
    spentUsd: 0,
    chargedUsd: 0,
    resultDocumentId: null,
    snapshotPath: null,
    snapshotAt: new Date("2026-10-08T10:42:00.000Z"),
    stopRequested: false,
    heartbeatAt: new Date(),
    finishedAt: null,
    detail: {
      title: "Coffee pods, Germany",
      steps: SLIDE_STEPS,
      answers: {},
      onlyPartsWithMaterial: true,
      units: null,
      flags: [],
      fileName: null,
      summary: null,
      endedNote: null,
      spendBySteps: [],
      trace: [],
    },
    ...over,
  };
}

/** A slide agent whose work is `work`: it reports steps and spend through the deps like the real one. */
function fakeAgent(work: (deps: AgentDeps) => Promise<void>): DocumentAgent {
  return {
    format: "pptx",
    noun: "slides",
    steps: SLIDE_STEPS,
    minWords: 1,
    skipsEmptyParts: true,
    quote: () => ({ usd: 0.1, units: "about 3 slides" }),
    questions: () => [],
    async make(_b, _a, deps) {
      await work(deps);
      return {
        bytes: Buffer.from("pptx"),
        fileName: "Coffee pods, Germany.pptx",
        mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        units: "3 slides",
        flags: ["1 slide is worth checking: 2."],
        summary: "3 slides from the report.",
        trace: [{ step: "Writers", usd: 0.05, ms: 1 }],
      };
    },
  };
}

const untilAborted = (signal: AbortSignal) =>
  new Promise<void>((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });

async function run(svc: FileServices, agent: DocumentAgent, over: Partial<NewJob> = {}) {
  const job = (await svc.store.insertJob(jobRecord(over))) as FileJobRecord;
  const briefing = briefingOf(snapshotOf(), { skipEmptyParts: true });
  const plan = {
    steps: agent.steps,
    noun: agent.noun,
    leftOut: briefing.leftOut,
    make: (deps: AgentDeps) => agent.make(briefing, {}, deps),
  };
  return { job, done: runFileJob(svc, plan, job) };
}

describe("what a job cost, however it ended", () => {
  /** An unmetered account: nothing charged, the cost at our prices still said. */
  const unmetered = () =>
    fakeServices({
      settle: async (_job, billed) => ({
        chargedUsd: 0,
        costUsd: Math.round(billed * 1.2 * 1e6) / 1e6,
        charged: false,
      }),
    });

  it("done, on an unmetered account: costUsd > 0 and charged false, said once it has ended", async () => {
    const { svc } = unmetered();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const { job, done } = await run(
      svc,
      fakeAgent(async (deps) => {
        deps.onSpend(0.05);
        await held;
      })
    );
    // While it runs the card is told no amount: it would only grow.
    const running = fileJobSchema.parse(await readJob(svc, job.id));
    expect(running).not.toHaveProperty("costUsd");
    release();
    await done;
    const view = fileJobSchema.parse(await readJob(svc, job.id));
    expect(view).toMatchObject({ status: "done", chargedUsd: 0, charged: false });
    expect(view.costUsd).toBeCloseTo(0.06, 9);
  });

  it("stopped and failed jobs carry their cost too", async () => {
    const stoppedSvc = unmetered().svc;
    const stopped = await run(
      stoppedSvc,
      fakeAgent(async (deps) => {
        deps.onSpend(0.04);
        await untilAborted(deps.signal);
      })
    );
    await stopJob(stoppedSvc, stopped.job.id);
    await stopped.done;
    const s = fileJobSchema.parse(await readJob(stoppedSvc, stopped.job.id));
    expect(s).toMatchObject({ status: "stopped", chargedUsd: 0, charged: false });
    expect(s.costUsd).toBeCloseTo(0.048, 9);

    const { svc } = fakeServices();
    const failed = await run(
      svc,
      fakeAgent(async (deps) => {
        deps.onSpend(0.05);
        throw new Error("the model went away");
      })
    );
    await failed.done;
    const f = fileJobSchema.parse(await readJob(svc, failed.job.id));
    // A metered account: the cost is what was charged.
    expect(f).toMatchObject({ status: "failed", charged: true });
    expect(f.costUsd).toBeCloseTo(f.chargedUsd, 9);
    expect(f.costUsd).toBeGreaterThan(0.05);
  });
});

describe("runFileJob", () => {
  it("done: saves the file, settles ONE ledger line for what was spent, and keeps the trace", async () => {
    const { svc, calls } = fakeServices();
    const { job, done } = await run(
      svc,
      fakeAgent(async (deps) => {
        deps.onStep(1);
        deps.onSpend(0.03);
        deps.onStep(2);
        deps.onSpend(0.02);
        await new Promise((r) => setTimeout(r, 20)); // a few heartbeats
      })
    );
    await done;
    const end = (await svc.store.getJob(job.id))!;
    expect(end).toMatchObject({
      status: "done",
      stepIndex: 2,
      resultDocumentId: expect.any(String),
    });
    expect(end.spentUsd).toBeCloseTo(0.05, 9);
    expect(calls.settle).toHaveLength(1);
    expect(calls.settle[0]!.spentUsd).toBeCloseTo(0.05, 9);
    expect(end.chargedUsd).toBeCloseTo(0.06, 9);
    expect(end.detail.spendBySteps[1]).toBeCloseTo(0.03, 9);
    expect(end.detail.spendBySteps[2]).toBeCloseTo(0.02, 9);
    // The maker's own notes only (for the bench): nothing about the parts that still say "To come" (the offer said it).
    expect(end.detail.flags).toEqual(["1 slide is worth checking: 2."]);
    expect(calls.putFile.map((p) => p.path)).toEqual([
      expect.stringMatching(new RegExp(`^workspaces/${WS}/\\d+-Coffee pods, Germany\\.pptx$`)),
    ]);
    const view = fileJobSchema.parse(await readJob(svc, job.id));
    expect(view.chargedUsd).toBeCloseTo(0.06, 9);
    expect(view.units).toBe("3 slides");
  });

  it("every file is charged what it spent, over or under the estimate, never the estimate itself", async () => {
    // An agent that still says it charges its quote is charged its spend all the same (one rule for every format).
    for (const spend of [0.13, 0.04]) {
      const { svc, calls } = fakeServices();
      const agent = {
        ...fakeAgent(async (deps) => {
          deps.onSpend(spend);
        }),
        chargesQuote: true,
      };
      const { job, done } = await run(svc, agent);
      await done;
      const end = (await svc.store.getJob(job.id))!;
      expect(end.status).toBe("done");
      // The estimate (10¢, 12¢ with the margin) only gated the balance: the spend is billed, plus the 20% margin.
      expect(calls.settle).toEqual([{ jobId: job.id, billedUsd: spend, spentUsd: spend }]);
      expect(end.chargedUsd).toBeCloseTo(spend * 1.2, 9);
      expect(end.chargedUsd).not.toBeCloseTo(job.quoteUsd, 9);
      expect(end.spentUsd).toBeCloseTo(spend, 9);
    }
  });

  it("the charge never passes the job's hard budget: the maker's cap for a chat file, 1.5x the estimate otherwise", () => {
    expect(
      jobCapUsd({ estimateUsd: 0.1, detail: { capUsd: 0.5 } as FileJobRecord["detail"] })
    ).toBe(0.5);
    expect(jobCapUsd({ estimateUsd: 0.1, detail: {} as FileJobRecord["detail"] })).toBeCloseTo(
      0.15,
      9
    );
    expect(chargeableUsd(0.062, 0.5)).toBe(0.062);
    expect(chargeableUsd(0.602, 0.5)).toBe(0.5);
    expect(chargeableUsd(0, 0.5)).toBe(0);
    // A file that needs no model (Word from the report) costs nothing.
    expect(
      chargeableUsd(0, jobCapUsd({ estimateUsd: 0, detail: {} as FileJobRecord["detail"] }))
    ).toBe(0);
  });

  it("a file that ends with nothing is charged what it metered (the one billing rule)", async () => {
    const { svc, calls } = fakeServices();
    const agent = {
      ...fakeAgent(async (deps) => {
        deps.onSpend(0.05);
        throw new Error("the model went away");
      }),
      chargesQuote: true,
    };
    const { job, done } = await run(svc, agent);
    await done;
    const end = (await svc.store.getJob(job.id))!;
    expect(end.status).toBe("failed");
    expect(end.chargedUsd).toBe(0.06);
    expect(calls.settle).toEqual([{ jobId: job.id, billedUsd: 0.05, spentUsd: 0.05 }]);
    expect(end.spentUsd).toBeCloseTo(0.05, 9);
  });

  it("progress: the running job says how far its step has got; a new step starts without a count", async () => {
    const { svc } = fakeServices();
    let reached!: () => void;
    const counted = new Promise<void>((r) => (reached = r));
    let finish!: () => void;
    const released = new Promise<void>((r) => (finish = r));
    let nextStep!: () => void;
    const stepped = new Promise<void>((r) => (nextStep = r));
    const { job, done } = await run(
      svc,
      fakeAgent(async (deps) => {
        deps.onStep(2);
        deps.onProgress?.({ done: 0, total: 5 });
        deps.onProgress?.({ done: 2, total: 5 });
        reached();
        await stepped;
        deps.onStep(3);
        await released;
      })
    );
    await counted;
    await vi.waitFor(async () =>
      expect(fileJobSchema.parse(await readJob(svc, job.id))).toMatchObject({
        stepIndex: 2,
        progress: { done: 2, total: 5 },
      })
    );
    nextStep();
    await vi.waitFor(async () => {
      const view = fileJobSchema.parse(await readJob(svc, job.id));
      expect(view.stepIndex).toBe(3);
      expect(view.progress).toBeUndefined();
    });
    finish();
    await done;
    expect((await readJob(svc, job.id))!.progress).toBeUndefined();
  });

  it("Stop: the run ends at once, nothing is saved, and what ran is charged and said", async () => {
    const { svc, calls } = fakeServices();
    let reached!: () => void;
    const atCharts = new Promise<void>((r) => (reached = r));
    const { job } = await run(
      svc,
      fakeAgent(async (deps) => {
        deps.onStep(2);
        deps.onSpend(0.04);
        reached();
        await untilAborted(deps.signal);
      })
    );
    await atCharts;
    const view = fileJobSchema.parse(await stopJob(svc, job.id));
    expect(view).toMatchObject({
      status: "stopped",
      chargedUsd: 0.048,
      documentId: null,
      endedNote: "Stopped while writing the slides.",
    });
    expect(calls.settle).toEqual([{ jobId: job.id, billedUsd: 0.04, spentUsd: 0.04 }]);
    expect(calls.addDocument).toEqual([]);
  });

  it("Stop after make() returns a file but before the row is marked done: stopped, no result", async () => {
    const { svc, calls } = fakeServices();
    const add = svc.addDocument.bind(svc);
    svc.addDocument = async (job, made, storagePath) => {
      await svc.store.requestStop(job.id);
      return add(job, made, storagePath);
    };
    const { job, done } = await run(
      svc,
      fakeAgent(async (deps) => {
        deps.onSpend(0.04);
      })
    );
    await done;
    const end = (await svc.store.getJob(job.id))!;
    expect(end.status).toBe("stopped");
    expect(end.resultDocumentId).toBeNull();
    // The flag stays set: clearing it would race the 1s stop watch.
    expect(end.stopRequested).toBe(true);
    expect(calls.settle).toEqual([{ jobId: job.id, billedUsd: 0.04, spentUsd: 0.04 }]);
    expect(end.chargedUsd).toBeCloseTo(0.048, 9);
    const view = fileJobSchema.parse(await readJob(svc, job.id));
    expect(view.documentId).toBeNull();
    expect(view.status).toBe("stopped");
  });

  it("deck-progress: a deck's card says Saving and shows no Stop; a Stop asked then is ignored and the deck kept (CTO, 8 Dec)", async () => {
    const { svc, calls } = fakeServices();
    let view: ReturnType<typeof fileJobSchema.parse> | undefined;
    const add = svc.addDocument.bind(svc);
    svc.addDocument = async (job, made, storagePath) => {
      // The runner's progress writes land one after another: wait for the "saving" one.
      await vi.waitFor(async () => {
        view = fileJobSchema.parse(await readJob(svc, job.id));
        expect(view.running?.stage).toBe("Saving");
      });
      // Stop from another server (the row's flag), as the heartbeat and the watch read it.
      await svc.store.requestStop(job.id);
      return add(job, made, storagePath);
    };
    const { job, done } = await run(
      svc,
      fakeAgent(async (deps) => {
        deps.onStep(2);
        deps.onProgress?.({ done: 2, total: 3 });
        deps.onSpend(0.04);
      }),
      { detail: { ...jobRecord().detail, answers: { deck: "simpleslides" } } }
    );
    await done;
    // The card hides Stop while it saves.
    expect(view).toMatchObject({ status: "running", saving: true });
    const end = (await svc.store.getJob(job.id))!;
    expect(end.status).toBe("done");
    expect(end.resultDocumentId).not.toBeNull();
    expect(calls.addDocument).toHaveLength(1);
    expect(Date.parse(end.detail.movedAt!)).not.toBeNaN();
    expect(fileJobSchema.parse(await readJob(svc, job.id)).saving).toBeUndefined();
  });

  it("CTO (8 Dec): Stop pressed on a deck being saved is ignored by the server; the finished deck is kept", async () => {
    const { svc } = fakeServices();
    let answered: ReturnType<typeof fileJobSchema.parse> | undefined;
    const add = svc.addDocument.bind(svc);
    svc.addDocument = async (job, made, storagePath) => {
      await vi.waitFor(async () => {
        expect(fileJobSchema.parse(await readJob(svc, job.id)).saving).toBe(true);
      });
      answered = fileJobSchema.parse(await stopJob(svc, job.id));
      return add(job, made, storagePath);
    };
    const { job, done } = await run(
      svc,
      fakeAgent(async (deps) => deps.onSpend(0.04)),
      { detail: { ...jobRecord().detail, answers: { deck: "simpleslides" } } }
    );
    await done;
    expect(answered?.status).toBe("running");
    const end = (await svc.store.getJob(job.id))!;
    expect(end.stopRequested).toBe(false);
    expect(end.status).toBe("done");
    expect(end.resultDocumentId).not.toBeNull();
  });

  it("a deck stopped before its maker returned still stops", async () => {
    const { svc, calls } = fakeServices();
    const { job, done } = await run(
      svc,
      fakeAgent(async (deps) => {
        deps.onSpend(0.04);
        // Asked as the maker finishes: the watch has not read it yet.
        await svc.store.requestStop(jobRecord().id);
      }),
      { detail: { ...jobRecord().detail, answers: { deck: "simpleslides" } } }
    );
    await done;
    const end = (await svc.store.getJob(job.id))!;
    expect(end.status).toBe("stopped");
    expect(end.resultDocumentId).toBeNull();
    expect(calls.addDocument).toEqual([]);
  });

  it("review-1415 B2: a DOCX stopped while it is saved stops as before, its note naming its last step", async () => {
    const { svc } = fakeServices();
    const add = svc.addDocument.bind(svc);
    let view: ReturnType<typeof fileJobSchema.parse> | undefined;
    svc.addDocument = async (job, made, storagePath) => {
      view = fileJobSchema.parse(await readJob(svc, job.id));
      await svc.store.requestStop(job.id);
      return add(job, made, storagePath);
    };
    const { job, done } = await run(
      svc,
      fakeAgent(async (deps) => deps.onStep(2)),
      { format: "docx" }
    );
    await done;
    expect(view?.saving).toBeUndefined();
    const end = (await svc.store.getJob(job.id))!;
    expect(end.status).toBe("stopped");
    expect(end.detail.endedNote).toBe(
      `Stopped while ${SLIDE_STEPS[2]!.charAt(0).toLowerCase()}${SLIDE_STEPS[2]!.slice(1)}.`
    );
  });

  it("Stop from another server: the heartbeat reads it", async () => {
    const { svc, calls } = fakeServices();
    const { job, done } = await run(
      svc,
      fakeAgent((deps) => untilAborted(deps.signal))
    );
    await svc.store.requestStop(job.id);
    await done;
    expect((await svc.store.getJob(job.id))!.status).toBe("stopped");
    expect(calls.settle).toEqual([]);
  });

  it("Stop from another server is noticed within a second, not at the next long heartbeat", async () => {
    const { svc } = fakeServices({ heartbeatMs: 60_000 });
    const { job, done } = await run(
      svc,
      fakeAgent((deps) => untilAborted(deps.signal))
    );
    await svc.store.requestStop(job.id);
    await done;
    expect((await svc.store.getJob(job.id))!.status).toBe("stopped");
  }, 4_000);

  it("stopping one file does not stop the next one", async () => {
    const { svc } = fakeServices();
    const first = await run(
      svc,
      fakeAgent((deps) => untilAborted(deps.signal))
    );
    await svc.store.requestStop(first.job.id);
    await first.done;
    expect((await svc.store.getJob(first.job.id))!.status).toBe("stopped");
    const second = await run(
      svc,
      fakeAgent(async (deps) => {
        expect(deps.signal.aborted).toBe(false);
        deps.onSpend(0.01);
      })
    );
    await second.done;
    const end = (await svc.store.getJob(second.job.id))!;
    expect(end.status).toBe("done");
    expect(end.chargedUsd).toBeCloseTo(0.012, 9);
  });

  it("a stopped file whose charge cannot be written still says what it cost", async () => {
    const { svc } = fakeServices({
      settle: async () => {
        throw new Error("the connection was reset");
      },
    });
    const { job, done } = await run(
      svc,
      fakeAgent(async (deps) => {
        deps.onSpend(0.04);
        await untilAborted(deps.signal);
      })
    );
    await stopJob(svc, job.id);
    await done;
    const end = (await svc.store.getJob(job.id))!;
    expect(end.status).toBe("stopped");
    expect(end.chargedUsd).toBe(0);
    expect(end.detail.settlementFailed).toBe(true);
    expect(end.detail.owedUsd).toBeCloseTo(0.048, 9);
    expect(end.spentUsd).toBeCloseTo(0.04, 9);
    const view = fileJobSchema.parse(await readJob(svc, job.id));
    expect(view.owedUsd).toBeCloseTo(0.048, 9);
    expect(view.settlementFailed).toBe(true);
  });

  it("slides past 1.5× their estimate stop making calls and hand over what is written, charged at the cap", async () => {
    const { svc, calls } = fakeServices();
    const sawOver: boolean[] = [];
    const { job, done } = await run(
      svc,
      fakeAgent(async (deps) => {
        deps.onStep(3);
        deps.onSpend(0.14);
        sawOver.push(deps.overBudget!());
        deps.onSpend(0.02); // 0.16 > 1.5 × 0.10
        sawOver.push(deps.overBudget!());
        expect(deps.signal.aborted).toBe(false);
      })
    );
    await done;
    expect(sawOver).toEqual([false, true]);
    const end = (await svc.store.getJob(job.id))!;
    expect(end).toMatchObject({ status: "done" });
    expect(end.spentUsd).toBeCloseTo(0.16, 9);
    // Charged the spend capped at 1.5 × the estimate (the true spend is kept on the row).
    expect(calls.settle[0]!.billedUsd).toBeCloseTo(0.15, 9);
    expect(calls.settle[0]!.spentUsd).toBeCloseTo(0.16, 9);
  });

  it("slides far past the limit (a runaway) are stopped and charged their cap (the one billing rule)", async () => {
    const { svc, calls } = fakeServices();
    const { job, done } = await run(
      svc,
      fakeAgent(async (deps) => {
        deps.onStep(3);
        deps.onSpend(0.5); // past twice 1.5 × 0.10
        await untilAborted(deps.signal);
      })
    );
    await done;
    const end = (await svc.store.getJob(job.id))!;
    expect(end).toMatchObject({ status: "failed" });
    expect(end.chargedUsd).toBeCloseTo(0.18, 6);
    expect(end.detail.endedNote).toBe(
      "Stopped while checking every figure against its source: it was costing more than its price."
    );
    expect(calls.settle).toHaveLength(1);
    expect(calls.settle[0]!.billedUsd).toBeCloseTo(0.15, 6);
    expect(calls.settle[0]!.spentUsd).toBeCloseTo(0.5, 6);
  });

  it("a Word file past 1.5× its estimate still stops itself, and is charged up to its cap", async () => {
    const { svc, calls } = fakeServices();
    const { job, done } = await run(
      svc,
      {
        ...fakeAgent(async (deps) => {
          deps.onSpend(0.16);
          await untilAborted(deps.signal);
        }),
        format: "docx",
      },
      { format: "docx" }
    );
    await done;
    const ended = (await svc.store.getJob(job.id))!;
    expect(ended.status).toBe("failed");
    expect(ended.chargedUsd).toBeCloseTo(0.18, 6);
    expect(calls.settle).toHaveLength(1);
    expect(calls.settle[0]!.billedUsd).toBeCloseTo(0.15, 6);
  });

  it("a failed or stopped job is charged what it metered, and its row says how much (the one billing rule)", async () => {
    const { svc, calls } = fakeServices();
    const { job, done } = await run(
      svc,
      fakeAgent(async (deps) => {
        deps.onSpend(0.03);
        throw new AgentError("The slides couldn't be made. Try again.");
      })
    );
    await done;
    expect(calls.settle).toEqual([{ jobId: job.id, billedUsd: 0.03, spentUsd: 0.03 }]);
    expect((await svc.store.getJob(job.id))!).toMatchObject({
      status: "failed",
      chargedUsd: 0.036,
    });
    // No spend, nothing to charge.
    const quiet = fakeServices();
    const { done: done2 } = await run(
      quiet.svc,
      fakeAgent(async () => {
        throw new AgentError("The slides couldn't be made. Try again.");
      })
    );
    await done2;
    expect(quiet.calls.settle).toEqual([]);
    // A Stop is charged what ran too.
    const stopped = fakeServices();
    const { job: sj, done: done3 } = await run(
      stopped.svc,
      fakeAgent(async (deps) => {
        deps.onSpend(0.02);
        await untilAborted(deps.signal);
      })
    );
    await stopJob(stopped.svc, sj.id);
    await done3;
    expect(stopped.calls.settle).toEqual([{ jobId: sj.id, billedUsd: 0.02, spentUsd: 0.02 }]);
    expect((await stopped.svc.store.getJob(sj.id))!).toMatchObject({
      status: "stopped",
      chargedUsd: 0.024,
    });
  });

  // B-2 (A3-S6): a deploy or scale-in stops live jobs with a restart reason instead of killing them.
  it("a restart ends a live job failed with the restart line and charges what it metered", async () => {
    const { svc, calls } = fakeServices();
    const { job, done } = await run(
      svc,
      fakeAgent(async (deps) => {
        deps.onSpend(0.04);
        await untilAborted(deps.signal);
      })
    );
    await vi.waitFor(() => expect(liveWorkCount()).toBeGreaterThan(0));
    await stopLiveWork();
    await done;
    const ended = (await svc.store.getJob(job.id))!;
    expect(ended).toMatchObject({ status: "failed", chargedUsd: 0.048 });
    expect(ended.detail.endedNote).toBe("It was interrupted by a restart. Start it again.");
    expect(calls.settle).toEqual([{ jobId: job.id, billedUsd: 0.04, spentUsd: 0.04 }]);
    expect(liveWorkCount()).toBe(0);
  });

  it("a settlement that fails is retried once, and logged, and the card never says nothing was charged (A4/B4)", async () => {
    let tries = 0;
    const errors: { event?: string }[] = [];
    const { svc, calls } = fakeServices({
      settle: async () => {
        tries++;
        throw new Error("the connection was reset");
      },
      log: {
        info: () => {},
        warn: () => {},
        error: (o) => errors.push(o as { event?: string }),
      },
    });
    const { job, done } = await run(
      svc,
      fakeAgent(async (deps) => {
        deps.onSpend(0.05);
      })
    );
    await done;
    const end = (await svc.store.getJob(job.id))!;
    // The file was delivered; the failure is said, not hidden.
    expect(end.status).toBe("done");
    expect(end.resultDocumentId).not.toBeNull();
    expect(end.chargedUsd).toBe(0);
    expect(end.detail.settlementFailed).toBe(true);
    expect(tries).toBe(2);
    expect(errors.some((e) => e.event === "moe.metering.write_failed")).toBe(true);
    expect(calls.settle).toEqual([]);
    const view = fileJobSchema.parse(await readJob(svc, job.id));
    expect(view.settlementFailed).toBe(true);
  });

  it("a settlement that works on the second try is charged as normal", async () => {
    let tries = 0;
    const { svc } = fakeServices({
      settle: async (_job, billed) => {
        tries++;
        if (tries === 1) throw new Error("blip");
        return { chargedUsd: billed * 1.2, costUsd: billed * 1.2, charged: true };
      },
    });
    const { job, done } = await run(
      svc,
      fakeAgent(async (deps) => {
        deps.onSpend(0.05);
      })
    );
    await done;
    const end = (await svc.store.getJob(job.id))!;
    expect(tries).toBe(2);
    expect(end.chargedUsd).toBeCloseTo(0.06, 9);
    expect(end.detail.settlementFailed).toBeUndefined();
  });

  it("at most two files at once for one analyst: the third waits, in plain words (C3)", async () => {
    const { svc } = fakeServices();
    const make = async (id: string, format: "docx" | "pptx" | "xlsx") =>
      svc.store.insertJob(
        jobRecord({
          id,
          offerId: `${id}-offer`,
          documentId: null,
          format,
          heartbeatAt: new Date(),
        })
      );
    await make("00000000-0000-4000-8000-000000000211", "docx");
    await make("00000000-0000-4000-8000-000000000212", "pptx");
    const offer = fileOfferSchema.parse(await createOffer(svc, offerInput("docx")));
    const refused = await startJob(svc, offer.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
    });
    expect(refused).toMatchObject({
      status: 409,
      error: "too_many_files",
      message: "One of your files is still being made. Start this one when it has finished.",
    });
    // Another analyst is not held up.
    const other = await startJob(svc, offer.offerId, {
      userId: "00000000-0000-4000-8000-0000000000c9",
      answers: {},
      onlyPartsWithMaterial: false,
    });
    expect(other).not.toMatchObject({ error: "too_many_files" });
  });

  it("a failure says why in plain words and is charged what it metered", async () => {
    const { svc, calls } = fakeServices();
    const { job, done } = await run(
      svc,
      fakeAgent(async (deps) => {
        deps.onSpend(0.01);
        throw new AgentError("The slides couldn't be made. Try again.");
      })
    );
    await done;
    expect((await svc.store.getJob(job.id))!).toMatchObject({
      status: "failed",
      chargedUsd: 0.012,
      detail: expect.objectContaining({ endedNote: "The slides couldn't be made. Try again." }),
    });
    expect(calls.settle).toEqual([{ jobId: job.id, billedUsd: 0.01, spentUsd: 0.01 }]);
  });

  it("a made file is not voiced: code's line stays for the bench, and the deck's counts reach the card", async () => {
    for (const asked of [3, 5]) {
      const { svc } = fakeServices();
      const told: string[] = [];
      svc.voiceOutcome = async (facts) => {
        told.push(facts.kind);
        return { line: "Your 3 slides are ready.", voiced: true, usd: 0.0001 };
      };
      const agent = fakeAgent(async (deps) => deps.onSpend(0.05));
      const made = agent.make.bind(agent);
      agent.make = async (b, a, deps) => ({
        ...(await made(b, a, deps)),
        resultLine: "3 slides made, as asked.",
        outcome: { made: 3, asked, untraced: [], problems: [] },
      });
      const { job, done } = await run(svc, agent);
      await done;
      expect(told).toEqual([]);
      const view = fileJobSchema.parse(await readJob(svc, job.id));
      expect(view.resultLine).toBe("3 slides made, as asked.");
      expect(view.counts).toEqual({ asked, made: 3 });
      const end = (await svc.store.getJob(job.id))!;
      expect(end.detail.voiceLine ?? null).toBeNull();
      expect(end.spentUsd).toBeCloseTo(0.05, 9);
    }
  });

  it("why a job failed, in the chat voice's words; code's note stays on the row", async () => {
    const { svc } = fakeServices();
    const told: string[] = [];
    svc.voiceOutcome = async (facts) => {
      told.push(facts.kind);
      return {
        line: "The slides couldn't be made this time; nothing was charged.",
        voiced: true,
        usd: 0,
      };
    };
    const { job, done } = await run(
      svc,
      fakeAgent(async () => {
        throw new AgentError("The slides couldn't be made. Try again.");
      })
    );
    await done;
    expect(told).toEqual(["file failed"]);
    const view = fileJobSchema.parse(await readJob(svc, job.id));
    expect(view.endedNote).toBe("The slides couldn't be made this time; nothing was charged.");
    expect((await svc.store.getJob(job.id))!.detail.endedNote).toBe(
      "The slides couldn't be made. Try again."
    );
  });

  it("a failed job charges the outcome line too: card total = job spend + voice (Stop/restart unchanged)", async () => {
    const jobSpend = 0.03;
    const lineSpend = 0.002;
    const { svc, calls } = fakeServices();
    svc.voiceOutcome = async () => ({
      line: "The slides couldn't be made; a few cents were charged.",
      voiced: true,
      usd: lineSpend,
    });
    const { job, done } = await run(
      svc,
      fakeAgent(async (deps) => {
        deps.onSpend(jobSpend);
        throw new AgentError("The slides couldn't be made. Try again.");
      })
    );
    await done;
    const end = (await svc.store.getJob(job.id))!;
    expect(end.status).toBe("failed");
    expect(end.spentUsd).toBeCloseTo(jobSpend + lineSpend, 9);
    // Job line + outcome line (file-job:<id>:outcome); card shows both, margin included.
    expect(calls.settle).toEqual([
      { jobId: job.id, billedUsd: jobSpend, spentUsd: jobSpend },
      {
        jobId: job.id,
        billedUsd: lineSpend,
        spentUsd: jobSpend + lineSpend,
        idempotencyKey: `file-job:${job.id}:outcome`,
      },
    ]);
    expect(end.chargedUsd).toBeCloseTo((jobSpend + lineSpend) * 1.2, 9);
    const view = fileJobSchema.parse(await readJob(svc, job.id));
    expect(view.chargedUsd).toBeCloseTo(end.chargedUsd, 9);

    // Stop: no outcome line, no second charge.
    const stopped = fakeServices();
    stopped.svc.voiceOutcome = async () => ({
      line: "should not run",
      voiced: true,
      usd: lineSpend,
    });
    const { job: sj, done: doneStop } = await run(
      stopped.svc,
      fakeAgent(async (deps) => {
        deps.onSpend(0.02);
        await untilAborted(deps.signal);
      })
    );
    await stopJob(stopped.svc, sj.id);
    await doneStop;
    expect(stopped.calls.settle).toEqual([{ jobId: sj.id, billedUsd: 0.02, spentUsd: 0.02 }]);
    expect((await stopped.svc.store.getJob(sj.id))!.chargedUsd).toBeCloseTo(0.024, 9);

    // Restart: no outcome line, no second charge.
    const restarted = fakeServices();
    restarted.svc.voiceOutcome = async () => ({
      line: "should not run",
      voiced: true,
      usd: lineSpend,
    });
    const { job: rj, done: doneRestart } = await run(
      restarted.svc,
      fakeAgent(async (deps) => {
        deps.onSpend(0.04);
        await untilAborted(deps.signal);
      })
    );
    await vi.waitFor(() => expect(liveWorkCount()).toBeGreaterThan(0));
    await stopLiveWork();
    await doneRestart;
    expect(restarted.calls.settle).toEqual([{ jobId: rj.id, billedUsd: 0.04, spentUsd: 0.04 }]);
    expect((await restarted.svc.store.getJob(rj.id))!.chargedUsd).toBeCloseTo(0.048, 9);
  });

  it("restart mid-run: a running job whose beat went stale reads as failed, charged what it metered by its last beat", async () => {
    const { svc, calls } = fakeServices();
    const old = new Date(Date.now() - 5 * 60_000);
    await svc.store.insertJob(jobRecord({ heartbeatAt: old, stepIndex: 2, spentUsd: 0.04 }));
    const view = fileJobSchema.parse(await readJob(svc, "00000000-0000-4000-8000-000000000201"));
    expect(view).toMatchObject({
      status: "failed",
      chargedUsd: 0.048,
      endedNote: "It was interrupted by a restart. Start it again.",
    });
    expect(calls.settle).toEqual([
      { jobId: "00000000-0000-4000-8000-000000000201", billedUsd: 0.04, spentUsd: 0.04 },
    ]);
    // A fresh beat is a live job.
    await svc.store.insertJob(
      jobRecord({ id: "00000000-0000-4000-8000-000000000202", format: "docx" })
    );
    expect((await readJob(svc, "00000000-0000-4000-8000-000000000202"))!.status).toBe("running");
  });

  it("a job failed elsewhere while it ran is left as it is: no file, no charge", async () => {
    const { svc, calls, mem } = fakeServices();
    const { job, done } = await run(
      svc,
      fakeAgent(async (deps) => {
        deps.onSpend(0.02);
        mem.jobs.get("00000000-0000-4000-8000-000000000201")!.status = "failed";
        await untilAborted(deps.signal);
      })
    );
    await done;
    expect((await svc.store.getJob(job.id))!.status).toBe("failed");
    expect(calls.settle).toEqual([]);
    expect(calls.addDocument).toEqual([]);
  });

  it("says when the report changed after the snapshot", async () => {
    const { svc } = fakeServices({
      reportUpdatedAt: async () => new Date("2026-10-08T11:00:00Z"),
    });
    await svc.store.insertJob(jobRecord());
    expect((await readJob(svc, "00000000-0000-4000-8000-000000000201"))!.reportChangedSince).toBe(
      true
    );
  });
});

describe("F1 timer: a job's stage times and the running line", () => {
  /** A deck of this format that finished made: its five stages took 10 s each, a minute before. */
  const finishedJob = (n: number): NewJob => {
    const end = Date.now() - 60_000 - n * 1000;
    const stages = [50, 40, 30, 20, 10].map((s) => new Date(end - s * 1000).toISOString());
    return {
      ...jobRecord({
        id: `00000000-0000-4000-8000-00000000090${n}`,
        status: "done",
        stepIndex: 4,
        finishedAt: new Date(end),
      }),
      detail: { ...jobRecord().detail, stages },
    };
  };

  it("records when each stage starts, keeps the medians of recent jobs of its kind, and the card reads them", async () => {
    const { svc } = fakeServices();
    for (const n of [1, 2, 3]) await svc.store.insertJob(finishedJob(n));
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const { job, done } = await run(
      svc,
      fakeAgent(async (deps) => {
        deps.onStep(1);
        deps.onStep(2);
        deps.onProgress?.({ done: 1, total: 3 });
        await held;
      })
    );
    // Let the runner's writes land: the stage starts, the medians, the step and its count.
    await new Promise((r) => setTimeout(r, 30));
    const mid = (await svc.store.getJob(job.id))!;
    expect(mid.detail.stages).toHaveLength(3);
    expect(mid.detail.stageEstimates).toEqual([10_000, 10_000, 10_000, 10_000, 10_000]);
    const view = fileJobSchema.parse(await readJob(svc, job.id));
    expect(view.running).toMatchObject({
      stage: `${SLIDE_STEPS[2]} · 1 of 3`,
      words: { over: "Taking longer than usual · {{stage}}" },
    });
    // The rest of this stage (10 s, less what has passed) and two more stages of 10 s.
    expect(view.running!.leftSeconds).toBeGreaterThanOrEqual(20 + 20);
    expect(view.running!.leftSeconds).toBeLessThanOrEqual(30 + 20);
    release();
    await done;
    const end = fileJobSchema.parse(await readJob(svc, job.id));
    expect(end.status).toBe("done");
    expect(end).not.toHaveProperty("running");
  });

  it("with too few finished jobs of the kind, no medians: the card keeps the whole-job estimate", async () => {
    const { svc } = fakeServices();
    await svc.store.insertJob(finishedJob(1));
    const { job, done } = await run(
      svc,
      fakeAgent(async () => {})
    );
    await done;
    const end = (await svc.store.getJob(job.id))!;
    expect(end.detail.stages).toHaveLength(1);
    expect(end.detail.stageEstimates).toBeUndefined();
  });
});

describe("the completion line (moe.file_job.summary): one per job, with its cost and duration", () => {
  /** A services fake whose log keeps every info line. */
  function logged() {
    const lines: { obj: Record<string, unknown>; msg: string }[] = [];
    const made = fakeServices({
      log: {
        info: (obj, msg) => lines.push({ obj: obj as Record<string, unknown>, msg }),
        warn: () => {},
        error: () => {},
      },
    });
    const summaries = () => lines.filter((l) => l.msg === "moe.file_job.summary").map((l) => l.obj);
    return { ...made, summaries };
  }

  it("done: status, provider cost, charge, duration and steps, once", async () => {
    const { svc, summaries } = logged();
    const { job, done } = await run(
      svc,
      fakeAgent(async (deps) => {
        deps.onStep(1);
        deps.onSpend(0.03);
        deps.onStep(2);
        deps.onSpend(0.02);
        await new Promise((r) => setTimeout(r, 15));
      }),
      { tier: "serious" }
    );
    await done;
    expect(summaries()).toHaveLength(1);
    const line = summaries()[0]!;
    const end = (await svc.store.getJob(job.id))!;
    expect(line).toMatchObject({
      jobId: job.id,
      format: "pptx",
      tier: "serious",
      workspaceId: WS,
      runId: THREAD,
      status: "done",
      chargedUsd: end.chargedUsd,
      stepsDone: 3,
      steps: SLIDE_STEPS.length,
    });
    expect(line.providerCostUsd).toBeCloseTo(0.05, 9);
    expect(line.durationMs as number).toBeGreaterThanOrEqual(10);
  });

  it("failed and stopped jobs log it too, with what they spent", async () => {
    const failing = logged();
    const failed = await run(
      failing.svc,
      fakeAgent(async (deps) => {
        deps.onSpend(0.05);
        throw new Error("the model went away");
      })
    );
    await failed.done;
    expect(failing.summaries()).toHaveLength(1);
    expect(failing.summaries()[0]).toMatchObject({ status: "failed" });
    expect(failing.summaries()[0]!.providerCostUsd as number).toBeGreaterThanOrEqual(0.05);

    const stopping = logged();
    const stopped = await run(
      stopping.svc,
      fakeAgent(async (deps) => {
        deps.onSpend(0.04);
        await untilAborted(deps.signal);
      })
    );
    await stopJob(stopping.svc, stopped.job.id);
    await stopped.done;
    expect(stopping.summaries()).toEqual([
      expect.objectContaining({ status: "stopped", providerCostUsd: 0.04, chargedUsd: 0.048 }),
    ]);
  });

  it("fileJobSummary rounds to the micro-dollar and never says more steps than the job has", () => {
    const line = fileJobSummary(
      { id: "j", format: "docx", tier: "serious", workspaceId: "w", threadId: "t" },
      {
        status: "done",
        spentUsd: 0.1234567891,
        chargedUsd: 0.2,
        durationMs: 1234.6,
        steps: 4,
        stepIndex: 7,
      }
    );
    expect(line).toEqual({
      jobId: "j",
      format: "docx",
      tier: "serious",
      workspaceId: "w",
      runId: "t",
      status: "done",
      providerCostUsd: 0.123457,
      chargedUsd: 0.2,
      durationMs: 1235,
      stepsDone: 4,
      steps: 4,
    });
  });
});
