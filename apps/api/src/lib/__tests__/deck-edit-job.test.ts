/**
 * Decks S4: a change to slides made earlier, through the runner. The change card lists the changes; Start checks the
 * file out for the job (in every workspace), the job saves over the same file with its earlier version kept, and the
 * check-out is given back however the job ends: done, failed or stopped. Someone else's check-out refuses it.
 */
import { describe, expect, it, vi } from "vitest";
import { fileJobSchema, fileOfferSchema } from "@simplesurface/shared";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import {
  createOffer,
  jobCapUsd,
  offerShown,
  readJob,
  startJob,
  stopJob,
  type FileServices,
} from "../file-jobs.js";
import { slideParts, deckSlides } from "../../slide-maker/splice.js";
import { addMaterial } from "../../document-agents/deck-material.js";
import { writtenSlideUsd } from "../../document-agents/pptx.js";
import { addDigestChars } from "../../slide-maker/edit.js";
import {
  DECK_CHAT,
  DECK_SOURCES,
  fakeServices,
  THREAD,
  USER,
  WS,
} from "../../document-agents/__tests__/helpers.js";
import type { ThreadMessage } from "../../moe-next/update/material.js";
import { planOf, withPlan } from "../../slide-maker/plan-file.js";
import { fakeModel, sampleFacts, makeDeck } from "../../slide-maker/__tests__/fake-model.js";

const FILE = "00000000-0000-4000-8000-00000000f11e";
const DATE = "13 October 2026";

async function deck() {
  const made = await makeDeck(
    sampleFacts(),
    { pages: 6, date: DATE },
    { model: fakeModel().model, signal: new AbortController().signal }
  );
  return withPlan(made.pptx, { plan: made.plan, facts: sampleFacts() });
}

/** The services with a check-out that says when it is held, and a replace that records what it saved over. */
function services(bytes: Buffer, over: Partial<FileServices> & { holder?: string | null } = {}) {
  const events: string[] = [];
  let held = false;
  const replaced: { documentId: string; storagePath: string }[] = [];
  const saved: Buffer[] = [];
  const made = fakeServices({
    model: over.model ?? fakeModel().model,
    readDocument: async () => bytes,
    readVersions: async () => [],
    fileOf: async () => ({ title: "India quick commerce.pptx", format: "pptx" }),
    heldBy: async () => over.holder ?? null,
    editRunning: async () => false,
    checkOut: async () => {
      if (over.holder) return { ok: false, line: over.holder };
      held = true;
      events.push("checked out");
      return {
        ok: true,
        took: true,
        release: async () => {
          held = false;
          events.push("given back");
        },
      };
    },
    replaceDocument: async (_job, documentId, made, storagePath) => {
      events.push(`replaced while ${held ? "held" : "free"}`);
      saved.push(made.bytes);
      replaced.push({ documentId, storagePath });
      return { earlier: 1 };
    },
    ...over,
  });
  return { ...made, events, replaced, saved, isHeld: () => held };
}

const offerFor = async (svc: FileServices, edit: Record<string, unknown>) =>
  createOffer(svc, {
    threadId: THREAD,
    workspaceId: WS,
    userId: USER,
    documentId: null,
    format: "pptx",
    request: { what: "fix slides 3 and 4" },
    hints: { edit: edit as never },
  });

const until = (svc: FileServices, jobId: string) =>
  vi.waitFor(async () => expect((await svc.store.getJob(jobId))!.status).not.toBe("running"), {
    timeout: 30_000,
    interval: 10,
  });

