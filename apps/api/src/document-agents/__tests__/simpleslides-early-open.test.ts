/**
 * Deck latency PR 2 (option A, setting:slides.early_open): a new simpleslides deck is saved and openable as soon as its
 * slides are written, while its finishing step (here the editor; no renderer, so no look) runs on behind it. Through
 * the job runner with fake models, an in-memory document store and the real polish (simpleslides/polish.ts
 * polishSaved), no database and no paid call.
 *
 *   - setting off: today's path exactly (one save at the end, no early deck, the same calls and charge);
 *   - setting off, wired as the API wires it (polishDeck given): the same job, call for call and byte for byte, as a
 *     runner with no polishDeck, which is staging's wiring before this PR;
 *   - on, untouched: the deck opens while the editor runs, and ends as the finished deck's own bytes;
 *   - on, a hand edit on slide N meanwhile: N keeps the hand edit (logged skipped_user_edit), the others are polished;
 *   - on, a late failure (a restart mid-polish, or a save that fails): the job ends done with the deck as written;
 *   - on, the row's early write failing once: the progress writes after it go on, and the deck is still polished;
 *   - on, the deck deleted while it polishes: the job ends done with no file;
 *   - on, a change asked of the deck while it polishes: it doesn't start, nothing charged; asked once it is polished,
 *     it runs on the polished deck.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fileJobSchema,
  readSimpleDeck,
  type FileJob,
  type SimpleDeck,
} from "@simplesurface/shared";
import {
  createOffer,
  readJob,
  saveCard,
  startJob,
  type FileServices,
} from "../../lib/file-jobs.js";
import { deckSha, simpleChangeLines } from "../../simpleslides/change.js";
import { stopLiveWork } from "../../lib/live-work.js";
import { EMPTY_SNAPSHOT, setSnapshot, type Snapshot } from "../../moe-content/store.js";
import { planSystem } from "../../simpleslides/plan.js";
import { editPrompt } from "../../simpleslides/edit.js";
import { kitPath, readKit } from "../../simpleslides/deck.js";
import { polishSaved, slidePrint } from "../../simpleslides/polish.js";
import { deckBytes, StaleDeck } from "../../simpleslides/store.js";
import type { CallResult } from "../../moe-next/llm.js";
import type { OutlineIn } from "../deck-material.js";
import { AgentError, type AgentResult } from "../types.js";
import { fakeServices, THREAD, USER, WS } from "./helpers.js";

const OUTLINE: OutlineIn[] = [
  { title: "The German pod market reached €1.9B in 2025", from: { answers: [1] } },
  { title: "Discounters sell far below the leading brand", from: { answers: [2] } },
];

/** simpleslides on, its editor on; `early` sets setting:slides.early_open. */
function settings(early: boolean) {
  const on: [string, unknown][] = [
    ["setting:slides.simpleslides", 1],
    ["setting:slides.edit.casual", 1],
    ["setting:slides.edit.serious", 1],
    ["setting:slides.early_open", early ? 1 : 0],
  ];
  const snap: Snapshot = {
    version: 99,
    values: new Map<string, unknown>(on),
    hashes: new Map(on.map(([k, v]) => [k, String(v)])),
  };
  setSnapshot(snap);
}

afterEach(() => setSnapshot(EMPTY_SNAPSHOT));

type Opts = { model: string; messages: { role: string; content: unknown }[] };

function callOf(data: unknown, usd = 0.01): CallResult {
  return {
    message: { role: "assistant", content: JSON.stringify(data) },
    finish: "stop",
    host: "openai",
    model: "gpt-6.1-sol",
    ms: 1,
    inTok: 1000,
    cachedTok: 0,
    outTok: 500,
    thinkTok: 0,
    usd,
  } as CallResult;
}

const isPlan = (o: Opts) => o.messages[0]?.content === planSystem();
const isEdit = (o: Opts) => String(o.messages[0]?.content ?? "").startsWith(editPrompt());

/**
 * The planner, the writer (every page "Private label leads the growth.") and the editor (it says "drives"). The
 * editor's call waits for `gate` when one is given, so a test can act while the deck polishes.
 */
