// The live gate of records outside a turn (moe-next/scoped-record.ts), the real starter on the live-named service with
// MOE_TRACE=1 (Joshua's decision of 20 Oct: zero extra reads for real users there). A plain user's filing, next
// questions, offer start, Stop, decline and stale check read nothing and write nothing; only a request marked bench
// (and confirmed by its workspace's name) or work inside a traced turn records. The database is a spy that counts
// every touch.
import { describe, expect, it, vi } from "vitest";
import { fileJobSchema, fileOfferSchema } from "@simplesurface/shared";
import type { Database } from "../../db/index.js";
import { attachCalls } from "../call-capture.js";
import { gated, openRecord, scopedRecords } from "../scoped-record.js";
import { NOOP_TURN_RECORD, memoryTraceStore, startTurnRecord } from "../trace.js";
import {
  createOffer,
  declineOffer,
  readJob,
  startJob,
  stopJob,
  type FileServices,
} from "../../lib/file-jobs.js";
import { DOC_ID, THREAD, USER, WS, fakeServices } from "../../document-agents/__tests__/helpers.js";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { moeTracerProvider } from "../../lib/telemetry/moe-spans.js";

const LIVE = { MOE_TRACE: "1", K_SERVICE: "blitz-v3-api-staging" };
const PREVIEW = { MOE_TRACE: "1", K_SERVICE: "blitz-v3-api-preview" };

/**
 * A database that counts every touch. The first read is the workspace's: `name`, and whether its owner is a platform
 * admin (`ownerAdmin`, default yes). A second read is the caller's: `callerAdmin`.
 */
function spyDb(
  name: string | null = null,
  o: { ownerAdmin?: boolean; callerAdmin?: boolean } = {}
) {
  const touched: string[] = [];
  const chain: Record<string, unknown> = {};
  for (const k of ["select", "from", "innerJoin", "where", "limit"]) chain[k] = () => chain;
  let reads = 0;
  const admin = (yes: boolean) => ({ role: yes ? "admin" : "member", isAdmin: yes });
  (chain as { then: unknown }).then = (ok: (v: unknown) => unknown) =>
    Promise.resolve(
      reads++ === 0
        ? name === null
          ? []
          : [{ name, ...admin(o.ownerAdmin ?? true) }]
        : [admin(o.callerAdmin ?? false)]
    ).then(ok);
  const db = new Proxy(
    {},
    {
      get(_t, prop) {
        touched.push(String(prop));
        return (chain as Record<string | symbol, unknown>)[prop] ?? (() => chain);
      },
    }
  ) as unknown as Database;
  return { db, touched };
}

const header = {
  scope: "post" as const,
  runId: THREAD,
  workspaceId: WS,
  jobId: null,
  parentJobId: null,
  forRoundId: null,
  messageId: null,
};

describe("the live gate: a plain user's work reads and writes nothing", () => {
  it("a filing, next questions or replies with no marker: no read, no record, no link read", async () => {
    const { db, touched } = spyDb("Client notes");
    const store = memoryTraceStore();
    const starter = scopedRecords(db, { env: LIVE, store });
    const links = vi.fn(async () => ({ forRoundId: "r" }));
    for (const gate of [{}, { bench: false }]) {
      const rec = await openRecord(gated(starter, gate), { ...header, links });
      expect(rec).toBe(NOOP_TURN_RECORD);
    }
    expect(starter.on()).toBe(false);
    expect(links).not.toHaveBeenCalled();
    expect(touched).toEqual([]);
    expect(store.rows).toEqual([]);
  });

  it("inside a plain user's turn (its record off) the filing reads nothing either", async () => {
    const { db, touched } = spyDb();
    const starter = scopedRecords(db, { env: LIVE, store: memoryTraceStore() });
    const offTurn = startTurnRecord({
      runId: THREAD,
      roundId: "r",
      workspaceId: WS,
      store: memoryTraceStore(),
      env: LIVE,
    });
    const rec = await (async () => {
      await null;
      attachCalls(offTurn, "r");
      return openRecord(starter, { ...header, scope: "filing" });
    })();
    expect(rec).toBe(NOOP_TURN_RECORD);
    expect(touched).toEqual([]);
  });

  it("an offer start, Stop, decline and a stale poll with no marker: no read, no write", async () => {
    const { db, touched } = spyDb();
    const store = memoryTraceStore();
    const { svc } = fakeServices();
    (svc as FileServices).record = gated(scopedRecords(db, { env: LIVE, store }), { bench: false });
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
    await stopJob(svc, job.id);
    await readJob(svc, job.id);
    const other = fileOfferSchema.parse(
      await createOffer(svc, {
        threadId: THREAD,
        workspaceId: WS,
        userId: USER,
        documentId: DOC_ID,
        format: "docx",
      })
    );
    await declineOffer(svc, other.offerId);
    // A refused start (an unknown offer) too.
    await startJob(svc, "00000000-0000-4000-8000-0000000009ff", {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
    });
    expect(touched).toEqual([]);
    expect(store.rows).toEqual([]);
  });

  it("with MOE_TRACE off nothing is read even with the marker", async () => {
    const { db, touched } = spyDb("bench 1");
    const starter = scopedRecords(db, { env: { K_SERVICE: "blitz-v3-api-staging" } });
    expect(await openRecord(gated(starter, { bench: true }), header)).toBe(NOOP_TURN_RECORD);
    expect(touched).toEqual([]);
  });
});