describe("a change to slides made earlier, as a job", () => {
  it("one card lists every change; Start holds the check-out, saves over the same file, and gives it back", async () => {
    const s = services(await deck());
    const offer = fileOfferSchema.parse(
      await offerFor(s.svc, {
        fileId: FILE,
        changes: [
          { slide: 3, change: "Say it more plainly" },
          { slide: 4, change: "Lead with the margin" },
        ],
      })
    );
    expect(offer.edit?.changes.map((c) => c.slide)).toEqual([3, 4]);
    expect(offer.documentTitle).toBe("India quick commerce");
    expect(offer.title).toBeUndefined();
    const job = fileJobSchema.parse(
      await startJob(s.svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: false,
      })
    );
    expect(job.editing).toEqual({ fileId: FILE, slides: [3, 4], title: false });
    expect(s.isHeld()).toBe(true);
    await until(s.svc, job.id);
    await vi.waitFor(() => expect(s.events).toContain("given back"));
    expect(s.events).toEqual(["checked out", "replaced while held", "given back"]);
    expect(s.calls.addDocument).toEqual([]);
    const done = fileJobSchema.parse(await readJob(s.svc, job.id));
    expect(done.status).toBe("done");
    expect(done.documentId).toBe(FILE);
    expect(done.edited).toEqual({
      fileId: FILE,
      line: "Slides 3 and 4 changed; the other 4 are as they were.",
      earlier: 1,
    });
    expect(done.counts).toBeUndefined();
    // A .pptx file changed is no simpleslides deck: its card downloads the file itself.
    expect(job.deck).toBeUndefined();
    expect(done.deck).toBeUndefined();
  }, 60_000);

  it("'Add one more slide with the top players' on a 5-slide deck: one card, then the same file with 6 slides", async () => {
    const made = await makeDeck(
      sampleFacts(),
      { pages: 5, date: DATE },
      { model: fakeModel().model, signal: new AbortController().signal }
    );
    const s = services(withPlan(made.pptx, { plan: made.plan, facts: sampleFacts() }));
    const offer = fileOfferSchema.parse(
      await offerFor(s.svc, {
        fileId: FILE,
        changes: [
          {
            kind: "add",
            slide: 5,
            change: "the top players in the market",
            from: { answers: [1] },
          },
        ],
      })
    );
    expect(offer.units).toBe("1 slide added");
    // The new slide says what it is made from, as an outline row does (C3b).
    expect(offer.edit!.changes[0]).toMatchObject({
      from: { answers: [1] },
      fromLabel: "From: the answer “The market”",
    });
    expect(offer.edit!.changes[0]!.flag).toBeUndefined();
    const job = fileJobSchema.parse(
      await startJob(s.svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: false,
      })
    );
    await until(s.svc, job.id);
    // One price: the new slide at the material it names (answer 1), on the card, the job and its cap alike.
    const named = addMaterial(
      { messages: DECK_CHAT, sessionSources: DECK_SOURCES, report: null },
      offer.edit!.changes,
      "India quick commerce"
    ).chars.get(0)!;
    expect(named).toBeGreaterThan(0);
    const stored = (await s.svc.store.getOffer(offer.offerId))!;
    const row = (await s.svc.store.getJob(job.id))!;
    expect(stored.estimateUsd).toBeCloseTo(writtenSlideUsd(named), 12);
    expect(row.estimateUsd).toBe(stored.estimateUsd);
    expect(jobCapUsd(row)).toBeCloseTo(1.5 * stored.estimateUsd, 12);
    expect(row.spentUsd).toBeLessThan(jobCapUsd(row));
    const done = fileJobSchema.parse(await readJob(s.svc, job.id));
    expect(done.status).toBe("done");
    expect(done.documentId).toBe(FILE);
    expect(done.units).toBe("6 slides");
    expect(done.edited?.line).toBe("A new slide added after 5; the other 5 are as they were.");
    expect(s.calls.addDocument).toEqual([]);
    // The new slide is made from what it names: answer 1, kept in the file's facts under its own id, and nothing else.
    const saved = planOf(s.saved.at(-1)!)!;
    const added = saved.facts.sources.filter((x) => x.id.startsWith("E"));
    expect(added.map((x) => x.id)).toEqual(["E1"]);
    expect(added[0]!.text).toContain("€1.9B");
    const slide = saved.plan.slides[4]!;
    expect(slide.planned.from.length).toBeGreaterThan(0);
    expect(slide.planned.from.every((id) => id.startsWith("E1."))).toBe(true);
  }, 60_000);

  it("a new slide that names nothing is flagged on the card, and Start refuses it in plain words (C3b)", async () => {
    const s = services(await deck());
    const offer = fileOfferSchema.parse(
      await offerFor(s.svc, {
        fileId: FILE,
        changes: [{ kind: "add", slide: 5, change: "the top players in the market" }],
      })
    );
    expect(offer.edit!.changes[0]).toMatchObject({
      fromLabel: "Nothing named yet",
      flag: "Nothing to draw on yet: Moe writes what this slide shows first.",
    });
    const out = await startJob(s.svc, offer.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
    });
    expect(out).toMatchObject({
      status: 422,
      error: "change_flagged",
      message:
        "The new slide after 5 has nothing to draw on yet. Ask Moe to write what it shows first.",
    });
    expect(s.isHeld()).toBe(false);
    expect(s.events).toEqual([]);
  });

  it("write, then offer: a new slide naming the answer being written is made from it once the turn stores it", async () => {
    const PLAYERS = "## The players\n\nNespresso holds 38% of the German pod market";
    let chat: ThreadMessage[] = DECK_CHAT;
    const s = services(await deck(), {
      deckSources: async () => ({ messages: chat, sessionSources: DECK_SOURCES, report: null }),
    });
    const ask = () =>
      createOffer(s.svc, {
        threadId: THREAD,
        workspaceId: WS,
        userId: USER,
        documentId: null,
        format: "pptx",
        request: { what: "add the players" },
        hints: {
          edit: {
            fileId: FILE,
            changes: [{ kind: "add", slide: 5, change: "the players", from: { answers: [4] } }],
          },
        },
        answerToCome: true,
      });
    const offer = fileOfferSchema.parse(await ask());
    expect(offer.edit!.changes[0]).toMatchObject({
      fromLabel: "From: the answer this card is under",
    });
    // Its material is not written yet: the card prices it at the most a new slide reads.
    expect((await s.svc.store.getOffer(offer.offerId))!.estimateUsd).toBeCloseTo(
      writtenSlideUsd(addDigestChars()),
      12
    );
    expect(offer.edit!.changes[0]!.flag).toBeUndefined();
    const stored = (text: string | null): ThreadMessage[] => [
      ...DECK_CHAT,
      {
        sequenceNum: 7,
        role: "user",
        segments: [{ type: "text", text: "the players" }],
        toolCalls: [],
      },
      {
        sequenceNum: 8,
        role: "assistant",
        segments: [
          ...(text
            ? [
                { type: "text", text },
                { type: "cite", sourceIds: ["s1"] },
              ]
            : []),
          { type: "file_offer", offerId: offer.offerId },
        ],
        toolCalls: [],
      },
    ];
    // The turn ended with no answer text: the new slide names nothing, and Start waits.
    chat = stored(null);
    expect(
      await startJob(s.svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: false,
      })
    ).toMatchObject({ status: 422, error: "change_flagged" });
    // The turn stored its answer under the card: answer 4 is it, and the new slide is made from it.
    chat = stored(PLAYERS);
    const job = fileJobSchema.parse(
      await startJob(s.svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: false,
      })
    );
    await until(s.svc, job.id);
    expect(fileJobSchema.parse(await readJob(s.svc, job.id)).status).toBe("done");
    // The start prices what is written now: never more than the card said.
    const row = (await s.svc.store.getJob(job.id))!;
    expect(row.estimateUsd).toBeGreaterThan(writtenSlideUsd(0));
    expect(row.estimateUsd).toBeLessThan((await s.svc.store.getOffer(offer.offerId))!.estimateUsd);
    const added = planOf(s.saved.at(-1)!)!.facts.sources.filter((x) => x.id.startsWith("E"));
    expect(added.map((x) => x.text).join(" ")).toContain("Nespresso holds 38%");
  }, 60_000);

  it("a new slide naming an answer past the chat's count makes no card; Moe gets the list (C3b)", async () => {
    const s = services(await deck());
    const out = await offerFor(s.svc, {
      fileId: FILE,
      changes: [
        { slide: 2, change: "Plainer" },
        { kind: "add", slide: 5, change: "the top players", from: { answers: [9] } },
      ],
    });
    expect(out).toMatchObject({
      status: 422,
      error: "bad_reference",
      fix: {
        of: "reference",
        problems: [{ of: "answer", n: 9, slide: 5, change: 2 }],
        answerCount: 3,
      },
    });
    expect(s.mem.offers.size).toBe(0);
  });

  it("a one-slide change stored in the older shape is read as one change", async () => {
    const s = services(await deck());
    const offer = fileOfferSchema.parse(
      await offerFor(s.svc, { fileId: FILE, slide: 2, change: "Plainer" })
    );
    expect(offer.edit).toEqual({ fileId: FILE, changes: [{ slide: 2, change: "Plainer" }] });
    expect(offer.units).toBe("slide 2 changed");
  });

  it("every change declined (walk 5 Nov, Check B): the job ends done, the file as it was, the card says why", async () => {
    const s = services(await deck(), {
      model: fakeModel({
        override: ({ edit }) => (edit ? { decline: "the sources say otherwise" } : undefined),
      }).model,
    });
    const offer = fileOfferSchema.parse(
      await offerFor(s.svc, { fileId: FILE, changes: [{ slide: 3, change: "Double it" }] })
    );
    const job = fileJobSchema.parse(
      await startJob(s.svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: false,
      })
    );
    await until(s.svc, job.id);
    await vi.waitFor(() => expect(s.events).toContain("given back"));
    expect(s.events).toEqual(["checked out", "given back"]);
    // A finished outcome, not "The slides didn't finish · Try again": nothing saved over the file, no earlier version.
    const done = fileJobSchema.parse(await readJob(s.svc, job.id));
    expect(done.status).toBe("done");
    expect(done.documentId).toBe(FILE);
    expect(done.edited).toEqual({
      fileId: FILE,
      line: "The sources say otherwise, so slide 3 wasn't changed.",
      earlier: null,
      unchanged: true,
    });
    expect(s.replaced).toEqual([]);
    expect(s.calls.addDocument).toEqual([]);
    // Charged for the work done (4 Nov: always charge), as any finished job: its metered spend, settled once.
    const row = (await s.svc.store.getJob(job.id))!;
    expect(row.spentUsd).toBeGreaterThan(0);
    expect(s.calls.settle).toEqual([
      expect.objectContaining({ jobId: job.id, billedUsd: row.spentUsd, spentUsd: row.spentUsd }),
    ]);
    expect(done.chargedUsd).toBeGreaterThan(0);
    expect(done.charged).toBe(true);
  }, 60_000);

  it("a change that can't run (the file has no plan) still fails, with its reason", async () => {
    const zip = unzipSync(new Uint8Array(await deck()));
    delete zip["simplesurface/slide-plan.json"];
    const s = services(Buffer.from(zipSync(zip, { level: 6 })));
    const offer = fileOfferSchema.parse(
      await offerFor(s.svc, { fileId: FILE, changes: [{ slide: 3, change: "Double it" }] })
    );
    const job = fileJobSchema.parse(
      await startJob(s.svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: false,
      })
    );
    await until(s.svc, job.id);
    await vi.waitFor(() => expect(s.events).toContain("given back"));
    expect(s.events).toEqual(["checked out", "given back"]);
    expect((await s.svc.store.getJob(job.id))!.status).toBe("failed");
    expect(s.replaced).toEqual([]);
  }, 60_000);

  it("a stopped change gives the check-out back and replaces nothing", async () => {
    const s = services(await deck(), { model: fakeModel({ latencyMs: 400 }).model });
    const offer = fileOfferSchema.parse(
      await offerFor(s.svc, { fileId: FILE, changes: [{ slide: 3, change: "Plainer" }] })
    );
    const job = fileJobSchema.parse(
      await startJob(s.svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: false,
      })
    );
    await stopJob(s.svc, job.id);
    await until(s.svc, job.id);
    await vi.waitFor(() => expect(s.events).toContain("given back"));
    expect(s.events).not.toContain("replaced while held");
    expect((await s.svc.store.getJob(job.id))!.status).toBe("stopped");
  }, 60_000);

  it("someone else's check-out refuses the card and the start, in the check-out's words", async () => {
    const line = "Rahul is editing India quick commerce, so I've left it alone.";
    const s = services(await deck(), { holder: line });
    const refused = await offerFor(s.svc, { fileId: FILE, changes: [{ slide: 3, change: "x" }] });
    expect(refused).toMatchObject({ status: 409, error: "checked_out", message: line });
  });
});

