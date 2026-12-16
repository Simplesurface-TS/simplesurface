/**
 * A file job keeps the content it was started under: Start stores jobContentOf(scope) on detail.content, and a run on
 * a fresh instance (no request scope, nothing cached) restores it with scopeForJob, re-reading the admin's drafts.
 * No DB: the admin handle is a spy that answers the drafts read.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { fileOfferSchema, fileJobSchema } from "@simplesurface/shared";
import {
  createOffer,
  runFileJob,
  startJob,
  type FileJobRecord,
  type JobPlan,
} from "../../lib/file-jobs.js";
import {
  DOC_ID,
  THREAD,
  USER,
  WS,
  fakeServices,
  outlineOfRows,
} from "../../document-agents/__tests__/helpers.js";
import { jobDraftScope } from "../../routes/moe/content-scope.js";
import { draftScope } from "../scope.js";
import { content, currentScope, EMPTY_SNAPSHOT, setSnapshot, withContentScope } from "../store.js";
import "../../slide-maker/prompts.js";

const KEY = "prompt:slides.FILL_ROLE";
const DRAFT = "You fill one slide, as the draft says.";
const ADMIN = "00000000-0000-4000-8000-00000000aa01";

/**
 * An admin handle: the platform-admin check (a query ending in .limit) answers `admin`, every other awaited query the
 * drafts rows. Counts the drafts reads.
 */
function adminDb(rows: { key: string; value: unknown }[], admin = true) {
  let reads = 0;
  const chain = (path: string[]): unknown =>
    new Proxy(function () {}, {
      get(_t, prop) {
        if (prop === "then") {
          if (path.includes("limit"))
            return (res: (v: unknown) => void) => res([{ role: "member", isAdmin: admin }]);
          reads++;
          return (res: (v: unknown) => void) => res(rows);
        }
        return chain([...path, String(prop)]);
      },
      apply: () => chain(path),
    });
  return { db: chain([]), reads: () => reads };
}

/** A plan that records the content it ran under, then makes a file. */
function planSeeing(seen: unknown[]): JobPlan {
  return {
    steps: ["Writing"],
    noun: "slides",
    leftOut: [],
    make: async () => {
      seen.push({ fillRole: content.get(KEY), draftOf: currentScope()?.draftOf ?? null });
      return {
        bytes: Buffer.from("pptx"),
        fileName: "Deck.pptx",
        mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        units: "3 slides",
        flags: [],
        summary: "3 slides.",
        trace: [],
      };
    },
  };
}

afterEach(() => setSnapshot(EMPTY_SNAPSHOT));

describe("a file job's content", () => {
  it("Start stores the scope's content on the job: version and the drafting admin", async () => {
    const { svc, mem } = fakeServices();
    const offer = fileOfferSchema.parse(
      await createOffer(svc, {
        threadId: THREAD,
        workspaceId: WS,
        userId: USER,
        documentId: DOC_ID,
        format: "pptx",
        hints: { outline: outlineOfRows(3) },
      })
    );
    const { db } = adminDb([{ key: KEY, value: DRAFT }]);
    const scope = await draftScope(db as never, ADMIN);
    const started = await withContentScope(scope, () =>
      startJob(svc, offer.offerId, { userId: USER, answers: {}, onlyPartsWithMaterial: true })
    );
    const job = mem.jobs.get(fileJobSchema.parse(started).id)!;
    expect(job.detail.content).toEqual({ version: 0, draftOf: ADMIN });
    // A live start stores no admin.
    const live = await createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: DOC_ID,
      format: "docx",
    });
    const liveJob = await startJob(svc, fileOfferSchema.parse(live).offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: true,
    });
    expect(mem.jobs.get(fileJobSchema.parse(liveJob).id)!.detail.content).toEqual({
      version: 0,
      draftOf: null,
    });
  });

  it("a retry on a fresh instance re-reads the admin's drafts and runs on them", async () => {
    const { svc } = fakeServices();
    const { db, reads } = adminDb([{ key: KEY, value: DRAFT }]);
    svc.draftScope = jobDraftScope({ adminDb: db } as unknown as FastifyInstance);
    const job = (await svc.store.insertJob({
      id: "00000000-0000-4000-8000-00000000f001",
      kind: "job",
      offerId: "00000000-0000-4000-8000-00000000f000",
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
      snapshotAt: new Date(),
      stopRequested: false,
      heartbeatAt: new Date(),
      finishedAt: null,
      detail: {
        title: "Deck",
        steps: ["Writing"],
        answers: {},
        onlyPartsWithMaterial: true,
        units: null,
        flags: [],
        fileName: null,
        summary: null,
        endedNote: null,
        spendBySteps: [],
        trace: [],
        content: { version: 3, draftOf: ADMIN },
      },
    })) as FileJobRecord;
    expect(currentScope()).toBeUndefined();
    const seen: unknown[] = [];
    await runFileJob(svc, planSeeing(seen), job);
    expect(seen).toEqual([{ fillRole: DRAFT, draftOf: ADMIN }]);
    expect(reads()).toBe(1);
    // An admin who lost admin since Start: the retry runs live.
    const lost = adminDb([{ key: KEY, value: DRAFT }], false);
    svc.draftScope = jobDraftScope({ adminDb: lost.db } as unknown as FastifyInstance);
    const again = { ...job, id: "00000000-0000-4000-8000-00000000f002" } as FileJobRecord;
    await svc.store.insertJob(again);
    await runFileJob(svc, planSeeing(seen), again);
    expect(seen[1]).toEqual({ fillRole: content.get(KEY), draftOf: null });
    expect(lost.reads()).toBe(0);
    expect((await svc.store.getJob(job.id))!.status).toBe("done");
  });

  it("a live job runs on the published content; a draft job whose drafts can't be read runs live", async () => {
    const { svc } = fakeServices();
    const warn = vi.fn();
    svc.log = { ...svc.log, warn };
    svc.draftScope = async () => {
      throw new Error("db down");
    };
    const base = {
      kind: "job" as const,
      offerId: "00000000-0000-4000-8000-00000000f010",
      workspaceId: WS,
      userId: USER,
      threadId: THREAD,
      documentId: DOC_ID,
      format: "pptx" as const,
      status: "running" as const,
      stepIndex: 0,
      estimateUsd: 0.1,
      quoteUsd: 0.12,
      spentUsd: 0,
      chargedUsd: 0,
      resultDocumentId: null,
      snapshotPath: null,
      snapshotAt: new Date(),
      stopRequested: false,
      heartbeatAt: new Date(),
      finishedAt: null,
    };
    const detail = (draftOf: string | null) => ({
      title: "Deck",
      steps: ["Writing"],
      answers: {},
      onlyPartsWithMaterial: true,
      units: null,
      flags: [],
      fileName: null,
      summary: null,
      endedNote: null,
      spendBySteps: [],
      trace: [],
      content: { version: 0, draftOf },
    });
    const seen: unknown[] = [];
    for (const [i, draftOf] of [null, ADMIN].entries()) {
      const job = (await svc.store.insertJob({
        ...base,
        id: `00000000-0000-4000-8000-00000000f02${i}`,
        detail: detail(draftOf),
      })) as FileJobRecord;
      await runFileJob(svc, planSeeing(seen), job);
    }
    const fillRole = content.get(KEY);
    expect(seen).toEqual([
      { fillRole, draftOf: null },
      { fillRole, draftOf: null },
    ]);
    expect(warn).toHaveBeenCalledWith(expect.anything(), "moe_content.job_drafts_unread");
  });
});
