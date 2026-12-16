/**
 * The Moe bench's records of offers and jobs (lib/file-jobs.ts with FileServices.record, Move 2a): a job's own record
 * (start, steps, model calls, end), the stale check and a Stop as job events, a refused Start and a decline on the
 * offer's record. In memory: the starter writes to a memory store, the job runner uses the fake services. No model.
 */
import { describe, expect, it, vi } from "vitest";
import { JOB_RECORD_LABELS, fileJobSchema, fileOfferSchema } from "@simplesurface/shared";
import {
  createOffer,
  declineOffer,
  readJob,
  startJob,
  type FileServices,
  type NewJob,
} from "../file-jobs.js";
import { callLabel, currentCallRecord } from "../../moe-next/call-capture.js";
import { fakeModel } from "../../slide-maker/__tests__/fake-model.js";
import type { GatheredMaterial } from "../../file-maker/material.js";
import {
  recordModelCall,
  memoryTraceStore,
  startTurnRecord,
  writeRecordHeader,
} from "../../moe-next/trace.js";
import type { RecordStarter, ScopedRecordInput } from "../../moe-next/scoped-record.js";
import {
  DOC_ID,
  REPORT_MD,
  THREAD,
  USER,
  WS,
  fakeServices,
  outlineOfRows,
} from "../../document-agents/__tests__/helpers.js";

/** Enough material for a deck of 45 slides (as file-jobs.test.ts BIG). */
const BIG = REPORT_MD.replace(
  "Private label holds 21%",
  `${"Private label grew in every discounter we checked this year. ".repeat(150)}Private label holds 21%`
);

const ON = { MOE_TRACE: "1", K_SERVICE: "blitz-v3-api-preview" };

/** A chat's material for slides from the chat (as chat-slides.test.ts). */
const SOURCE = REPORT_MD.split("## Sources")[0]!;
const CHAT_MATERIAL: GatheredMaterial = {
  answer: `## Answer 2

${SOURCE}

## Sources
[1] Market study — https://x.test/m`,
  answerNumbers: [2],
  sources: [{ n: 1, title: "Market study", url: "https://x.test/m", text: SOURCE }],
  uploads: [],
  notes: [],
  usd: 0.001,
};

/** A starter that writes every record to one memory store, and remembers each header. */
function memoryRecords() {
  const store = memoryTraceStore();
  const headers: ScopedRecordInput[] = [];
  const records: RecordStarter = {
    on: () => true,
    start: async (h) => {
      headers.push(h);
      const rec = startTurnRecord({
        runId: h.runId,
        roundId: h.recordId ?? `rec-${headers.length}`,
        workspaceId: h.workspaceId,
        store,
        env: ON,
        decided: true,
      });
      writeRecordHeader(rec, h);
      return rec;
    },
  };
  return { store, headers, records };
}

const rowsOf = (store: ReturnType<typeof memoryTraceStore>, roundId: string) =>
  store.rows.filter((r) => r.roundId === roundId).sort((a, b) => a.seq - b.seq);

async function settled(svc: FileServices, jobId: string) {
  await vi.waitFor(
    async () => {
      expect((await svc.store.getJob(jobId))!.status).not.toBe("running");
    },
    { timeout: 3_000, interval: 5 }
  );
}