describe("decks S4b: no lost editor save; Moe's check-out ends with his job", () => {
  it("an editor with unsaved changes that don't save in time: nothing starts, the card says why, Start stays", async () => {
    const s = services(await deck(), { flushEditor: async () => "pending" });
    const offer = fileOfferSchema.parse(
      await offerFor(s.svc, { fileId: FILE, changes: [{ slide: 3, change: "Plainer" }] })
    );
    const refused = await startJob(s.svc, offer.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
    });
    expect(refused).toMatchObject({
      status: 409,
      error: "editor_unsaved",
      message:
        "The deck is open with changes that haven't saved yet. Close the editor or wait a moment, then start the change again.",
    });
    // Nothing held, nothing started; the offer is still open, so Start is still there.
    expect(s.events).toEqual([]);
    expect((await s.svc.store.getOffer(offer.offerId))!.status).toBe("open");
  });

  it("an editor's save that lands in time goes first: then the job starts from it", async () => {
    const order: string[] = [];
    const s = services(await deck(), {
      flushEditor: async () => {
        order.push("flushed");
        return "saved";
      },
    });
    const offer = fileOfferSchema.parse(
      await offerFor(s.svc, { fileId: FILE, changes: [{ slide: 3, change: "Plainer" }] })
    );
    const job = fileJobSchema.parse(
      await startJob(s.svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: false,
      })
    );
    order.push(...s.events);
    expect(order.slice(0, 2)).toEqual(["flushed", "checked out"]);
    await until(s.svc, job.id);
  }, 60_000);

  it("a job cut off (its beat stale, run elsewhere) gives back the check-out it took when the stale check fails it", async () => {
    const released: string[] = [];
    const s = services(await deck(), {
      releaseStaleHold: async (job) => {
        released.push(job.detail.editing!.fileId);
      },
    });
    const now = new Date();
    const old = new Date(now.getTime() - 10 * 60_000);
    const row = await s.svc.store.insertJob({
      id: "00000000-0000-4000-8000-0000000000d4",
      kind: "job",
      offerId: "00000000-0000-4000-8000-0000000000d5",
      workspaceId: WS,
      userId: USER,
      threadId: THREAD,
      documentId: null,
      format: "pptx",
      status: "running",
      stepIndex: 1,
      estimateUsd: 0.02,
      quoteUsd: 0.03,
      spentUsd: 0,
      chargedUsd: 0,
      resultDocumentId: null,
      snapshotPath: null,
      snapshotAt: old,
      stopRequested: false,
      heartbeatAt: old,
      finishedAt: null,
      detail: {
        title: "Deck",
        steps: ["a", "b"],
        answers: {},
        onlyPartsWithMaterial: false,
        units: null,
        flags: [],
        fileName: null,
        summary: null,
        endedNote: null,
        spendBySteps: [],
        trace: [],
        editing: { fileId: FILE, slides: [3], title: false, held: true },
      },
    });
    if (row === "running") throw new Error("not inserted");
    const read = await readJob(s.svc, row.id);
    expect(read?.status).toBe("failed");
    expect(released).toEqual([FILE]);
  });
});