describe("the live gate: bench work records", () => {
  it("a request marked bench is confirmed by its workspace's name (one read), then its links are read", async () => {
    const store = memoryTraceStore();
    const bench = spyDb("bench 21:00");
    const links = vi.fn(async () => ({ forRoundId: "round-1" }));
    const rec = await openRecord(
      gated(scopedRecords(bench.db, { env: LIVE, store }), { bench: true }),
      {
        ...header,
        links,
      }
    );
    expect(rec.enabled).toBe(true);
    expect(bench.touched).toContain("select");
    expect(links).toHaveBeenCalledOnce();
    await rec.finish();
    expect((store.rows[0]!.input as { record: { forRoundId: string } }).record.forRoundId).toBe(
      "round-1"
    );

    // A marked request from a workspace that is not a bench one records nothing.
    const plain = spyDb("Client notes");
    const off = await openRecord(
      gated(scopedRecords(plain.db, { env: LIVE }), { bench: true }),
      header
    );
    expect(off).toBe(NOOP_TURN_RECORD);
  });

  // Review of PR #915, finding 9: a name alone is anyone's to choose. A user who named a workspace "bench ..." had
  // their file jobs and filings recorded on the live service.
  it("a bench-named workspace records only with a platform admin as its owner or as the caller", async () => {
    const userBench = spyDb("bench mine", { ownerAdmin: false });
    expect(
      await openRecord(gated(scopedRecords(userBench.db, { env: LIVE }), { bench: true }), header)
    ).toBe(NOOP_TURN_RECORD);
    const asUser = spyDb("bench mine", { ownerAdmin: false, callerAdmin: false });
    expect(
      await openRecord(
        gated(scopedRecords(asUser.db, { env: LIVE }), { bench: true, userId: USER }),
        header
      )
    ).toBe(NOOP_TURN_RECORD);

    // An admin's bench request in a bench workspace someone else owns records, as the turn does.
    const asAdmin = spyDb("bench shared", { ownerAdmin: false, callerAdmin: true });
    const rec = await openRecord(
      gated(scopedRecords(asAdmin.db, { env: LIVE, store: memoryTraceStore() }), {
        bench: true,
        userId: USER,
      }),
      header
    );
    expect(rec.enabled).toBe(true);
    await rec.finish();
  });

  it("inside a traced turn the turn is the marker: no read", async () => {
    const { db, touched } = spyDb();
    const store = memoryTraceStore();
    const turn = startTurnRecord({
      runId: THREAD,
      roundId: "r",
      workspaceId: WS,
      store: memoryTraceStore(),
      env: LIVE,
      workspaceName: "bench 1",
    });
    expect(turn.enabled).toBe(true);
    const rec = await (async () => {
      await null;
      attachCalls(turn, "r");
      return openRecord(scopedRecords(db, { env: LIVE, store }), { ...header, scope: "filing" });
    })();
    expect(rec.enabled).toBe(true);
    expect(touched).toEqual([]);
  });

  it("off the live service every chat records, with no read for the gate", async () => {
    const { db, touched } = spyDb();
    const rec = await openRecord(
      scopedRecords(db, { env: PREVIEW, store: memoryTraceStore() }),
      header
    );
    expect(rec.enabled).toBe(true);
    expect(touched).toEqual([]);
  });
});

describe("the trace viewer: only a confirmed bench workspace's records are sent, on every service", () => {
  const VIEWER = {
    ...PREVIEW,
    LANGFUSE_HOST: "https://cloud.langfuse.com",
    LANGFUSE_PUBLIC_KEY: "pk-lf-test",
    LANGFUSE_SECRET_KEY: "sk-lf-test",
  };
  const ROUND = "44444444-4444-4444-8444-444444444444";
  const memoryTracer = () => {
    const exporter = new InMemorySpanExporter();
    return {
      exporter,
      tracer: moeTracerProvider([new SimpleSpanProcessor(exporter)]).getTracer("t"),
    };
  };

  it("a bench-marked request in a bench workspace is confirmed once and sent", async () => {
    const { db, touched } = spyDb("bench smoke");
    const { exporter, tracer } = memoryTracer();
    const starter = scopedRecords(db, { env: VIEWER, store: memoryTraceStore(), tracer });
    const rec = await gated(starter, { bench: true, userId: USER }).start({
      ...header,
      recordId: ROUND,
    });
    expect(rec.enabled).toBe(true);
    expect(rec.spans).toBe(true);
    expect(touched).toContain("select");
    await rec.finish();
    expect(exporter.getFinishedSpans().map((s) => s.name)).toContain("Moe post");
  });

  it("a bench marker on a workspace that is not a bench one: recorded as before, nothing sent", async () => {
    const { db } = spyDb("Client notes");
    const { exporter, tracer } = memoryTracer();
    const starter = scopedRecords(db, { env: VIEWER, store: memoryTraceStore(), tracer });
    const rec = await gated(starter, { bench: true, userId: USER }).start({
      ...header,
      recordId: ROUND,
    });
    expect(rec.enabled).toBe(true);
    expect(rec.spans).toBe(false);
    await rec.finish();
    expect(exporter.getFinishedSpans()).toHaveLength(0);
  });

  it("no marker: no read and nothing sent", async () => {
    const { db, touched } = spyDb("bench smoke");
    const { tracer } = memoryTracer();
    const rec = await openRecord(
      scopedRecords(db, { env: VIEWER, store: memoryTraceStore(), tracer }),
      { ...header, recordId: ROUND }
    );
    expect(rec.enabled).toBe(true);
    expect(rec.spans).toBe(false);
    expect(touched).toEqual([]);
  });

  it("no viewer configured: a bench marker reads nothing extra off the live service", async () => {
    const { db, touched } = spyDb("bench smoke");
    const rec = await gated(scopedRecords(db, { env: PREVIEW, store: memoryTraceStore() }), {
      bench: true,
      userId: USER,
    }).start({ ...header, recordId: ROUND });
    expect(rec.enabled).toBe(true);
    expect(rec.spans).toBe(false);
    expect(touched).toEqual([]);
  });
});