describe("a job's own record", () => {
  it("opens under the job's id with its offer as parent, and holds the start, the steps and the end", async () => {
    const { svc } = fakeServices();
    const { store, headers, records } = memoryRecords();
    svc.record = records;
    const offer = fileOfferSchema.parse(
      await createOffer(svc, {
        threadId: THREAD,
        workspaceId: WS,
        userId: USER,
        documentId: DOC_ID,
        format: "docx",
      })
    );
    const job = fileJobSchema.parse(
      await startJob(svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: false,
      })
    );
    await settled(svc, job.id);
    await vi.waitFor(() => expect(rowsOf(store, job.id).some((r) => r.kind === "done")).toBe(true));
    expect(headers[0]).toMatchObject({
      scope: "job",
      runId: THREAD,
      recordId: job.id,
      jobId: job.id,
      parentJobId: offer.offerId,
    });
    const rows = rowsOf(store, job.id);
    expect(rows.map((r) => `${r.kind}|${r.label}`)).toEqual(
      expect.arrayContaining(["note|record", "file|job.start", "file|job.end", "done|Done"])
    );
    expect(rows[0]!.label).toBe("record");
    const start = rows.find((r) => r.label === "job.start")!;
    expect(start.input).toMatchObject({ offerId: offer.offerId, offerStatus: "open" });
    expect(start.output).toMatchObject({ format: "docx", edit: false });
    const end = rows.find((r) => r.label === "job.end")!;
    expect(end.output).toMatchObject({ status: "done", stored: true, spentUsd: 0 });
  });

  it("a file made from the report records its material (the report's parts) under the shared label", async () => {
    const { svc } = fakeServices();
    const { store, records } = memoryRecords();
    svc.record = records;
    const offer = fileOfferSchema.parse(
      await createOffer(svc, {
        threadId: THREAD,
        workspaceId: WS,
        userId: USER,
        documentId: DOC_ID,
        format: "docx",
      })
    );
    const job = fileJobSchema.parse(
      await startJob(svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: false,
      })
    );
    await settled(svc, job.id);
    await vi.waitFor(() => expect(rowsOf(store, job.id).some((r) => r.kind === "done")).toBe(true));
    const rows = rowsOf(store, job.id);
    const material = rows.filter((r) => r.label === JOB_RECORD_LABELS.material);
    expect(material).toHaveLength(1);
    expect(material[0]!.kind).toBe("file");
    // Right after the start, before any model call.
    expect(material[0]!.seq).toBe(rows.find((r) => r.label === JOB_RECORD_LABELS.start)!.seq + 1);
    const summary = (material[0]!.output as { toolResult: Record<string, unknown> }).toolResult;
    expect(summary).toMatchObject({ from: "report", title: expect.any(String) });
    expect(Array.isArray(summary.parts) && summary.parts.length).toBeGreaterThan(0);
    expect((summary.parts as Record<string, unknown>[])[0]).toEqual(
      expect.objectContaining({ where: expect.any(String), words: expect.any(Number) })
    );
    // Never the report's text (the snapshot keeps it).
    expect(JSON.stringify(summary)).not.toContain("Private label holds 21%");
  });

  it("slides made from the chat record their material under the same label", async () => {
    const fake = fakeModel();
    const { svc } = fakeServices({
      model: fake.model,
      material: async () => CHAT_MATERIAL,
    });
    const { store, records } = memoryRecords();
    svc.record = records;
    const offer = fileOfferSchema.parse(
      await createOffer(svc, {
        threadId: THREAD,
        workspaceId: WS,
        userId: USER,
        documentId: null,
        format: "pptx",
        request: { what: "slides of the market answer" },
        hints: { outline: outlineOfRows(3) },
      })
    );
    const job = fileJobSchema.parse(
      await startJob(svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: false,
      })
    );
    await vi.waitFor(
      async () => expect((await svc.store.getJob(job.id))!.status).not.toBe("running"),
      { timeout: 30_000, interval: 10 }
    );
    await vi.waitFor(() => expect(rowsOf(store, job.id).some((r) => r.kind === "done")).toBe(true));
    const rows = rowsOf(store, job.id);
    const material = rows.filter((r) => r.label === JOB_RECORD_LABELS.material);
    expect(material).toHaveLength(1);
    const summary = (material[0]!.output as { toolResult: Record<string, unknown> }).toolResult;
    // A deck reads the chat's answers and the simpledoc, never a page again: the record says what it read.
    expect(summary).toMatchObject({ from: "outline", simpledoc: null });
    expect(summary.rows).toHaveLength(3);
    // The start keeps what the analyst asked (the offer's hints) next to the answers picked.
    const start = rows.find((r) => r.label === JOB_RECORD_LABELS.start)!;
    expect(start.input).toMatchObject({ hints: { outline: outlineOfRows(3) } });
    // The plan and the result, each slide with its page, so the job panel can line them up.
    const plan = rows.find((r) => r.label === JOB_RECORD_LABELS.plan);
    const result = rows.find((r) => r.label === JOB_RECORD_LABELS.result);
    expect(plan && result).toBeTruthy();
    const planSlides = (plan!.output as { toolResult: { slides: { page: number }[] } }).toolResult
      .slides;
    const madeSlides = (result!.output as { toolResult: { slides: { page: number }[] } }).toolResult
      .slides;
    expect(planSlides.length).toBeGreaterThan(0);
    expect(planSlides[0]!.page).toBe(2);
    expect(madeSlides.map((s) => s.page)).toEqual(
      expect.arrayContaining(planSlides.map((s) => s.page))
    );
  }, 40_000);

  it("puts every model call the job makes on its record, under the call's own label", async () => {
    const { svc } = fakeServices();
    const { store, records } = memoryRecords();
    svc.record = records;
    // The Word agent's model is the fake's; a call made inside the job's context is written as the capture would.
    const seen: (string | undefined)[] = [];
    const inner = svc.model.chatJSON;
    svc.model = {
      chatJSON: (async (o: Parameters<typeof inner>[0]) => {
        const ctx = currentCallRecord();
        seen.push(ctx?.label);
        if (ctx)
          recordModelCall(ctx.rec, ctx.label, {
            startedAt: Date.now(),
            ms: 1,
            prompt: { messages: [{ role: "user", content: "write" }] },
            reply: { text: "{}", finish: "stop" },
          });
        return inner(o);
      }) as typeof inner,
    };
    const offer = fileOfferSchema.parse(
      await createOffer(svc, {
        threadId: THREAD,
        workspaceId: WS,
        userId: USER,
        documentId: DOC_ID,
        format: "docx",
      })
    );
    const job = fileJobSchema.parse(
      await startJob(svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: false,
      })
    );
    await settled(svc, job.id);
    // The Word file from a report makes no model call in the fake; a labelled call inside the context is still named.
    expect(await callLabel("voice.outcome", async () => currentCallRecord())).toBeUndefined();
    for (const label of seen) expect(label).toBe("docx");
    expect(
      rowsOf(store, job.id)
        .filter((r) => r.kind === "model")
        .every((r) => r.label === "docx")
    ).toBe(true);
  });

  it("runs exactly as before with no record on", async () => {
    const { svc } = fakeServices();
    const offer = fileOfferSchema.parse(
      await createOffer(svc, {
        threadId: THREAD,
        workspaceId: WS,
        userId: USER,
        documentId: DOC_ID,
        format: "docx",
      })
    );
    const job = fileJobSchema.parse(
      await startJob(svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: false,
      })
    );
    await settled(svc, job.id);
    expect((await svc.store.getJob(job.id))!.status).toBe("done");
  });
});