describe("decks S4, 4 Nov: the change card says before Start what can change; a late run gives back nothing", () => {
  it("a slide the analyst put a picture on says, on the card read again, that only its words can change", async () => {
    const moe = await deck();
    const page = deckSlides(moe).findIndex((x, i) => i > 0 && x.pictures > 0) + 1;
    const zip = unzipSync(new Uint8Array(moe));
    const part = slideParts(zip)[page - 1]!;
    const xml = strFromU8(zip[part]!);
    const pic = /<p:pic\b[\s\S]*?<\/p:pic>/.exec(xml)![0];
    zip[part] = strToU8(xml.replace("</p:spTree>", `${pic}</p:spTree>`));
    // Saved in the editor: the plan part is gone, and is read from the version Moe made.
    delete zip["simplesurface/slide-plan.json"];
    const s = services(Buffer.from(zipSync(zip, { level: 6 })), {
      readVersions: async () => [async () => moe],
    });
    const offer = fileOfferSchema.parse(
      await offerFor(s.svc, {
        fileId: FILE,
        changes: [
          { slide: page === 2 ? 3 : 2, change: "Plainer" },
          { slide: page, change: "Plainer" },
        ],
      })
    );
    const shown = fileOfferSchema.parse(await offerShown(s.svc, s.mem.offers.get(offer.offerId)!));
    expect(shown.edit!.changes.map((c) => c.flag ?? null)).toEqual([
      null,
      `You added pictures or charts to slide ${page}: Moe can change its words, not its layout, so they stay.`,
    ]);
  }, 60_000);

  it("a run the stale check cut off, waking late, does not give back the check-out (the analyst's next run may hold it)", async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const inner = fakeModel().model;
    let answered = 0;
    const s = services(await deck(), {
      model: {
        chatJSON: (async (o: never) => {
          await gate;
          answered++;
          return (inner.chatJSON as unknown as (o: never) => Promise<unknown>)(o);
        }) as never,
      },
    });
    const offer = fileOfferSchema.parse(
      await offerFor(s.svc, { fileId: FILE, changes: [{ slide: 3, change: "Plainer" }] })
    );
    const job = fileJobSchema.parse(
      await startJob(s.svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: false,
      })
    );
    // The stale check on another instance fails it (and gives back the check-out itself).
    await s.svc.store.updateJob(
      job.id,
      { status: "failed", detail: { endedNote: "It was interrupted by a restart.", cutOff: true } },
      true
    );
    open();
    // The run wakes, makes its slide, finds its row ended and finishes (a fake run takes well under a second).
    await vi.waitFor(() => expect(answered).toBeGreaterThan(0), { timeout: 30_000, interval: 10 });
    await new Promise((r) => setTimeout(r, 1_500));
    expect(s.events).toEqual(["checked out"]);
    expect(s.replaced).toEqual([]);
  }, 60_000);
});