function model(gate?: Promise<void>) {
  const calls: string[] = [];
  const chatJSON = async (o: Opts) => {
    if (isEdit(o)) {
      calls.push("edit");
      await gate;
      const shown = (
        JSON.parse(String(o.messages[1]?.content ?? "{}")) as {
          slides: { n: number; texts: string[] }[];
        }
      ).slides;
      const data = {
        slides: shown.map((x) => ({
          n: x.n,
          texts: x.texts.map((t) =>
            t === "Private label leads the growth." ? "Private label drives the growth." : t
          ),
        })),
      };
      return { data, calls: [callOf(data)] };
    }
    if (isPlan(o)) {
      calls.push("plan");
      const user = String(o.messages[1]?.content ?? "");
      const n = Number(/THE OUTLINE \((\d+) rows/.exec(user)?.[1] ?? 0);
      const plan = {
        cover: "",
        rows: Array.from({ length: n }, (_, i) => ({
          row: i + 1,
          job: `Job ${i + 1}`,
          claim: `Claim ${i + 1}`,
          refs: [],
          example: i % 2 ? "example-bluf" : "example-kpi-band",
          exhibit: "A chart of the point",
        })),
      };
      return { data: plan, calls: [callOf(plan)] };
    }
    calls.push("write");
    const data = {
      label: "Market",
      title: "The market is growing",
      html: '<p>Private label leads the growth.</p><div style="height:340px"></div>',
      charts: [],
      facts: [],
    };
    return { data, calls: [callOf(data)] };
  };
  return { model: { chatJSON: chatJSON as never }, calls };
}

const DOC_ID = "00000000-0000-4000-8000-0000000000d1";

/**
 * The runner's services over memory: files by path, one deck document (its version and bytes), and the real polish
 * (polishSaved) on them. `failSave`: the polish's save throws.
 */
function services(m: FileServices["model"], opts: { failSave?: boolean } = {}) {
  const files = new Map<string, Buffer>();
  const docs = new Map<string, { version: number; bytes: Buffer }>();
  const added: AgentResult[] = [];
  const polished: AgentResult[] = [];
  const info = vi.fn();
  const { svc, mem, calls } = fakeServices({
    model: m,
    putFile: async (path, bytes) => {
      files.set(path, bytes);
    },
    addDocument: async (_job, made) => {
      added.push(made);
      docs.set(DOC_ID, { version: 1, bytes: made.bytes });
      return DOC_ID;
    },
    polishDeck: (_job, early, made) => {
      polished.push(made);
      return polishSaved(
        {
          read: async () => docs.get(early.documentId) ?? null,
          kit: async (deck) => {
            const at = deck.kit ? kitPath(WS, early.documentId, deck.kit.sha) : null;
            const bytes = at ? files.get(at) : undefined;
            return bytes && deck.kit ? readKit(bytes, deck.kit.sha) : null;
          },
          save: async (expect, deck) => {
            if (opts.failSave) throw new Error("the store is down");
            const now = docs.get(early.documentId)!;
            if (now.version !== expect) throw new StaleDeck();
            docs.set(early.documentId, {
              version: expect + 1,
              bytes: Buffer.isBuffer(deck) ? deck : deckBytes(deck),
            });
          },
        },
        early,
        made.bytes
      );
    },
  });
  const warn = vi.fn();
  const error = vi.fn();
  svc.log = { info, warn, error };
  return { svc, mem, calls, files, docs, added, polished, info, warn, error };
}

/**
 * The services a change to the deck saved early runs on, over the same memory (as deck-edit-services.ts wires them):
 * `polishing` reads the running make job that saved this deck early, and the save refuses a deck changed since it was
 * read (replaceSimpleDeck: changed meanwhile).
 */
function withChange(s: ReturnType<typeof services>) {
  Object.assign(s.svc, {
    fileOf: async () => ({ title: "German coffee pods", format: "simpleslides" }),
    readDocument: async () => s.docs.get(DOC_ID)!.bytes,
    readVersions: async () => [],
    heldBy: async () => null,
    editRunning: async () => false,
    polishing: async (_ws: string, documentId: string) =>
      [...s.mem.jobs.values()].some(
        (j) => j.status === "running" && j.detail.early?.documentId === documentId
      ),
    readKit: async (_ws: string, _id: string, deck: SimpleDeck) => {
      const at = deck.kit ? kitPath(WS, DOC_ID, deck.kit.sha) : null;
      const bytes = at ? s.files.get(at) : undefined;
      return bytes && deck.kit ? readKit(bytes, deck.kit.sha) : null;
    },
    checkOut: async () => ({ ok: true, took: true, release: async () => {} }),
    replaceDocument: async (_job: unknown, id: string, made: AgentResult) => {
      const now = s.docs.get(id)!;
      if (made.replaces?.basedOn && deckSha(now.bytes) !== made.replaces.basedOn)
        throw new AgentError(simpleChangeLines().changed_meanwhile);
      s.docs.set(id, { version: now.version + 1, bytes: made.bytes });
      return { earlier: now.version };
    },
  } satisfies Partial<FileServices>);
}

/** "Shorten slide 2" asked of the deck: what Start answers (a running job, or why it did not start). */
async function askChange(svc: FileServices) {
  const offer = await createOffer(svc, {
    threadId: THREAD,
    workspaceId: WS,
    userId: USER,
    documentId: null,
    format: "pptx",
    request: { what: "shorten slide 2" },
    hints: { edit: { fileId: DOC_ID, changes: [{ slide: 2, change: "Shorter" }] } as never },
  });
  return startJob(svc, (offer as { offerId: string }).offerId, {
    userId: USER,
    answers: {},
    onlyPartsWithMaterial: false,
  });
}

async function start(svc: FileServices, sign?: string) {
  const offer = await createOffer(svc, {
    threadId: THREAD,
    workspaceId: WS,
    userId: USER,
    documentId: null,
    format: "pptx",
    request: { what: "slides of the market answers" },
    hints: { outline: OUTLINE },
  });
  // The analyst retitles slide 3 on the card: a signed title, which the deck keeps word for word.
  if (sign) {
    const o = offer as { offerId: string; outline: { id: string; title: string }[] };
    await saveCard(svc, o.offerId, {
      cardVersion: 0,
      outline: o.outline.map((r, i) => ({ id: r.id, title: i === 1 ? sign : r.title })),
    });
  }
  const job = await startJob(svc, (offer as { offerId: string }).offerId, {
    userId: USER,
    answers: {},
    onlyPartsWithMaterial: false,
  });
  return (job as FileJob).id;
}

async function settled(svc: FileServices, jobId: string): Promise<FileJob> {
  await vi.waitFor(
    async () => expect((await svc.store.getJob(jobId))!.status).not.toBe("running"),
    { timeout: 30_000, interval: 10 }
  );
  return fileJobSchema.parse(await readJob(svc, jobId));
}

/** Waits until the job has saved its deck early. */
async function savedEarly(svc: FileServices, jobId: string) {
  await vi.waitFor(async () => expect((await svc.store.getJob(jobId))!.detail.early).toBeTruthy(), {
    timeout: 30_000,
    interval: 10,
  });
  return (await svc.store.getJob(jobId))!.detail.early!;
}

const deckIn = (bytes: Buffer): SimpleDeck => readSimpleDeck(JSON.parse(bytes.toString("utf8")))!;

/** A deck with its random ids (slides, pictures, kit) numbered in order of appearance, so two runs compare. */
function normal(bytes: Buffer): string {
  const ids = new Map<string, string>();
  return bytes
    .toString("utf8")
    .replace(/s_[0-9a-f]{8}/g, (id) => {
      if (!ids.has(id)) ids.set(id, `s_${ids.size}`);
      return ids.get(id)!;
    })
    .replace(/"date":"[^"]*"/g, '"date":"D"');
}

/** Gate the editor: the deck is written and saved early, and the finishing step waits on `open()`. */
function gated() {
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  return { gate, open };
}

describe("deck latency PR 2: the deck opens when it is written (setting:slides.early_open)", () => {
  it("setting off: today's path exactly — one save at the end, no early deck, the same calls and charge as on", async () => {
    settings(false);
    const off = model();
    const a = services(off.model);
    const offJob = await settled(a.svc, await start(a.svc));
    expect(offJob.status).toBe("done");
    expect(offJob.openable).toBeUndefined();
    expect(a.added).toHaveLength(1);
    expect(a.polished).toHaveLength(0);
    expect((await a.svc.store.getJob(offJob.id))!.detail.early).toBeUndefined();

    // The same deck with the setting on and nobody touching it: the same calls, spend and charge, and the same deck.
    settings(true);
    const on = model();
    const b = services(on.model);
    const onJob = await settled(b.svc, await start(b.svc));
    expect(onJob.status).toBe("done");
    expect(on.calls).toEqual(off.calls);
    expect(b.calls.settle).toEqual(a.calls.settle.map((s) => ({ ...s, jobId: onJob.id })));
    expect(onJob.chargedUsd).toBe(offJob.chargedUsd);
    expect(normal(b.docs.get(DOC_ID)!.bytes)).toBe(normal(a.added[0]!.bytes));
  }, 60_000);

  it("setting off: wired with polishDeck, a deck is made exactly as by a runner without it (staging's wiring)", async () => {
    settings(false);
    // A signed title the writer does not keep, so the result line, flags and record carry staging's signed-title parts.
    const sign = "Discounters undercut the leading brand";
    /** One run: every model call in full, every file written, every log line, the stored deck and the job's row. */
    const run = async (wired: boolean) => {
      const m = model();
      const asked: string[] = [];
      const chatJSON = m.model.chatJSON as unknown as (o: Opts) => Promise<unknown>;
      const recorded = {
        chatJSON: (async (o: Opts) => {
          asked.push(JSON.stringify({ model: o.model, messages: o.messages }));
          return chatJSON(o);
        }) as never,
      };
      const s = services(recorded);
      if (!wired) delete s.svc.polishDeck;
      const put = s.svc.putFile;
      const writes: string[] = [];
      s.svc.putFile = async (path, bytes, mime) => {
        writes.push(`${path.split("/").slice(3).join("/")} ${mime}`);
        return put(path, bytes, mime);
      };
      const logs: string[] = [];
      const info = s.svc.log.info;
      s.svc.log = {
        ...s.svc.log,
        info: (o: object, msg: string) => {
          logs.push(msg);
          info(o, msg);
        },
        warn: (_o: object, msg: string) => logs.push(`warn ${msg}`),
      };
      const job = await settled(s.svc, await start(s.svc, sign));
      const row = (await s.svc.store.getJob(job.id))!;
      // The row as it reads with its clock taken out: its job id, wall times and step times.
      const detail = JSON.stringify(row.detail)
        .replaceAll(job.id, "JOB")
        .replace(/"\d{4}-\d\d-\d\dT[\d:.]+Z"/g, '"T"')
        .replace(/"ms":\d+/g, '"ms":0');
      return {
        s,
        job,
        row,
        asked,
        // The job id first: one that starts with digits only would lose them to the time stamp's strip.
        writes: writes.map((w) => w.replace(job.id, "JOB").replace(/^\d+-/, "")),
        logs,
        detail,
      };
    };
    const staging = await run(false);
    const wired = await run(true);

    expect(wired.job.status).toBe("done");
    expect(staging.job.status).toBe("done");
    // Nothing of this PR ran: no deck saved early, nothing to open while it polishes, no polish, one save at the end.
    expect(wired.row.detail.early).toBeUndefined();
    expect(wired.job.openable).toBeUndefined();
    expect(wired.s.polished).toHaveLength(0);
    expect(wired.s.added).toHaveLength(1);
    expect(wired.logs.filter((l) => /early_open|polish/.test(l))).toEqual([]);
    // The same model calls, word for word and in order (no model call reads a slide id).
    expect(wired.asked).toEqual(staging.asked);
    expect(wired.asked.length).toBeGreaterThan(0);
    // The same deck stored, the same files written, the same log.
    expect(normal(wired.s.added[0]!.bytes)).toBe(normal(staging.s.added[0]!.bytes));
    expect(wired.writes).toEqual(staging.writes);
    expect(wired.logs).toEqual(staging.logs);
    // The same row: result line, flags, units, summary, signed-title line, record; the same spend and charge.
    expect(normal(Buffer.from(wired.detail))).toBe(normal(Buffer.from(staging.detail)));
    expect(wired.row.detail.flags.length).toBeGreaterThan(0);
    expect(wired.row.detail.outcome).toHaveProperty("signedKept");
    expect(wired.row.spentUsd).toBe(staging.row.spentUsd);
    expect(wired.job.chargedUsd).toBe(staging.job.chargedUsd);
    expect(wired.s.calls.settle).toEqual(
      staging.s.calls.settle.map((c) => ({ ...c, jobId: wired.job.id }))
    );
  }, 60_000);

  it("on: the deck opens before its polish ends, and an untouched deck ends as the finished deck's own bytes", async () => {
    settings(true);
    const g = gated();
    const m = model(g.gate);
    const s = services(m.model);
    const jobId = await start(s.svc);
    const early = await savedEarly(s.svc, jobId);
    await vi.waitFor(() => expect(m.calls).toContain("edit"));

    // Written, saved and openable while the editor still runs: the card reads it as polishing.
    const polishing = fileJobSchema.parse(await readJob(s.svc, jobId));
    expect(polishing.status).toBe("running");
    expect(polishing.openable).toEqual({ documentId: DOC_ID });
    expect(polishing.documentId).toBeNull();
    const written = deckIn(s.docs.get(DOC_ID)!.bytes);
    expect(written.slides[1]!.html).toContain("Private label leads the growth.");
    expect(early).toMatchObject({ documentId: DOC_ID, version: 1 });

    g.open();
    const done = await settled(s.svc, jobId);
    expect(done.status).toBe("done");
    expect(done.documentId).toBe(DOC_ID);
    expect(done.openable).toBeUndefined();
    // One document, saved early; the finished deck saved over it byte for byte.
    expect(s.added).toHaveLength(1);
    expect(s.polished).toHaveLength(1);
    expect(s.docs.get(DOC_ID)!.bytes.equals(s.polished[0]!.bytes)).toBe(true);
    expect(deckIn(s.docs.get(DOC_ID)!.bytes).slides[1]!.html).toContain(
      "Private label drives the growth."
    );
  }, 60_000);

  it("on: a hand edit on slide 2 while it polishes keeps slide 2, and the other slides are still polished", async () => {
    settings(true);
    const g = gated();
    const s = services(model(g.gate).model);
    const jobId = await start(s.svc);
    const early = await savedEarly(s.svc, jobId);

    // The analyst retitles slide 2 by hand (a new version, as the editor saves it).
    const now = s.docs.get(DOC_ID)!;
    const deck = deckIn(now.bytes);
    const mine = deck.slides[1]!;
    const edited: SimpleDeck = {
      ...deck,
      slides: deck.slides.map((sl) =>
        sl.id === mine.id ? { ...sl, env: { ...sl.env!, title: "My own title" }, by: "hand" } : sl
      ),
    };
    s.docs.set(DOC_ID, { version: now.version + 1, bytes: deckBytes(edited) });
    expect(slidePrint(edited.slides[1]!)).not.toBe(early.slides[mine.id]);

    g.open();
    const done = await settled(s.svc, jobId);
    expect(done.status).toBe("done");
    const after = deckIn(s.docs.get(DOC_ID)!.bytes);
    // Slide 2 is the analyst's: their title and the words as written, not the editor's.
    expect(after.slides[1]!.id).toBe(mine.id);
    expect(after.slides[1]!.env!.title).toBe("My own title");
    expect(after.slides[1]!.html).toContain("Private label leads the growth.");
    // Slide 3 nobody touched: polished.
    expect(after.slides[2]!.html).toContain("Private label drives the growth.");
    expect(s.docs.get(DOC_ID)!.version).toBe(now.version + 2);
    // The dropped change is logged, by slide.
    expect(s.info).toHaveBeenCalledWith(
      expect.objectContaining({ jobId, slide: mine.id }),
      "simpleslides.polish.skipped_user_edit"
    );
  }, 60_000);

  it("on: a late failure (a restart while it polishes) keeps the deck as written, and the job ends done", async () => {
    settings(true);
    const g = gated();
    const s = services(model(g.gate).model);
    const jobId = await start(s.svc);
    await savedEarly(s.svc, jobId);
    const written = s.docs.get(DOC_ID)!.bytes;

    // A deploy's SIGTERM: live work is stopped with a restart reason (it waits for the run, so the gate opens after).
    const stopping = stopLiveWork();
    g.open();
    await stopping;
    const done = await settled(s.svc, jobId);
    expect(done.status).toBe("done");
    expect(done.documentId).toBe(DOC_ID);
    expect(s.polished).toHaveLength(0);
    expect(s.docs.get(DOC_ID)!.bytes.equals(written)).toBe(true);
  }, 60_000);

  it("on: a polish that can't be saved keeps the deck as written, and the job ends done", async () => {
    settings(true);
    const s = services(model().model, { failSave: true });
    const jobId = await start(s.svc);
    const done = await settled(s.svc, jobId);
    expect(done.status).toBe("done");
    expect(done.documentId).toBe(DOC_ID);
    expect(s.polished).toHaveLength(1);
    expect(deckIn(s.docs.get(DOC_ID)!.bytes).slides[1]!.html).toContain(
      "Private label leads the growth."
    );
  }, 60_000);

  it("on: the row's early write failing once never stops the progress writes after it; the deck saved early is still the one polished", async () => {
    settings(true);
    const g = gated();
    const m = model(g.gate);
    const s = services(m.model);
    const update = s.svc.store.updateJob.bind(s.svc.store);
    let thrown = false;
    const after: string[] = [];
    s.svc.store.updateJob = async (id, patch, ifRunning) => {
      if (!thrown && patch.detail?.early) {
        thrown = true;
        throw new Error("a DB blip");
      }
      if (thrown && patch.status !== "done") after.push(Object.keys(patch.detail ?? {}).join(","));
      return update(id, patch, ifRunning);
    };
    const jobId = await start(s.svc);
    await vi.waitFor(() => expect(m.calls).toContain("edit"));
    expect(thrown).toBe(true);
    // The row doesn't say it opened early: no Open on the card while it polishes, and the failure is an error.
    expect(fileJobSchema.parse(await readJob(s.svc, jobId)).openable).toBeUndefined();
    expect(s.error).toHaveBeenCalledWith(
      expect.objectContaining({ jobId, documentId: DOC_ID }),
      "simpleslides.early_open.not_marked"
    );

    g.open();
    const done = await settled(s.svc, jobId);
    expect(done.status).toBe("done");
    // The step and progress writes after the failed one were made (none dropped as "not saved").
    expect(after.length).toBeGreaterThan(0);
    expect(s.warn.mock.calls.filter(([, msg]) => /not saved/.test(String(msg)))).toEqual([]);
    expect((await s.svc.store.getJob(jobId))!.stepIndex).toBe(done.stepIndex);
    // One deck: the one saved early, polished; never a second one beside it.
    expect(s.added).toHaveLength(1);
    expect(done.documentId).toBe(DOC_ID);
    expect(deckIn(s.docs.get(DOC_ID)!.bytes).slides[1]!.html).toContain(
      "Private label drives the growth."
    );
  }, 60_000);

  it("on: a deck deleted while it polishes ends the job done with no file (Open leads nowhere)", async () => {
    settings(true);
    const g = gated();
    const s = services(model(g.gate).model);
    const jobId = await start(s.svc);
    await savedEarly(s.svc, jobId);
    s.docs.delete(DOC_ID);

    g.open();
    const done = await settled(s.svc, jobId);
    expect(done.status).toBe("done");
    expect(done.documentId).toBeNull();
    expect((await s.svc.store.getJob(jobId))!.resultDocumentId).toBeNull();
    expect(s.info).toHaveBeenCalledWith(
      expect.objectContaining({ jobId, gone: true }),
      "simpleslides.polish.applied"
    );
  }, 60_000);

  it("on: a change asked while the deck polishes doesn't start and charges nothing; asked once it is polished, it runs on the polished deck", async () => {
    settings(true);
    const g = gated();
    const s = services(model(g.gate).model);
    withChange(s);
    const jobId = await start(s.svc);
    await savedEarly(s.svc, jobId);

    // Asked while it polishes: refused before anything is spent, in Moe's calm line.
    const early = await askChange(s.svc);
    expect(early).toMatchObject({ status: 409, error: "polishing" });
    expect((early as { message: string }).message).toMatch(/still polishing/);
    expect([...s.mem.jobs.values()].map((j) => j.id)).toEqual([jobId]);
    expect(s.calls.settle).toEqual([]);

    // The polish lands untouched by any change.
    g.open();
    expect((await settled(s.svc, jobId)).status).toBe("done");
    expect(s.docs.get(DOC_ID)!.version).toBe(2);
    expect(s.calls.settle.map((c) => c.jobId)).toEqual([jobId]);

    // Asked once polished: it runs, reads the polished deck, and saves over it.
    const later = await askChange(s.svc);
    expect(later).toMatchObject({ status: "running" });
    const changed = await settled(s.svc, (later as FileJob).id);
    expect(changed.status).toBe("done");
    expect(changed.edited?.fileId).toBe(DOC_ID);
    expect(s.docs.get(DOC_ID)!.version).toBe(3);
  }, 60_000);
});