describe("events and the offer's record", () => {
  const staleJob = (): NewJob =>
    ({
      id: "00000000-0000-4000-8000-000000000301",
      kind: "job",
      offerId: "00000000-0000-4000-8000-000000000300",
      workspaceId: WS,
      userId: USER,
      threadId: THREAD,
      documentId: DOC_ID,
      format: "pptx",
      status: "running",
      stepIndex: 1,
      estimateUsd: 0.1,
      quoteUsd: 0.2,
      spentUsd: 0.03,
      chargedUsd: 0,
      resultDocumentId: null,
      snapshotPath: null,
      snapshotAt: new Date(),
      stopRequested: false,
      heartbeatAt: new Date(Date.now() - 5 * 60_000),
      finishedAt: null,
      detail: {
        title: "t",
        steps: ["a", "b"],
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
    }) as NewJob;

  it("the stale check that fails a job is a job event: the decision, the last beat and the instance", async () => {
    const { svc } = fakeServices();
    const { store, headers, records } = memoryRecords();
    svc.record = records;
    await svc.store.insertJob(staleJob());
    expect((await readJob(svc, "00000000-0000-4000-8000-000000000301"))!.status).toBe("failed");
    expect(headers[0]).toMatchObject({
      scope: "job.event",
      jobId: "00000000-0000-4000-8000-000000000301",
      parentJobId: "00000000-0000-4000-8000-000000000300",
    });
    const stale = store.rows.find((r) => r.label === "job.stale")!;
    expect(stale.output).toMatchObject({
      changed: true,
      spentUsd: 0.03,
      decision: { guard: "staleHeartbeat", verdict: "failed_job" },
    });
    expect((stale.output as { instance: string }).instance).toBeTruthy();
  });

  it("deck latency PR 2: a stale job that saved its deck early ends done with the deck's name and count, recorded kept_early", async () => {
    const { svc } = fakeServices();
    const { store, records } = memoryRecords();
    svc.record = records;
    const job = staleJob();
    const deck = "00000000-0000-4000-8000-0000000003d1";
    job.detail.early = {
      documentId: deck,
      version: 1,
      sha: "x",
      slides: {},
      fileName: "German coffee pods",
      units: "5 slides",
    };
    await svc.store.insertJob(job);
    const read = fileJobSchema.parse(await readJob(svc, "00000000-0000-4000-8000-000000000301"));
    expect(read).toMatchObject({
      status: "done",
      documentId: deck,
      fileName: "German coffee pods",
      units: "5 slides",
    });
    const row = (await svc.store.getJob(read.id))!;
    expect(row.detail).toMatchObject({ cutOff: true, endedNote: null });
    const stale = store.rows.find((r) => r.label === "job.stale")!;
    expect(stale.output).toMatchObject({
      changed: true,
      decision: { guard: "staleHeartbeat", verdict: "kept_early" },
    });
    expect(stale.output).not.toHaveProperty("endedNote");
  });

  it("a refused Start and a decline go on the offer's record", async () => {
    const { svc } = fakeServices({ md: BIG });
    const { store, headers, records } = memoryRecords();
    svc.record = records;
    const out = await startJob(svc, "00000000-0000-4000-8000-0000000009ff", {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
    });
    expect(out).toMatchObject({ status: 404 });
    // An unknown offer has no chat to record in.
    expect(headers).toEqual([]);

    const offer = fileOfferSchema.parse(
      await createOffer(svc, {
        threadId: THREAD,
        workspaceId: WS,
        userId: USER,
        documentId: DOC_ID,
        format: "pptx",
        hints: { outline: outlineOfRows(45) },
      })
    );
    const refused = await startJob(svc, offer.offerId, {
      userId: USER,
      answers: { slides: "45" },
      onlyPartsWithMaterial: true,
    });
    expect(refused).toMatchObject({ status: 422, error: "sign_off_required" });
    const row = store.rows.find((r) => r.label === "offer.start refused")!;
    expect(row.output).toMatchObject({
      decision: { guard: "sign_off_required", verdict: "refused" },
    });
    expect((row.input as { toolArgs: { answers: unknown } }).toolArgs.answers).toEqual({
      slides: "45",
    });

    await declineOffer(svc, offer.offerId);
    expect(store.rows.find((r) => r.label === "offer.declined")!.output).toEqual({ was: "open" });
    expect(headers.filter((h) => h.scope === "offer")).toHaveLength(2);
  });
});