describe("walk 4 Nov, D: a change names its material as a new slide does", () => {
  const DOC = "00000000-0000-4000-8000-0000000000d0";
  const start = (svc: FileServices, offerId: string) =>
    startJob(svc, offerId, { userId: USER, answers: {}, onlyPartsWithMaterial: false });

  /** A fake that fills a changed tiles slide with the figures of what the change names (`E…` refs), when it has any. */
  const namedTiles = () =>
    fakeModel({
      override: ({ edit, planned, refs }) => {
        const named = refs.filter((r) => r.startsWith("E"));
        if (!edit || !planned.blocks.includes("kpi_tiles") || named.length < 2) return undefined;
        return {
          skeleton: "panel",
          headline: "The pod market is bigger than the deck said",
          takeaways: [
            { lead: "Size", text: "The market grew past the deck's first estimate." },
            { lead: "Mix", text: "Private label is a real share of it." },
          ],
          blocks: [
            {
              type: "kpi_tiles",
              title: "The market",
              tiles: named.slice(0, 2).map((ref, i) => ({
                value: { ref },
                label: i ? "Private label share" : "Market size",
              })),
            },
          ],
          from: planned.from,
        };
      },
    }).model;

  /** The first slide the deck draws as figure tiles (1 is the cover). */
  const tilesPage = (bytes: Buffer) => {
    const plan = planOf(bytes)!.plan;
    return plan.slides.findIndex((s) => s.planned.blocks.includes("kpi_tiles")) + 2;
  };

  it("a change naming a newer answer is made from it: its figures, its source line, its price", async () => {
    const bytes = await deck();
    const page = tilesPage(bytes);
    const s = services(bytes, { model: namedTiles() });
    const offer = fileOfferSchema.parse(
      await offerFor(s.svc, {
        fileId: FILE,
        changes: [
          {
            slide: page,
            change: "Use the 2025 market size from your answer",
            from: { answers: [1] },
          },
        ],
      })
    );
    // The card says what the change draws on, as a new slide's row does; nothing waits.
    expect(offer.edit!.changes[0]).toMatchObject({
      from: { answers: [1] },
      fromLabel: "From: the answer “The market”",
    });
    expect(offer.edit!.changes[0]!.flag).toBeUndefined();
    expect(offer.edit!.changes[0]!.waits).toBeUndefined();
    // One price: the slide's own material plus what the change names, by writtenSlideUsd.
    const named = addMaterial(
      { messages: DECK_CHAT, sessionSources: DECK_SOURCES, report: null },
      offer.edit!.changes,
      "India quick commerce"
    ).chars.get(0)!;
    expect(named).toBeGreaterThan(0);
    const stored = (await s.svc.store.getOffer(offer.offerId))!;
    expect(stored.estimateUsd).toBeCloseTo(writtenSlideUsd(2_000 + named), 12);
    expect(stored.estimateUsd).toBeGreaterThan(writtenSlideUsd(2_000));
    const job = fileJobSchema.parse(await start(s.svc, offer.offerId));
    await until(s.svc, job.id);
    const done = fileJobSchema.parse(await readJob(s.svc, job.id));
    expect(done.status).toBe("done");
    expect((await s.svc.store.getJob(job.id))!.estimateUsd).toBe(stored.estimateUsd);
    expect(done.edited?.line).toBe(`Slide ${page} changed; the other 5 are as they were.`);
    // The answer's figures are in the file's facts under their own id, and the slide shows them.
    const saved = planOf(s.saved.at(-1)!)!;
    const e1 = saved.facts.sources.find((x) => x.id === "E1")!;
    expect(e1.text).toContain("€1.9B");
    const row = saved.plan.slides[page - 2]!;
    expect(row.planned.from.some((id) => id.startsWith("E1."))).toBe(true);
    expect(JSON.stringify(row.slide)).toContain("E1:");
    // What Moe drew there is recorded again, as for any refill (#1014): the slide's new words, not the old ones.
    expect(saved.drawn?.[page - 2]?.paragraphs.join(" ")).toContain(
      "The pod market is bigger than the deck said"
    );
    // Its source line names the page the answer cited, never the deck's title or "answer 1".
    const words = deckSlides(s.saved.at(-1)!)[page - 1]!.paragraphs.join(" ");
    expect(words).toContain("Euromonitor: coffee pods in Germany 2025");
  }, 60_000);

  it("a change naming a part with nothing in it is flagged on the card, and Start waits", async () => {
    const s = services(await deck());
    const offer = fileOfferSchema.parse(
      await createOffer(s.svc, {
        threadId: THREAD,
        workspaceId: WS,
        userId: USER,
        documentId: DOC,
        format: "pptx",
        request: { what: "use the suppliers part on slide 3" },
        hints: {
          edit: {
            fileId: FILE,
            changes: [{ slide: 3, change: "Name the suppliers", from: { parts: ["Suppliers"] } }],
          },
        },
      })
    );
    expect(offer.edit!.changes[0]).toMatchObject({
      fromLabel: "From: simpledoc part “Suppliers”",
      flag: "Nothing to draw on yet for simpledoc part “Suppliers”: Moe writes it first.",
      waits: true,
    });
    expect(await start(s.svc, offer.offerId)).toMatchObject({
      status: 422,
      error: "change_flagged",
      message:
        "Slide 3 can't change yet. Nothing to draw on yet for simpledoc part “Suppliers”: Moe writes it first.",
    });
    expect(s.events).toEqual([]);
  });

  it("a change that names nothing reads nothing new: no From line, no flag, the plain price", async () => {
    const s = services(await deck());
    const offer = fileOfferSchema.parse(
      await offerFor(s.svc, {
        fileId: FILE,
        // Card words Moe sent are never what the card shows.
        changes: [{ slide: 3, change: "Plainer", from: {}, flag: "made up", waits: true }],
      })
    );
    expect(offer.edit!.changes[0]).toEqual({ slide: 3, change: "Plainer" });
    expect((await s.svc.store.getOffer(offer.offerId))!.estimateUsd).toBeCloseTo(
      writtenSlideUsd(2_000),
      12
    );
  });

  it("a tiles slide with fewer than two figures in reach says so on the card before Start, and Start waits", async () => {
    // As slide 2 of the walk: drawn as tiles, with no figure among the facts it was made from.
    const moe = await deck();
    const page = tilesPage(moe);
    const file = planOf(moe)!;
    file.plan.slides[page - 2]!.planned.from = [];
    const bytes = withPlan(moe, file);
    const s = services(bytes, { model: namedTiles() });
    const plain = fileOfferSchema.parse(
      await offerFor(s.svc, { fileId: FILE, changes: [{ slide: page, change: "No figures" }] })
    );
    const line = `Slide ${page} shows figures as tiles: say which figures to show.`;
    // Stored as asked; the card read for the page says it, and its button waits.
    expect(plain.edit!.changes[0]!.flag).toBeUndefined();
    const shown = fileOfferSchema.parse(await offerShown(s.svc, s.mem.offers.get(plain.offerId)!));
    expect(shown.edit!.changes[0]).toMatchObject({ flag: line, waits: true });
    expect(await start(s.svc, plain.offerId)).toMatchObject({
      status: 422,
      error: "change_flagged",
      message: `Slide ${page} can't change yet. ${line}`,
    });
    expect(s.events).toEqual([]);
    // Naming an answer with two figures puts them in reach: no line, and the change runs.
    const fed = fileOfferSchema.parse(
      await offerFor(s.svc, {
        fileId: FILE,
        changes: [{ slide: page, change: "Use the market figures", from: { answers: [1] } }],
      })
    );
    const again = fileOfferSchema.parse(await offerShown(s.svc, s.mem.offers.get(fed.offerId)!));
    expect(again.edit!.changes[0]!.flag).toBeUndefined();
    const job = fileJobSchema.parse(await start(s.svc, fed.offerId));
    await until(s.svc, job.id);
    expect(fileJobSchema.parse(await readJob(s.svc, job.id)).status).toBe("done");
  }, 60_000);
});

