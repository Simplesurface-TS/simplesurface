/**
 * The Document Engine routes (LEAD-CONTRACT.md §3) over HTTP, with the runner's services, the thread lookup, the role
 * check and the segment writer faked: no database, no model, no storage. Shapes are checked against the shared
 * schemas; refusals carry a plain `message`.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fileJobSchema, fileOfferSchema } from "@simplesurface/shared";
import { createHarness, type Harness } from "../../../test-utils/inject-sse.js";
import { costOfSettled, headingOf, registerFilesRoutes } from "../files.js";
import { createOffer } from "../../../lib/file-jobs.js";
import type { MessageSegmentFileJob, MessageSegmentFileOffer } from "../persistence.js";
import {
  DOC_ID,
  EMPTY_MD,
  REPORT_MD,
  THREAD,
  WS,
  DECK_CHAT,
  DECK_SOURCES,
  fakeServices,
  outlineOfRows,
  reportJson,
  snapshotOf,
} from "../../../document-agents/__tests__/helpers.js";

const NO_REPORT_THREAD = "00000000-0000-4000-8000-0000000000a2";
const LONG = REPORT_MD.replace(
  "Private label holds 21%",
  `${"Private label grew in every discounter we checked this year. ".repeat(14)}Private label holds 21%`
);

describe("Moe files routes", () => {
  let harness: Harness;
  let role: "editor" | "viewer" = "editor";
  let gateOk = true;
  let md = LONG;
  const segments: { threadId: string; segment: MessageSegmentFileOffer | MessageSegmentFileJob }[] =
    [];
  const { svc, calls } = fakeServices({
    loadReport: async () => ({
      title: "Coffee pods",
      json: reportJson(md),
      updatedAt: new Date("2026-01-01T00:00:00Z"),
    }),
    // A deck reads the simpledoc as it stands in this test.
    deckSources: async ({ documentId }) => ({
      messages: DECK_CHAT,
      sessionSources: DECK_SOURCES,
      report: documentId ? snapshotOf(md) : null,
    }),
    balance: async () => ({ balanceUsd: gateOk ? 4.1 : 0.05, enforced: true }),
    gate: async () =>
      gateOk
        ? { ok: true }
        : { ok: false, body: { error: "out_of_budget", balance: 0, required: 3 } },
  });

  const headers = () => ({
    "x-test-user-id": harness.fixtures.userId,
    "x-test-clerk-org-id": harness.fixtures.clerkOrgId,
  });
  const post = (url: string, payload: unknown) =>
    harness.fastify.inject({ method: "POST", url, headers: headers(), payload: payload as never });
  const get = (url: string) => harness.fastify.inject({ method: "GET", url, headers: headers() });
  /** A deck offer as make_file makes it (the web's POST /offer never carries an outline). */
  const deckOffer = async (
    outline: { title: string; from: { answers?: number[]; parts?: string[] } }[]
  ) =>
    fileOfferSchema.parse(
      await createOffer(svc, {
        threadId: THREAD,
        workspaceId: WS,
        userId: harness.fixtures.userId,
        documentId: DOC_ID,
        format: "pptx",
        hints: { outline },
      })
    );

  beforeAll(async () => {
    harness = await createHarness({
      routes: (fastify) =>
        registerFilesRoutes(fastify, {
          services: () => svc,
          thread: async (_f, _ctx, threadId) =>
            threadId === THREAD
              ? { workspaceId: WS, documentId: DOC_ID }
              : threadId === NO_REPORT_THREAD
                ? { workspaceId: WS, documentId: null }
                : null,
          access: async (_f, _ctx, reply, _ws, minRole) => {
            if (minRole === "editor" && role === "viewer") {
              reply.status(403).send({ error: "insufficient_role" });
              return false;
            }
            return true;
          },
          appendSegment: async (_f, _ctx, threadId, segment) => {
            segments.push({ threadId, segment });
          },
        }),
    });
  });
  afterAll(async () => {
    await harness?.close();
  });
  beforeEach(() => {
    role = "editor";
    gateOk = true;
    md = LONG;
    segments.length = 0;
  });

  it("POST /moe/files/offer: the offer, and its segment on the thread", async () => {
    // The simpledoc's aim suggests slides: a deck is offered only from its outline, which Moe agrees first.
    const slides = await post("/moe/files/offer", { threadId: THREAD });
    expect(slides.statusCode).toBe(422);
    expect(slides.json()).toEqual({
      error: "outline_needed",
      message: "Ask Moe for the slides: he agrees the outline with you first.",
    });
    expect(segments).toEqual([]);
    const res = await post("/moe/files/offer", { threadId: THREAD, format: "docx" });
    expect(res.statusCode).toBe(201);
    const offer = fileOfferSchema.parse(res.json());
    expect(offer).toMatchObject({
      format: "docx",
      status: "open",
      documentId: DOC_ID,
      threadId: THREAD,
    });
    expect(segments).toEqual([
      { threadId: THREAD, segment: { type: "file_offer", offerId: offer.offerId } },
    ]);

    const again = await get(`/moe/files/offers/${offer.offerId}`);
    // 3.5.16: the card read again says whether its reader is the analyst.
    expect(fileOfferSchema.parse(again.json())).toEqual({ ...offer, viewerOwns: true });
  });

  it("POST /moe/files/offer: slides with no report → 422 in plain words; Excel needs none; unknown thread → 404; bad body → 400", async () => {
    // Excel is made from the chat: no report needed.
    const chatExcel = await post("/moe/files/offer", { threadId: NO_REPORT_THREAD });
    expect(chatExcel.statusCode).toBe(201);
    expect(chatExcel.json()).toMatchObject({ format: "xlsx", documentId: null });
    segments.length = 0;
    const none = await post("/moe/files/offer", { threadId: NO_REPORT_THREAD, format: "pptx" });
    expect(none.statusCode).toBe(422);
    expect(none.json()).toEqual({
      error: "no_report",
      message: "Slides and DOCX files are made from this chat's simpledoc, and there is none yet.",
    });
    const unknown = await post("/moe/files/offer", {
      threadId: "00000000-0000-4000-8000-0000000000a9",
    });
    expect(unknown.statusCode).toBe(404);
    expect((await post("/moe/files/offer", { format: "pptx" })).statusCode).toBe(400);
    expect(segments).toEqual([]);
    const excel = await post("/moe/files/offer", { threadId: THREAD, format: "xlsx" });
    expect(excel.statusCode).toBe(201);
    // No price before the run: the offer the web reads carries none.
    expect(excel.json()).toMatchObject({ format: "xlsx", questions: [], alternatives: [] });
    expect(excel.json()).not.toHaveProperty("quoteUsd");
  });

  it("POST /moe/files/offer: Excel where this server has no box → 422 said plainly, not as a missing report", async () => {
    vi.stubEnv("FILE_BOX_URL", "");
    vi.stubEnv("K_SERVICE", "api");
    try {
      for (const threadId of [NO_REPORT_THREAD, THREAD]) {
        const res = await post("/moe/files/offer", { threadId, format: "xlsx" });
        expect(res.statusCode).toBe(422);
        expect(res.json()).toEqual({
          error: "no_box",
          message: "XLSX files can't be made here yet.",
        });
      }
      expect(segments).toEqual([]);
      // A DOCX file of the document is untouched.
      expect(
        (await post("/moe/files/offer", { threadId: THREAD, format: "docx" })).statusCode
      ).toBe(201);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("a viewer can read an offer but not make one", async () => {
    const made = fileOfferSchema.parse(
      (await post("/moe/files/offer", { threadId: THREAD, format: "docx" })).json()
    );
    role = "viewer";
    expect((await post("/moe/files/offer", { threadId: THREAD, format: "docx" })).statusCode).toBe(
      403
    );
    expect((await get(`/moe/files/offers/${made.offerId}`)).statusCode).toBe(200);
    expect((await post("/moe/files/jobs", { offerId: made.offerId, answers: {} })).statusCode).toBe(
      403
    );
  });

  it("Not now: the offer is declined, and a Start on it (a second tab) starts nothing", async () => {
    const made = await deckOffer(outlineOfRows(3));
    const res = await post(`/moe/files/offers/${made.offerId}/decline`, {});
    expect(fileOfferSchema.parse(res.json()).status).toBe("declined");
    const start = await post("/moe/files/jobs", { offerId: made.offerId, answers: {} });
    expect(start.statusCode).toBe(409);
    expect(start.json()).toEqual({
      error: "offer_closed",
      message: "This file option is no longer available. Ask Moe again to make it.",
    });
  });

  it("POST /moe/files/jobs: 422 for a row with nothing behind it, in plain words", async () => {
    md = EMPTY_MD;
    const offer = await deckOffer([{ title: "The market", from: { parts: ["Market size"] } }]);
    expect(offer.outline![0]!.flag).toMatch(/^Nothing to draw on yet/);
    const res = await post("/moe/files/jobs", {
      offerId: offer.offerId,
      answers: {},
      onlyPartsWithMaterial: false,
    });
    expect(res.statusCode).toBe(422);
    expect(res.json()).toEqual({
      error: "outline_flagged",
      message:
        "Slide 2 has nothing to draw on yet. Remove it from the outline, or ask Moe to write it.",
    });
  });

  it("POST /moe/files/jobs: 402 when the balance can't cover it, before anything is spent", async () => {
    const offer = await deckOffer(outlineOfRows(3));
    gateOk = false;
    const res = await post("/moe/files/jobs", {
      offerId: offer.offerId,
      answers: { reader: "The board" },
      onlyPartsWithMaterial: false,
    });
    expect(res.statusCode).toBe(402);
    expect(res.json()).toMatchObject({ error: "out_of_budget", balance: 0, required: 3 });
    // The balance, never the price: a file's cost is said once it is made.
    expect(res.json().message).toBe(
      "Your balance is 5¢, not enough for these slides. Add funds to make them."
    );
    expect(segments.filter((s) => s.segment.type === "file_job")).toEqual([]);
  });

  it("POST /moe/files/jobs: a deck of 40+ slides is refused 422 sign_off_required without the cap, and starts with it", async () => {
    const small = await deckOffer(outlineOfRows(11));
    // Under 40 the card shows its cap (live 23 Nov), and Start asks no OK for it.
    expect(small.signOff).toMatchObject({ slides: 12 });
    const offer = await deckOffer(outlineOfRows(39));
    expect(offer.signOff).toEqual({ capUsd: 1.5, estimateUsd: 0.82, slides: 40, required: true });
    // An offer stored with 45 rows, above the 40 one set holds now (drawn under an old, higher ceiling).
    const rows45 = outlineOfRows(45).map((r, i) => ({
      id: `r${i + 1}`,
      title: r.title,
      from: r.from,
      fromLabel: "From: answer 1",
    }));
    await svc.store.updateOffer(offer.offerId, { detail: { outline: rows45 } });
    // The card never offers more than 40: the stored 45 rows read as 39 and the cover.
    const shown = fileOfferSchema.parse((await get(`/moe/files/offers/${offer.offerId}`)).json());
    expect(shown.outline).toHaveLength(39);
    const body = {
      offerId: offer.offerId,
      answers: {},
      onlyPartsWithMaterial: false,
      outline: rows45.map((r) => ({ id: r.id, title: r.title })),
    };

    // 45 rows sent at Start are held to 39 and the cover: the sign-off asked for is the 40-slide one.
    const bare = await post("/moe/files/jobs", body);
    expect(bare.statusCode).toBe(422);
    expect(bare.json()).toEqual({
      error: "sign_off_required",
      message: "A deck this size needs your OK on its spend limit first.",
      signOff: { capUsd: 1.5, estimateUsd: 0.82, slides: 40, required: true },
    });
    // A number the client made up is not trusted: the server's own is the one that counts.
    const wrong = await post("/moe/files/jobs", { ...body, acceptCapUsd: 0.5 });
    expect(wrong.statusCode).toBe(422);
    expect(wrong.json().error).toBe("sign_off_required");
    expect(segments.filter((s) => s.segment.type === "file_job")).toEqual([]);

    const ok = await post("/moe/files/jobs", { ...body, acceptCapUsd: 1.5 });
    expect(ok.statusCode).toBe(201);
    const job = fileJobSchema.parse(ok.json());
    const row = (await svc.store.getJob(job.id))!;
    expect(row.detail.signedCapUsd).toBe(1.5);
    expect(JSON.parse(row.detail.answers.outline!)).toHaveLength(39);
    expect(segments.at(-1)).toEqual({
      threadId: THREAD,
      segment: { type: "file_job", jobId: job.id },
    });
    // The fake model makes nothing: let the job end before the next test starts.
    await vi.waitFor(async () => {
      expect((await svc.store.getJob(job.id))!.status).not.toBe("running");
    });
    // No outline sent: the stored 45 rows are held to 39 as well.
    const { outline: _o, ...unsent } = body;
    void _o;
    const unanswered = await post("/moe/files/jobs", unsent);
    expect(unanswered.statusCode).toBe(422);
    expect(unanswered.json().signOff).toEqual({
      capUsd: 1.5,
      estimateUsd: 0.82,
      slides: 40,
      required: true,
    });
    const unansweredOk = await post("/moe/files/jobs", { ...unsent, acceptCapUsd: 1.5 });
    expect(unansweredOk.statusCode).toBe(201);
    const unansweredJob = fileJobSchema.parse(unansweredOk.json());
    expect(
      JSON.parse((await svc.store.getJob(unansweredJob.id))!.detail.answers.outline!)
    ).toHaveLength(39);
    await vi.waitFor(async () => {
      expect((await svc.store.getJob(unansweredJob.id))!.status).not.toBe("running");
    });
  });

  it("POST /moe/files/jobs: 409 while this deck is being made", async () => {
    const offer = await deckOffer(outlineOfRows(3));
    await svc.store.insertJob({
      id: "00000000-0000-4000-8000-000000000401",
      kind: "job",
      offerId: offer.offerId,
      workspaceId: WS,
      userId: harness.fixtures.userId,
      threadId: THREAD,
      documentId: null,
      format: "pptx",
      status: "running",
      stepIndex: 1,
      estimateUsd: 0.2,
      quoteUsd: 0.24,
      spentUsd: 0,
      chargedUsd: 0,
      resultDocumentId: null,
      snapshotPath: null,
      snapshotAt: new Date(),
      stopRequested: false,
      heartbeatAt: new Date(),
      finishedAt: null,
      detail: {
        title: "Coffee pods, Germany",
        steps: ["Reading the report"],
        answers: {},
        onlyPartsWithMaterial: false,
        units: null,
        flags: [],
        fileName: null,
        summary: null,
        endedNote: null,
        spendBySteps: [],
        trace: [],
      },
    });
    const res = await post("/moe/files/jobs", {
      offerId: offer.offerId,
      answers: {},
      onlyPartsWithMaterial: false,
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({
      error: "running",
      message: "These slides are already being made. Their card shows how far they have got.",
    });
    // Stop it: the row says so; with no run on this server, the heartbeat elsewhere would read it.
    const stop = await post("/moe/files/jobs/00000000-0000-4000-8000-000000000401/stop", {});
    expect(stop.statusCode).toBe(200);
    expect((await svc.store.getJob("00000000-0000-4000-8000-000000000401"))!.stopRequested).toBe(
      true
    );
    await svc.store.updateJob("00000000-0000-4000-8000-000000000401", { status: "stopped" }, false);
  });

  it("POST /moe/files/jobs → GET polls the job to its card; the job's segment is on the thread", async () => {
    const offer = fileOfferSchema.parse(
      (await post("/moe/files/offer", { threadId: THREAD, format: "docx" })).json()
    );
    const res = await post("/moe/files/jobs", { offerId: offer.offerId, answers: {} });
    expect(res.statusCode).toBe(201);
    const job = fileJobSchema.parse(res.json());
    expect(segments.at(-1)).toEqual({
      threadId: THREAD,
      segment: { type: "file_job", jobId: job.id },
    });

    await vi.waitFor(async () => {
      expect((await get(`/moe/files/jobs/${job.id}`)).json().status).toBe("done");
    });
    const card = fileJobSchema.parse((await get(`/moe/files/jobs/${job.id}`)).json());
    expect(card).toMatchObject({
      format: "docx",
      fileName: "Coffee pods, Germany.docx",
      chargedUsd: 0,
      documentId: expect.any(String),
    });
    expect(calls.settle).toEqual([]);
    // Stop on a finished job changes nothing.
    expect(
      fileJobSchema.parse((await post(`/moe/files/jobs/${job.id}/stop`, {})).json()).status
    ).toBe("done");
    expect((await get("/moe/files/jobs/00000000-0000-4000-8000-000000000999")).statusCode).toBe(
      404
    );
  });
});

describe("a deck's title from an answer, and what a settlement cost", () => {
  it("the first heading of the answer, as plain words", () => {
    expect(
      headingOf("A1", "Intro line.\n\n## **How enterprises buy** [3]\n\nText.\n\n## Later")
    ).toBe("How enterprises buy");
    expect(headingOf("A1", "## [The market](https://x.test) in 2027 [1, 2]")).toBe(
      "The market in 2027"
    );
    expect(headingOf("A1", "No heading here, only text.")).toBeNull();
    expect(headingOf("A1", "```\n# not a heading\n```\nText.")).toBeNull();
  });

  it("charged: what the ledger charged; unmetered: the cost at our prices, not charged", () => {
    const policy = { marginPct: 20, creditValueUsd: 0.1 };
    expect(costOfSettled(0.05, { chargedUsd: 0.06, charged: true }, policy)).toEqual({
      chargedUsd: 0.06,
      costUsd: 0.06,
      charged: true,
    });
    expect(costOfSettled(0.3166667, { chargedUsd: 0, charged: false }, policy)).toEqual({
      chargedUsd: 0,
      costUsd: 0.38,
      charged: false,
    });
  });
});