/**
 * The 5 Nov edit walk, step 4: the change card was read from the stored file while the editor still held the analyst's
 * new slide; Start saved the editor first, so the job saw a slide the card never spoke of. Start now reads the checks
 * again after the editor's save and, once, shows what the card did not.
 */
describe("walk 5 Nov: the card's lines follow the file Start changes", () => {
  const start = (svc: FileServices, offerId: string) =>
    startJob(svc, offerId, { userId: USER, answers: {}, onlyPartsWithMaterial: false });

  /** The deck as the editor saves it with one slide added by hand after the last (the plan part gone). */
  function withHandSlide(moe: Buffer): Buffer {
    const zip = unzipSync(new Uint8Array(moe));
    const src = slideParts(zip).at(-1)!;
    let n = 0;
    zip["ppt/slides/slide99.xml"] = strToU8(
      strFromU8(zip[src]!).replace(/<a:t>[^<]*<\/a:t>/g, () => `<a:t>Handmade line ${++n}</a:t>`)
    );
    zip["ppt/slides/_rels/slide99.xml.rels"] = strToU8(
      strFromU8(zip[src.replace(/([^/]+)$/, "_rels/$1.rels")]!).replace(
        /<Relationship\b[^>]*notesSlide[^>]*\/>/g,
        ""
      )
    );
    const pres = strFromU8(zip["ppt/presentation.xml"]!);
    zip["ppt/presentation.xml"] = strToU8(
      pres.replace("</p:sldIdLst>", '<p:sldId id="999" r:id="rId999"/></p:sldIdLst>')
    );
    zip["ppt/_rels/presentation.xml.rels"] = strToU8(
      strFromU8(zip["ppt/_rels/presentation.xml.rels"]!).replace(
        "</Relationships>",
        '<Relationship Id="rId999" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide99.xml"/></Relationships>'
      )
    );
    zip["[Content_Types].xml"] = strToU8(
      strFromU8(zip["[Content_Types].xml"]!).replace(
        "</Types>",
        '<Override PartName="/ppt/slides/slide99.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>'
      )
    );
    delete zip["simplesurface/slide-plan.json"];
    return Buffer.from(zipSync(zip, { level: 6 }));
  }

  /** The fake, and a words-only change's answer: the first paragraph in new words. */
  const wordsModel = () => {
    const inner = fakeModel().model;
    return {
      chatJSON: (async (o: { messages: { role: string; content: unknown }[] }) => {
        const text = o.messages
          .map((m) => (typeof m.content === "string" ? m.content : ""))
          .join("\n");
        if (!text.includes("THE SLIDE'S PARAGRAPHS NOW"))
          return (inner.chatJSON as unknown as (o: unknown) => Promise<unknown>)(o);
        const data = { paragraphs: [{ n: 1, text: "Who runs the market" }] };
        return {
          data,
          calls: [
            {
              message: { role: "assistant", content: JSON.stringify(data) },
              finish: "stop",
              host: "together",
              model: "deepseek-v4-pro",
              ms: 1,
              inTok: 100,
              cachedTok: 0,
              outTok: 50,
              thinkTok: 0,
              usd: 0.001,
            },
          ],
        };
      }) as never,
    };
  };

  it("the card read a 6-slide file; the editor's save at Start makes it 7 with the target added by hand: Start is refused once with the words-only line, then starts", async () => {
    const moe = await deck();
    const seven = withHandSlide(moe);
    let flushed = false;
    const s = services(moe, {
      model: wordsModel(),
      readDocument: async () => (flushed ? seven : moe),
      readVersions: async () => [async () => moe],
      flushEditor: async () => {
        flushed = true;
        return "saved";
      },
    });
    const offer = fileOfferSchema.parse(
      await offerFor(s.svc, {
        fileId: FILE,
        changes: [{ slide: 7, change: "Change the title to Who runs the market" }],
      })
    );
    // The card, read before the editor's save: the stored file has 6 slides, so it has no line.
    const shown = fileOfferSchema.parse(await offerShown(s.svc, s.mem.offers.get(offer.offerId)!));
    expect(shown.edit!.changes[0]!.flag).toBeUndefined();
    const line = "Slide 7 was added by hand: Moe can change its words, not its layout.";
    const refused = await start(s.svc, offer.offerId);
    expect(refused).toMatchObject({ status: 409, error: "card_changed" });
    expect((refused as { message: string }).message).toContain(line);
    // Nothing held, nothing started, nothing charged: the offer is still open.
    expect(s.events).toEqual([]);
    expect((await s.svc.store.getOffer(offer.offerId))!.status).toBe("open");
    // The card read again says it too.
    const again = fileOfferSchema.parse(await offerShown(s.svc, s.mem.offers.get(offer.offerId)!));
    expect(again.edit!.changes[0]!.flag).toBe(line);
    // The next press starts.
    const job = fileJobSchema.parse(await start(s.svc, offer.offerId));
    await until(s.svc, job.id);
    const done = fileJobSchema.parse(await readJob(s.svc, job.id));
    expect(done.status).toBe("done");
    expect(done.edited?.line).toMatch(/Only the words of slide 7 changed/);
  }, 60_000);

  it("Check A: the card names each slide by its headline as the newest saved file shows it", async () => {
    const moe = await deck();
    const seven = withHandSlide(moe);
    const s = services(seven);
    const offer = fileOfferSchema.parse(
      await offerFor(s.svc, {
        fileId: FILE,
        changes: [
          { slide: 3, change: "Say it more plainly" },
          { slide: 7, change: "Change the title to Who runs the market" },
        ],
      })
    );
    const shown = fileOfferSchema.parse(await offerShown(s.svc, s.mem.offers.get(offer.offerId)!));
    // A slide of Moe's: its headline (the deck's title above it is left out); the hand slide: its first line.
    const title = deckSlides(seven)[2]!.paragraphs.find(
      (p) => p.toLowerCase() !== "india quick commerce"
    )!;
    expect(shown.edit!.changes.map((c) => c.seen)).toEqual([
      `Slide 3 · “${title.length > 90 ? `${title.slice(0, 89).trimEnd()}…` : title}”`,
      "Slide 7 · “Handmade line 1”",
    ]);
    // Read each time the card is shown, never stored with the change.
    expect(JSON.stringify(s.mem.offers.get(offer.offerId)!.detail.hints?.edit ?? {})).not.toContain(
      "seen"
    );
  }, 60_000);

  it("the tiles check at Start reads the file after the editor's save", async () => {
    const moe = await deck();
    const plan = planOf(moe)!;
    const page = plan.plan.slides.findIndex((x) => x.planned.blocks.includes("kpi_tiles")) + 2;
    // As slide 2 of the 4 Nov walk: drawn as tiles, with no figure among the facts it was made from.
    plan.plan.slides[page - 2]!.planned.from = [];
    const saved = withPlan(moe, plan);
    // Stored before the save: the analyst's picture on it (its words alone would change, so no tiles line). The
    // editor's save at Start takes the picture off again.
    const zip = unzipSync(new Uint8Array(saved));
    const part = slideParts(zip)[page - 1]!;
    const xml = strFromU8(zip[part]!);
    const pic = /<p:pic\b[\s\S]*?<\/p:pic>/.exec(xml)?.[0];
    zip[part] = strToU8(
      pic
        ? xml.replace("</p:spTree>", `${pic}</p:spTree>`)
        : xml.replace(
            "</p:spTree>",
            '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="999" name="Chart"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr></p:graphicFrame></p:spTree>'
          )
    );
    const stored = Buffer.from(zipSync(zip, { level: 6 }));
    let flushed = false;
    const s = services(stored, {
      readDocument: async () => (flushed ? saved : stored),
      flushEditor: async () => {
        flushed = true;
        return "saved";
      },
    });
    const offer = fileOfferSchema.parse(
      await offerFor(s.svc, { fileId: FILE, changes: [{ slide: page, change: "No figures" }] })
    );
    expect(await start(s.svc, offer.offerId)).toMatchObject({
      status: 422,
      error: "change_flagged",
      message: `Slide ${page} can't change yet. Slide ${page} shows figures as tiles: say which figures to show.`,
    });
    expect(flushed).toBe(true);
    expect(s.events).toEqual([]);
  }, 60_000);
});
