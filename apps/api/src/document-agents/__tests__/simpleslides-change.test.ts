/**
 * A simpleslides deck changed by asking, through the job runner, with a fake writer: no database, no paid call. The
 * change card is the .pptx change's; Start holds the deck's check-out, the named slides are written again by the same
 * writer and checks that made them (with the other slides as context), every other page keeps its bytes, and the deck is
 * saved as a new version of the same document. A rename by asking, or by hand, redraws the cover.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fileJobSchema,
  fileOfferSchema,
  readSimpleDeck,
  type FileJob,
  type SimpleDeck,
  type SimpleDeckPlan,
} from "@simplesurface/shared";
import {
  createOffer,
  offerShown,
  readJob,
  startJob,
  stopJob,
  type FileServices,
} from "../../lib/file-jobs.js";
import { EMPTY_SNAPSHOT, fill, setSnapshot, type Snapshot } from "../../moe-content/store.js";
import { buildLines } from "../../simpleslides/words.js";
import { planSystem } from "../../simpleslides/plan.js";
import {
  applySlideOp,
  kitBytes,
  kitPath,
  readKit,
  rebuildDeck,
  type SlideKit,
} from "../../simpleslides/deck.js";
import { retitledDeck } from "../../simpleslides/change.js";
import { CHANGE_REACH } from "../../simpleslides/change-reach.js";
import { figureLinesOf } from "../../simpleslides/deck.js";
import { batteryWritten, KIT } from "../../simpleslides/__tests__/fixtures/deck-v2.js";
import { makeFileSpec } from "../make-file.js";
import type { CallResult } from "../../moe-next/llm.js";
import type { OutlineIn } from "../deck-material.js";
import type { AgentResult } from "../types.js";
import { fakeServices, THREAD, USER, WS } from "./helpers.js";

const DECK = "00000000-0000-4000-8000-0000000000e1";

const OUTLINE: OutlineIn[] = [
  { title: "The German pod market reached €1.9B in 2025", from: { answers: [1] } },
  { title: "Discounters sell far below the leading brand", from: { answers: [2] } },
  { title: "Private label is where the growth is", from: { answers: [1] } },
];

const switchOn = (more: [string, unknown][] = []) => {
  const on: [string, unknown][] = [
    ["setting:slides.simpleslides", 1],
    ["setting:slides.edit.casual", 0],
    ["setting:slides.edit.serious", 0],
    ...more,
  ];
  const snap: Snapshot = {
    version: 99,
    values: new Map<string, unknown>(on),
    hashes: new Map(on.map(([k, v]) => [k, String(v)])),
  };
  setSnapshot(snap);
};

afterEach(() => setSnapshot(EMPTY_SNAPSHOT));

type Msg = { role: string; content: unknown };
type Opts = { model: string; messages: Msg[] };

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
const CHANGE_ASK = "The analyst asks for this slide to change:";

/**
 * The writer. A plan call gets a plan that passes; a page call an envelope placing the first figure its facts show. A
 * page changed by asking (its last turn is prompt:slides.CHANGE) comes back titled with the change; a new page with
 * "A new slide". `fail`: every change call fails outright. `keep`: a changed page comes back as it stood, only its
 * title changed. `same`: a changed page comes back exactly as it stood. `hold`: the second page call waits until
 * `release()`. `notDone`: every page reply carries it as `not_done` (what the writer says it could not do; any value,
 * as a model might send it). `fixNotDone`: a changed page's first reply fails code's check (a figure ref no fact has)
 * and the fix round's reply passes, carrying this `not_done`. `chart`: every plan row names this chart kind (the pages
 * draw no chart).
 */
function writer(
  o: {
    chart?: string;
    fail?: boolean;
    keep?: boolean;
    same?: boolean;
    hold?: boolean;
    notDone?: unknown;
    fixNotDone?: string;
  } = {}
) {
  const calls: Opts[] = [];
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  const chatJSON = async (opts: Opts) => {
    calls.push(opts);
    if (o.hold && calls.filter((c) => !isPlan(c)).length === 2) await held;
    if (isPlan(opts)) {
      const user = String(opts.messages[1]?.content ?? "");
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
          ...(o.chart ? { chart: o.chart } : {}),
        })),
      };
      return { data: plan, calls: [callOf(plan)] };
    }
    const last = String(opts.messages.at(-1)?.content ?? "");
    const change = last.startsWith(CHANGE_ASK)
      ? last.slice(CHANGE_ASK.length).split("\n")[0]!.trim()
      : null;
    if (change !== null && o.fail) throw new Error("host down");
    // The fix round of a changed page: its change's turn is two turns back.
    const fixing = String(opts.messages.at(-3)?.content ?? "").startsWith(CHANGE_ASK);
    if (o.fixNotDone !== undefined && (change !== null || fixing)) {
      const data = {
        label: "Market",
        title: "Changed after the fix round",
        html: fixing
          ? '<p>Private label leads the growth.</p><div style="height:340px"></div>'
          : '<p>Private label grew {Z9:n99} last year.</p><div style="height:340px"></div>',
        charts: [],
        facts: [],
        not_done: fixing ? o.fixNotDone : "the first reply's reason",
      };
      return { data, calls: [callOf(data)] };
    }
    const said = o.notDone !== undefined ? { not_done: o.notDone } : {};
    if (change !== null && o.same) {
      const data = { ...JSON.parse(String(opts.messages.at(-2)!.content)), ...said };
      return { data, calls: [callOf(data)] };
    }
    if (change !== null && o.keep) {
      const was = JSON.parse(String(opts.messages.at(-2)!.content)) as Record<string, unknown>;
      const data = { ...was, title: `Changed: ${change}` };
      return { data, calls: [callOf(data)] };
    }
    const user = String(opts.messages.find((m) => m.role === "user")?.content ?? "");
    const ref = /\[([A-Za-z]\d+:n\d+)\]/.exec(user)?.[1];
    const fills = '<div style="height:340px"></div>';
    const data = {
      label: "Market",
      title: change !== null ? `Changed: ${change}` : "The market is growing",
      html: ref
        ? `<div class="ss-grid-2"><div class="ss-tile ss-accent"><div class="ss-tile-value">{${ref}}</div><div class="ss-tile-label">In 2025</div></div><p>Private label leads the growth.</p></div>${fills}`
        : `<p>Private label leads the growth.</p>${fills}`,
      charts: [],
      facts: [],
      ...said,
    };
    return { data, calls: [callOf(data)] };
  };
  return { model: { chatJSON: chatJSON as never }, calls, release: () => release() };
}

/** Pages written: every page call (not the plan), in order. */
const pageCalls = (w: ReturnType<typeof writer>) => w.calls.filter((c) => !isPlan(c));

async function settled(svc: FileServices, jobId: string): Promise<FileJob> {
  await vi.waitFor(
    async () => expect((await svc.store.getJob(jobId))!.status).not.toBe("running"),
    { timeout: 30_000, interval: 10 }
  );
  return fileJobSchema.parse(await readJob(svc, jobId));
}

/** A deck made by the simpleslides job (cover, 3 pages, Sources), and its kit. */
async function madeDeck(
  w: ReturnType<typeof writer> = writer(),
  made: AgentResult[] = []
): Promise<{ bytes: Buffer; kit: { sha: string; bytes: Buffer } }> {
  switchOn();
  const { svc } = fakeServices({
    model: w.model,
    addDocument: async (_job, m) => {
      made.push(m);
      return DECK;
    },
  });
  const offer = await createOffer(svc, {
    threadId: THREAD,
    workspaceId: WS,
    userId: USER,
    documentId: null,
    format: "pptx",
    request: { what: "slides of the market answers" },
    hints: { outline: OUTLINE },
  });
  const job = await startJob(svc, (offer as { offerId: string }).offerId, {
    userId: USER,
    answers: {},
    onlyPartsWithMaterial: false,
  });
  expect((await settled(svc, (job as FileJob).id)).status).toBe("done");
  return { bytes: made[0]!.bytes, kit: made[0]!.kit! };
}

const deckOfBytes = (b: Buffer): SimpleDeck => readSimpleDeck(JSON.parse(b.toString("utf8")))!;

/**
 * The services a change runs on: the deck as stored now, its kits by name (a new one as the runner stores it), a
 * check-out that says when it is held, and a save that records what it saved and makes it the deck stored now.
 */
function changeServices(
  start: { bytes: Buffer; kit: { sha: string; bytes: Buffer } },
  model: FileServices["model"],
  over: Partial<FileServices> = {}
) {
  let current = start.bytes;
  const kits = new Map([[start.kit.sha, start.kit.bytes]]);
  const events: string[] = [];
  let held = false;
  const saved: AgentResult[] = [];
  const s = fakeServices({
    model,
    readDocument: async () => current,
    readVersions: async () => [],
    fileOf: async () => ({ title: "German coffee pods", format: "simpleslides" }),
    heldBy: async () => null,
    editRunning: async () => false,
    readKit: async (_ws, _id, deck) => {
      const b = deck.kit ? kits.get(deck.kit.sha) : null;
      return b ? readKit(b, deck.kit!.sha) : null;
    },
    putFile: async (path, bytes) => {
      const m = /kit-([0-9a-f]{64})\.json$/.exec(path);
      if (m) kits.set(m[1]!, bytes);
    },
    checkOut: async () => {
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
    replaceDocument: async (_job, _id, made) => {
      events.push(`saved while ${held ? "held" : "free"}`);
      saved.push(made);
      current = made.bytes;
      return { earlier: 3 };
    },
    ...over,
  });
  return { ...s, events, saved, kits, now: () => current };
}

async function change(
  t: ReturnType<typeof changeServices>,
  edit: Record<string, unknown>
): Promise<FileJob> {
  const offer = fileOfferSchema.parse(
    await createOffer(t.svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: null,
      format: "pptx",
      request: { what: "change the deck" },
      hints: { edit: { fileId: DECK, ...edit } as never },
    })
  );
  const job = await startJob(t.svc, offer.offerId, {
    userId: USER,
    answers: {},
    onlyPartsWithMaterial: false,
  });
  expect(job).toMatchObject({ status: "running" });
  const done = await settled(t.svc, (job as FileJob).id);
  await vi.waitFor(() => expect(t.events.at(-1)).toBe("given back"));
  return done;
}

describe("a simpleslides deck changed by asking", () => {
  // First in the file: the pace is kept per workspace for a few minutes once read.
  it("review-1415 m3: a pace read that hangs never slows the card: it is shown without the line after 1.5 s", async () => {
    const start = await madeDeck();
    const t = changeServices(start, writer().model);
    t.svc.store.recentDone = () => new Promise(() => undefined);
    const offer = fileOfferSchema.parse(
      await createOffer(t.svc, {
        threadId: THREAD,
        workspaceId: WS,
        userId: USER,
        documentId: null,
        format: "pptx",
        request: { what: "shorten slide 2" },
        hints: { edit: { fileId: DECK, changes: [{ slide: 2, change: "Shorter" }] } },
      })
    );
    const began = Date.now();
    const shown = fileOfferSchema.parse(await offerShown(t.svc, t.mem.offers.get(offer.offerId)!));
    expect(Date.now() - began).toBeLessThan(3_000);
    expect(shown.pace).toBeUndefined();
    expect(shown.edit?.changes[0]?.seen).toBe("Slide 2 · “The market is growing”");
  }, 60_000);

  it("'shorten slides 2 and 3': written again with the deck as context; every other page keeps its bytes; one line", async () => {
    const start = await madeDeck();
    const before = deckOfBytes(start.bytes);
    expect(before.slides).toHaveLength(5);
    const w = writer();
    const t = changeServices(start, w.model);
    // The card is the change card (no "no deck it can change"), with each slide named as the deck shows it.
    const offer = fileOfferSchema.parse(
      await createOffer(t.svc, {
        threadId: THREAD,
        workspaceId: WS,
        userId: USER,
        documentId: null,
        format: "pptx",
        request: { what: "shorten slides 2 and 3" },
        hints: {
          edit: {
            fileId: DECK,
            changes: [
              { slide: 2, change: "Shorter" },
              { slide: 3, change: "Lead with the price gap" },
            ],
          },
        },
      })
    );
    expect(offer.edit?.changes.map((c) => c.slide)).toEqual([2, 3]);
    const shown = await offerShown(t.svc, t.mem.offers.get(offer.offerId)!);
    expect(shown.edit?.changes[0]?.seen).toBe("Slide 2 · “The market is growing”");
    const job = fileJobSchema.parse(
      await startJob(t.svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: false,
      })
    );
    expect(job.editing).toEqual({ fileId: DECK, slides: [2, 3], title: false });
    // A change to a simpleslides deck is a deck job from the start (the changed file's format), so its card's
    // downloads are the deck's exporter's, never the stored JSON (live 26 Nov: "PPTX" saved a .txt of the deck).
    expect(job.deck).toBe("simpleslides");
    expect(t.mem.jobs.get(job.id)!.detail.answers.deck).toBe("simpleslides");
    const done = await settled(t.svc, job.id);
    expect(done.deck).toBe("simpleslides");
    await vi.waitFor(() => expect(t.events.at(-1)).toBe("given back"));
    expect(done.status).toBe("done");
    // The check-out is held while it runs, and given back after the save.
    expect(t.events).toEqual(["checked out", "saved while held", "given back"]);
    expect(t.calls.addDocument).toEqual([]);
    expect(done.edited).toEqual({
      fileId: DECK,
      line: "Slides 2 and 3 changed; the other 2 are as they were.",
      earlier: 3,
    });
    // Two page calls, no plan: one call per changed slide (no fix round when the page passes).
    expect(w.calls).toHaveLength(2);
    expect(pageCalls(w)).toHaveLength(2);
    const ask = pageCalls(w).find((c) => String(c.messages.at(-1)!.content).includes("Shorter"))!;
    // The writer reads the page as it stands, the change in the analyst's words, and the other slides as context.
    expect(ask.messages.at(-2)).toMatchObject({ role: "assistant" });
    expect(String(ask.messages.at(-2)!.content)).toContain("The market is growing");
    // The other slides are one line each (fact-library, CTO answer 2): their titles, never their pages.
    expect(String(ask.messages[1]!.content)).toMatch(/--- Slide 3: [^\n]* \| adapts /);
    expect(String(ask.messages[1]!.content)).not.toContain("Private label leads the growth.");
    const after = deckOfBytes(t.saved[0]!.bytes);
    expect(after.slides.map((s) => s.id)).toEqual(before.slides.map((s) => s.id));
    expect(after.slides[1]!.env!.title).toBe("Changed: Shorter");
    expect(after.slides[2]!.env!.title).toBe("Changed: Lead with the price gap");
    expect(after.slides[1]!.html).toContain("Changed: Shorter");
    // The untouched page keeps its bytes, and so does the kit (nothing new was read).
    expect(JSON.stringify(after.slides[3])).toBe(JSON.stringify(before.slides[3]));
    expect(after.kit).toEqual(before.kit);
    // Its figure is still code's, from its ref (the same figure guard).
    expect(after.slides[1]!.html).toMatch(/<span class="fig" data-fig="A1:n\d+"/);
    expect(t.saved[0]!.replaces?.rename).toBeUndefined();
    expect(t.saved[0]!.documentFormat).toBe("simpleslides");
    // A change finished before Start carried the deck answer still reads as a deck: the maker's record says so.
    delete t.mem.jobs.get(job.id)!.detail.answers.deck;
    expect(fileJobSchema.parse(await readJob(t.svc, job.id)).deck).toBe("simpleslides");
  }, 60_000);

  it("'add a slide after 3 on the top players' and 'remove slide 4': one plan call, one page; the count changes as asked", async () => {
    const start = await madeDeck();
    const before = deckOfBytes(start.bytes);
    const w = writer();
    const t = changeServices(start, w.model);
    const done = await change(t, {
      changes: [
        {
          kind: "add",
          slide: 3,
          change: "The top players and their shares",
          headline: "Three brands sell most pods",
          from: { answers: [1] },
        },
        { kind: "remove", slide: 4 },
      ],
    });
    expect(done.status).toBe("done");
    expect(done.edited?.line).toBe(
      "A new slide added after 3; slide 4 removed; the other 3 are as they were."
    );
    // The planner once (for the new slide), the writer once.
    expect(w.calls.filter(isPlan)).toHaveLength(1);
    expect(pageCalls(w)).toHaveLength(1);
    const after = deckOfBytes(t.saved[0]!.bytes);
    // Cover, pages 2 and 3, the new page, the Sources slide: still five, page 4 gone.
    expect(after.slides).toHaveLength(5);
    expect(after.slides.map((s) => s.id)).not.toContain(before.slides[3]!.id);
    expect(after.slides.slice(0, 3).map((s) => s.id)).toEqual(
      before.slides.slice(0, 3).map((s) => s.id)
    );
    const added = after.slides[3]!;
    expect(added.env!.title).toBe("The market is growing");
    expect(added.row!.title).toBe("Three brands sell most pods");
    expect((after.plan as SimpleDeckPlan).rows[added.id]).toMatchObject({ claim: "Claim 1" });
    expect((after.plan as SimpleDeckPlan).rows[before.slides[3]!.id]).toBeUndefined();
    // The pages before it keep their bytes (same place, same count, same title).
    for (const k of [1, 2])
      expect(JSON.stringify(after.slides[k])).toBe(JSON.stringify(before.slides[k]));
    // What the new slide names joined the kit: a new kit, stored beside the deck before it is saved.
    expect(after.kit!.sha).not.toBe(before.kit!.sha);
    expect(t.kits.has(after.kit!.sha)).toBe(true);
    expect(kitPath(WS, DECK, after.kit!.sha)).toBeTruthy();
  }, 60_000);

  it("deck-progress: the card says how long first, then counts the slides written, and Saving", async () => {
    const start = await madeDeck();
    const w = writer();
    const t = changeServices(start, w.model);
    const counts: unknown[] = [];
    let saving: string | undefined;
    const update = t.svc.store.updateJob.bind(t.svc.store);
    t.svc.store.updateJob = async (id, patch, ifRunning) => {
      if (patch.detail?.progress) counts.push(patch.detail.progress);
      return update(id, patch, ifRunning);
    };
    const replace = t.svc.replaceDocument!.bind(t.svc);
    t.svc.replaceDocument = async (job, id, made, path) => {
      await vi.waitFor(async () => {
        saving = fileJobSchema.parse(await readJob(t.svc, job.id)).running?.stage;
        expect(saving).toBe("Saving");
      });
      return replace(job, id, made, path);
    };
    const edit = {
      changes: [
        { slide: 2, change: "Shorten it" },
        {
          kind: "add",
          slide: 3,
          change: "The top players and their shares",
          headline: "Three brands sell most pods",
          from: { answers: [1] },
        },
      ],
    };
    const offer = fileOfferSchema.parse(
      await createOffer(t.svc, {
        threadId: THREAD,
        workspaceId: WS,
        userId: USER,
        documentId: null,
        format: "pptx",
        request: { what: "change the deck" },
        hints: { edit: { fileId: DECK, ...edit } as never },
      })
    );
    // Before Start: no change of its kind has finished yet, so the pace the running card starts from.
    const shown = fileOfferSchema.parse(
      await offerShown(t.svc, (await t.svc.store.getOffer(offer.offerId))!)
    );
    expect(shown.pace).toMatchObject({ low: 0.8, high: 1.3 });
    expect(shown.pace!.perSlideSeconds).toBeGreaterThan(0);
    const done = await change(t, edit);
    expect(done.status).toBe("done");
    // Two slides written (one changed, one new): counted from none, one more as each ends.
    expect(counts[0]).toEqual({ done: 0, total: 2 });
    expect(counts.at(-1)).toEqual({ done: 2, total: 2 });
    expect(saving).toBe("Saving");
  }, 60_000);

  it("a new title by asking: the document's name, the cover and every page; no model call", async () => {
    const start = await madeDeck();
    const before = deckOfBytes(start.bytes);
    const w = writer();
    const t = changeServices(start, w.model);
    // Asked with stray spaces: the cover and the document's name take the one cleaned title.
    const done = await change(t, { changes: [], title: "  Pods in Germany:  the 2030 view " });
    expect(done.status).toBe("done");
    expect(w.calls).toHaveLength(0);
    expect(done.edited?.line).toBe(
      "The title is now “Pods in Germany: the 2030 view” on every slide."
    );
    const made = t.saved[0]!;
    expect(made.replaces?.rename).toBe("Pods in Germany: the 2030 view");
    const after = deckOfBytes(made.bytes);
    expect(after.title).toBe("Pods in Germany: the 2030 view");
    expect(after.slides[0]!.html).toContain("Pods in Germany: the 2030 view");
    expect(after.slides[0]!.html).not.toContain(before.title);
    // Every page's written form is as it was.
    for (const k of [1, 2, 3])
      expect(JSON.stringify(after.slides[k]!.env)).toBe(JSON.stringify(before.slides[k]!.env));
    // The kit carries the title, so the next change reads it.
    const kit = readKit(t.kits.get(after.kit!.sha)!, after.kit!.sha)!;
    expect(kit.input.title).toBe("Pods in Germany: the 2030 view");
  }, 60_000);

  // Walk 26 Nov: "set the title to “Hold German entry until sales recover”" went to the writer, which saved its own
  // title after 2m26s; the card said the title "becomes" the asked words. Exact words go on as given, by code.
  it("a title given exactly: on the slide as given, no model call, and the card reads it back from the saved deck", async () => {
    const start = await madeDeck();
    const before = deckOfBytes(start.bytes);
    const w = writer();
    const t = changeServices(start, w.model);
    const done = await change(t, {
      changes: [{ slide: 3, change: "Set the title to “Hold German entry until sales recover”" }],
    });
    expect(done.status).toBe("done");
    expect(w.calls).toHaveLength(0);
    const after = deckOfBytes(t.saved[0]!.bytes);
    expect(after.slides[2]!.env!.title).toBe("Hold German entry until sales recover");
    expect(after.slides[2]!.html).toContain("Hold German entry until sales recover");
    // Only the title changed: its body is as it was, and so is every other page.
    expect(after.slides[2]!.env!.html).toBe(before.slides[2]!.env!.html);
    expect(JSON.stringify(after.slides[1])).toBe(JSON.stringify(before.slides[1]));
    expect(done.edited?.line).toBe(
      "Slide 3 changed; the other 3 are as they were. Slide 3's title is now “Hold German entry until sales recover”."
    );
  }, 60_000);

  // 3.5.7: "a one-slide change takes seconds". The job's own time for a one-title change, from Start to the deck saved
  // and its check-out given back, with every step the runner takes (quote, check-out, read, kit, rebuild, save, settle).
  it("a one-slide title change takes milliseconds of the job's own time, not minutes (3.5.7)", async () => {
    const start = await madeDeck();
    const w = writer();
    const t = changeServices(start, w.model);
    const t0 = performance.now();
    const done = await change(t, {
      changes: [
        { slide: 2, change: "Set the title to “Discounters sell at half the brand's price”" },
      ],
    });
    const ms = performance.now() - t0;
    expect(done.status).toBe("done");
    expect(w.calls).toHaveLength(0);
    expect(deckOfBytes(t.saved[0]!.bytes).slides[1]!.env!.title).toBe(
      "Discounters sell at half the brand's price"
    );
    // Measured 28 Nov in the test run: about 30 ms, no model call. The bound leaves room for a slow CI runner;
    // a model call or a fixed wait in the path would blow it.
    console.info(`3.5.7 one-title change: ${Math.round(ms)} ms, ${w.calls.length} model calls`);
    expect(ms).toBeLessThan(2_000);
  }, 60_000);

  it("an exact title asked of the cover is the deck's new title, not a declined change", async () => {
    const start = await madeDeck();
    const w = writer();
    const t = changeServices(start, w.model);
    const done = await change(t, {
      changes: [
        { slide: 1, change: "change the title to 'Hold German entry until sales recover'" },
      ],
    });
    expect(done.status).toBe("done");
    expect(w.calls).toHaveLength(0);
    expect(deckOfBytes(t.saved[0]!.bytes).title).toBe("Hold German entry until sales recover");
    expect(done.edited?.line).toBe(
      "The title is now “Hold German entry until sales recover” on every slide."
    );
  }, 60_000);

  it("a slide the analyst changed by hand starts from their words, and the card says so", async () => {
    const start = await madeDeck();
    const deck = deckOfBytes(start.bytes);
    const kit = readKit(start.kit.bytes, start.kit.sha)!;
    const typed = structuredClone(deck);
    typed.slides[2] = {
      ...typed.slides[2]!,
      env: {
        ...typed.slides[2]!.env!,
        html: `<p>My own sentence about pods.</p>${typed.slides[2]!.env!.html}`,
      },
      by: "hand",
    };
    const handBytes = Buffer.from(JSON.stringify(rebuildDeck(typed, kit).deck));
    const w = writer();
    const t = changeServices({ bytes: handBytes, kit: start.kit }, w.model);
    const done = await change(t, { changes: [{ slide: 3, change: "Plainer" }] });
    expect(done.status).toBe("done");
    expect(done.edited?.line).toContain("Slide 3 changed, starting from your edits.");
    const asked = pageCalls(w)[0]!;
    expect(String(asked.messages.at(-2)!.content)).toContain("My own sentence about pods.");
    const after = deckOfBytes(t.saved[0]!.bytes);
    // Moe's slide again.
    expect(after.slides[2]!.by).toBeUndefined();
  }, 60_000);

  it("a deck that can't be changed (its kit is missing): the job fails in plain words, nothing is saved, the check-out goes back", async () => {
    const start = await madeDeck();
    const t = changeServices(start, writer().model, { readKit: async () => null });
    const done = await change(t, { changes: [{ slide: 2, change: "Shorter" }] });
    expect(done.status).toBe("failed");
    expect(t.saved).toHaveLength(0);
    expect(t.now()).toBe(start.bytes);
    expect(t.events).toEqual(["checked out", "given back"]);
  }, 60_000);

  it("the writer fails on every change: the deck is left as it was, and the card says why", async () => {
    const start = await madeDeck();
    const t = changeServices(start, writer({ fail: true }).model);
    const done = await change(t, { changes: [{ slide: 2, change: "Shorter" }] });
    expect(done.status).toBe("done");
    expect(done.edited).toMatchObject({ unchanged: true });
    expect(done.edited?.line).toBe("Slide 2 wasn't changed: the call failed, so it is as it was.");
    expect(t.saved).toHaveLength(0);
    expect(t.now()).toBe(start.bytes);
    expect(t.events).toEqual(["checked out", "given back"]);
  }, 60_000);

  it("the cover and the Sources slide are code's: a change to either is declined, the rest go ahead", async () => {
    const start = await madeDeck();
    const w = writer();
    const t = changeServices(start, w.model);
    const done = await change(t, {
      changes: [
        { slide: 1, change: "Bigger" },
        { slide: 5, change: "Fewer" },
        { slide: 2, change: "Shorter" },
      ],
    });
    expect(done.status).toBe("done");
    expect(pageCalls(w)).toHaveLength(1);
    expect(done.edited?.line).toContain("Slide 2 changed");
    expect(done.edited?.line).toContain("Slide 5 is the Sources slide");
  }, 60_000);
});

describe("a simpleslides deck changed by asking: the review's cases", () => {
  /** The deck as stored, changed by `fn` and drawn again from its kit (as a hand change saves it). */
  async function deckWith(fn: (deck: SimpleDeck) => SimpleDeck) {
    const start = await madeDeck();
    const kit = readKit(start.kit.bytes, start.kit.sha)!;
    const deck = rebuildDeck(fn(structuredClone(deckOfBytes(start.bytes))), kit).deck;
    return { start: { bytes: Buffer.from(JSON.stringify(deck)), kit: start.kit }, deck };
  }

  it("a figure the analyst typed on the slide asked about stays, and stays theirs", async () => {
    const { start } = await deckWith((d) => {
      const s = d.slides[2]!;
      d.slides[2] = {
        ...s,
        env: { ...s.env!, html: `<p>Pods grew 40% last year.</p>${s.env!.html}` },
        by: "hand",
        typed: ["40%"],
      };
      return d;
    });
    expect(deckOfBytes(start.bytes).slides[2]!.html).toContain("Pods grew 40% last year.");
    const w = writer({ keep: true });
    const t = changeServices(start, w.model);
    const done = await change(t, { changes: [{ slide: 3, change: "Plainer" }] });
    expect(done.status).toBe("done");
    // No fix round: the typed figure is no stray on its own slide.
    expect(pageCalls(w)).toHaveLength(1);
    const after = deckOfBytes(t.saved[0]!.bytes).slides[2]!;
    expect(after.env!.title).toBe("Changed: Plainer");
    expect(after.html).toContain("Pods grew 40% last year.");
    expect(after.typed).toEqual(["40%"]);
    expect(after.by).toBeUndefined();
  }, 60_000);

  it("an add past setting:slides.max_slides is declined with its reason; the rest goes ahead", async () => {
    const start = await madeDeck();
    // The cover and three pages: six more slides fit the smallest ceiling (10), the seventh does not.
    switchOn([["setting:slides.max_slides", 10]]);
    const w = writer();
    const t = changeServices(start, w.model);
    const done = await change(t, {
      changes: Array.from({ length: 7 }, (_, k) => ({
        kind: "add",
        slide: 4,
        change: `Add ${k + 1}`,
        headline: `Add ${k + 1}`,
        from: { answers: [1] },
      })),
    });
    expect(done.status).toBe("done");
    expect(done.edited?.line).toContain(
      "A deck holds 10 slides at most, so the slide after 4 wasn't added."
    );
    // The cover, three pages, six new ones and the Sources slide.
    expect(deckOfBytes(t.saved[0]!.bytes).slides).toHaveLength(11);
  }, 60_000);

  it("a deck with two Sources pages: a change to the second is declined, an add after it lands after the last page", async () => {
    const start = await madeDeck();
    const deck = deckOfBytes(start.bytes);
    const end = deck.slides.at(-1)!;
    // A Sources list too long for one page goes on over a second (deck.ts moreSourcesId).
    const two: SimpleDeck = { ...deck, slides: [...deck.slides, { ...end, id: `${end.id}_2` }] };
    const w = writer();
    const t = changeServices({ bytes: Buffer.from(JSON.stringify(two)), kit: start.kit }, w.model);
    const done = await change(t, {
      changes: [
        { slide: 6, change: "Fewer" },
        { kind: "add", slide: 6, change: "Close", headline: "Close", from: { answers: [1] } },
      ],
    });
    expect(done.status).toBe("done");
    expect(done.edited?.line).toContain("Slide 6 is the Sources slide");
    // The count is the cover and its 3 pages, the Sources pages apart.
    expect(done.edited?.line).toContain("A new slide added after 4; the other 4 are as they were.");
    expect(t.saved[0]!.units).toBe(fill(buildLines().units, { n: "5" }));
    const after = deckOfBytes(t.saved[0]!.bytes);
    // The cover, the three pages, the new one, then the Sources page(s).
    expect(after.slides.slice(0, 4).map((s) => s.id)).toEqual(
      deck.slides.slice(0, 4).map((s) => s.id)
    );
    expect(after.slides[4]!.row!.title).toBe("Close");
    expect(after.slides.slice(5).every((s) => s.end === "sources")).toBe(true);
  }, 60_000);

  it("a deck reordered by hand: the slide asked about is the one the analyst sees there, with its own plan row", async () => {
    let moved = "";
    const { start, deck } = await deckWith((d) => {
      moved = d.slides[3]!.id;
      const r = applySlideOp(d, { op: "move", slide: moved, to: 2 });
      if ("refused" in r) throw new Error(r.refused);
      return r.deck;
    });
    expect(deck.slides[1]!.id).toBe(moved);
    const w = writer();
    const t = changeServices(start, w.model);
    const done = await change(t, { changes: [{ slide: 2, change: "Shorter" }] });
    expect(done.status).toBe("done");
    // Its plan row, kept by its id: the third row ("Job 3"), read as the plan before the change (fix-walk-1207 F).
    expect(String(pageCalls(w)[0]!.messages[1]!.content)).toMatch(
      /Its plan before this change \([^)]*\): job: Job 3/
    );
    const after = deckOfBytes(t.saved[0]!.bytes);
    expect(after.slides[1]!.id).toBe(moved);
    expect(after.slides[1]!.env!.title).toBe("Changed: Shorter");
    expect(JSON.stringify(after.slides[2])).toBe(JSON.stringify(deck.slides[2]));
  }, 60_000);

  it("a slide added by hand (no sources, no plan row): the writer reads the deck's material and the slide's title", async () => {
    const { start } = await deckWith((d) => {
      const blank = {
        id: "s_handadd",
        html: "",
        refs: [],
        charts: [],
        env: { title: "Market sizes by country", label: "", html: "<p>To come.</p>" },
        row: { title: "New slide", settled: "New slide", sources: [] },
        by: "hand" as const,
      };
      d.slides.splice(4, 0, blank);
      return d;
    });
    const w = writer();
    const t = changeServices(start, w.model);
    const done = await change(t, {
      changes: [{ slide: 5, change: "Fill it with the market sizes" }],
    });
    expect(done.status).toBe("done");
    const asked = String(pageCalls(w)[0]!.messages[1]!.content);
    expect(asked).toMatch(/\[[A-Za-z]\d+:n\d+\]/);
    expect(asked).toContain("claim: Market sizes by country");
    const after = deckOfBytes(t.saved[0]!.bytes).slides[4]!;
    expect(after.id).toBe("s_handadd");
    // A figure from the deck's facts, drawn by code from its ref.
    expect(after.html).toMatch(/<span class="fig" data-fig="[A-Za-z]\d+:n\d+"/);
    expect(after.row!.sources.length).toBeGreaterThan(0);
  }, 60_000);

  it("a change both changed and removed: the slide comes out and the card says its change wasn't made", async () => {
    const start = await madeDeck();
    const t = changeServices(start, writer().model);
    const done = await change(t, {
      changes: [
        { slide: 3, change: "Shorter" },
        { kind: "remove", slide: 3 },
      ],
    });
    expect(done.edited?.line).toMatch(/^Slide 3 removed;/);
    expect(done.edited?.line).toContain("Slide 3 is removed, so its change wasn't made.");
  }, 60_000);

  it("stopped in the middle: the check-out is given back, what was spent is charged, and the deck is untouched", async () => {
    const start = await madeDeck();
    const w = writer({ hold: true });
    const t = changeServices(start, w.model);
    const offer = fileOfferSchema.parse(
      await createOffer(t.svc, {
        threadId: THREAD,
        workspaceId: WS,
        userId: USER,
        documentId: null,
        format: "pptx",
        request: { what: "change the deck" },
        hints: {
          edit: {
            fileId: DECK,
            changes: [
              { slide: 2, change: "Shorter" },
              { slide: 3, change: "Plainer" },
            ],
          },
        },
      })
    );
    const job = fileJobSchema.parse(
      await startJob(t.svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: false,
      })
    );
    await vi.waitFor(() => expect(pageCalls(w)).toHaveLength(2));
    await stopJob(t.svc, job.id);
    w.release();
    await settled(t.svc, job.id);
    await vi.waitFor(() => expect(t.events.at(-1)).toBe("given back"));
    expect((await t.svc.store.getJob(job.id))!.status).toBe("stopped");
    expect(t.events).toEqual(["checked out", "given back"]);
    expect(t.saved).toHaveLength(0);
    expect(t.now()).toBe(start.bytes);
    // The first page's call was spent: it is charged.
    await vi.waitFor(() => expect(t.calls.settle).toHaveLength(1));
    expect(t.calls.settle[0]!.spentUsd).toBeGreaterThan(0);
  }, 60_000);
});

describe("a simpleslides deck changed by asking: what its writer says it could not do", () => {
  const outcomeOf = (t: ReturnType<typeof changeServices>, id: string) =>
    t.mem.jobs.get(id)!.detail.outcome as Record<string, unknown>;

  it("new words and a not_done: the card says the slide changed, but not all of it, and why", async () => {
    const start = await madeDeck();
    const w = writer({ notDone: "The material has no 2026 figure for private label." });
    const t = changeServices(start, w.model);
    const done = await change(t, {
      changes: [{ slide: 2, change: "Shorter, with the 2026 figure" }],
    });
    expect(done.status).toBe("done");
    expect(done.edited?.line).toBe(
      "Slide 2 changed; the other 3 are as they were. On slide 2, part of the change wasn't made: The material has no 2026 figure for private label."
    );
    expect(done.edited).not.toHaveProperty("unchanged");
    expect(t.saved).toHaveLength(1);
    // The writer was asked for it: the change's turn says when to add not_done.
    expect(String(pageCalls(w)[0]!.messages.at(-1)!.content)).toContain('"not_done"');
    const outcome = outcomeOf(t, done.id);
    expect(outcome.notDone).toEqual([
      { page: 2, why: "The material has no 2026 figure for private label" },
    ]);
    expect((outcome.pages as { notDone?: string }[])[0]!.notDone).toBe(
      "The material has no 2026 figure for private label"
    );
  }, 60_000);

  it("the same words and a not_done: the slide wasn't changed, with that reason, and the deck is unchanged", async () => {
    const start = await madeDeck();
    const t = changeServices(
      start,
      writer({ same: true, notDone: "code draws the footer from the sources the slide cites" })
        .model
    );
    const done = await change(t, { changes: [{ slide: 2, change: "Add the date to the footer" }] });
    expect(done.status).toBe("done");
    expect(done.edited).toMatchObject({ unchanged: true });
    expect(done.edited?.line).toBe(
      "Slide 2 wasn't changed: code draws the footer from the sources the slide cites, so it is as it was."
    );
    expect(t.saved).toHaveLength(0);
    expect(t.now()).toBe(start.bytes);
    expect(outcomeOf(t, done.id).notDone).toEqual([
      { page: 2, why: "code draws the footer from the sources the slide cites" },
    ]);
  }, 60_000);

  it("a long not_done on a slide left as it was is cut at a word, never only counted", async () => {
    const start = await madeDeck();
    const long = `code draws the footer ${"from the sources the slides cite and ".repeat(8)}nothing else`;
    const t = changeServices(start, writer({ same: true, notDone: long }).model);
    const done = await change(t, { changes: [{ slide: 2, change: "Add the date to the footer" }] });
    const line = done.edited!.line;
    expect(line).toMatch(
      /^Slide 2 wasn't changed: code draws the footer from the sources .*…, so it is as it was\.$/
    );
    expect(line.length).toBeLessThanOrEqual(200);
    expect(line).not.toContain("Moe has the reason");
    expect(line).not.toContain("….");
  }, 60_000);

  it("a long not_done on a changed slide is cut at a word, with one full stop", async () => {
    const start = await madeDeck();
    const long = `the material has no figure ${"for the years and the markets asked about ".repeat(8)}at all`;
    const t = changeServices(start, writer({ notDone: long }).model);
    const done = await change(t, { changes: [{ slide: 2, change: "Shorter" }] });
    const line = done.edited!.line;
    expect(line).toMatch(
      /On slide 2, part of the change wasn't made: the material has no figure .*…$/
    );
    expect(line).not.toContain("….");
  }, 60_000);

  it.each([
    ["a number", 42],
    ["an empty string", ""],
    ["blank space", "   "],
    ["null", null],
    ["missing", undefined],
  ])(
    "a not_done that is %s gives no notDone: the page goes on as today",
    async (_what, value) => {
      const start = await madeDeck();
      const t = changeServices(start, writer({ notDone: value }).model);
      const done = await change(t, { changes: [{ slide: 2, change: "Shorter" }] });
      expect(done.edited?.line).toBe("Slide 2 changed; the other 3 are as they were.");
      expect(t.saved).toHaveLength(1);
      const outcome = outcomeOf(t, done.id);
      expect(outcome).not.toHaveProperty("notDone");
      expect((outcome.pages as Record<string, unknown>[])[0]).not.toHaveProperty("notDone");
    },
    60_000
  );

  it("the fix round's own not_done is the one shown", async () => {
    const start = await madeDeck();
    const w = writer({ fixNotDone: "the sources give no 2026 figure" });
    const t = changeServices(start, w.model);
    const done = await change(t, { changes: [{ slide: 2, change: "Shorter, with 2026" }] });
    // Two page calls: the change, then its fix round.
    expect(pageCalls(w)).toHaveLength(2);
    expect(String(pageCalls(w)[1]!.messages.at(-1)!.content)).toMatch(/^Code checked the slide/);
    expect(done.edited?.line).toBe(
      "Slide 2 changed; the other 3 are as they were. On slide 2, part of the change wasn't made: the sources give no 2026 figure."
    );
    expect(outcomeOf(t, done.id).notDone).toEqual([
      { page: 2, why: "the sources give no 2026 figure" },
    ]);
  }, 60_000);

  // chat-copy-1 (walk 8 Dec, NUH slide 6): the writer's reason, word for word, as the card showed it.
  const WALK =
    "The muted deep burgundy background for this slide must be set in the renderer, because the house kit exposes only a dark-ground class";

  it("chat-copy-1: a reason in our words never reaches the card; the card says it plainly; the record keeps it", async () => {
    const start = await madeDeck();
    const t = changeServices(start, writer({ same: true, notDone: WALK }).model);
    const done = await change(t, {
      changes: [{ slide: 2, change: "Make the background a darker, less vibrant red" }],
    });
    expect(done.edited).toMatchObject({ unchanged: true });
    expect(done.edited?.line).toBe(
      "Slide 2 wasn't changed: that change can't be made on this slide, so it is as it was."
    );
    expect(done.edited?.line).not.toMatch(/renderer|kit|ground/);
    expect(outcomeOf(t, done.id).notDone).toEqual([{ page: 2, why: WALK }]);
  }, 60_000);

  it("chat-copy-1: a reason in the analyst's words reaches the card as written", async () => {
    const start = await madeDeck();
    const why =
      "one slide can't have its own background colour, as colours come from the deck's Style: pick another Style from Style in the deck's header";
    const t = changeServices(start, writer({ same: true, notDone: why }).model);
    const done = await change(t, {
      changes: [{ slide: 2, change: "Make the background a darker, less vibrant red" }],
    });
    expect(done.edited?.line).toBe(`Slide 2 wasn't changed: ${why}, so it is as it was.`);
  }, 60_000);

  it("chat-copy-1: on a slide that changed, a reason in our words is said without it", async () => {
    const start = await madeDeck();
    const t = changeServices(
      start,
      writer({ notDone: "the ss-hero class has no red variant" }).model
    );
    const done = await change(t, { changes: [{ slide: 2, change: "Shorter, and red" }] });
    expect(done.edited?.line).toBe(
      "Slide 2 changed; the other 3 are as they were. On slide 2, part of the change wasn't made."
    );
  }, 60_000);

  it("chat-copy-1: the writer's change turn says what a slide change can do, and that the analyst reads not_done", async () => {
    const start = await madeDeck();
    const w = writer({});
    const t = changeServices(start, w.model);
    await change(t, { changes: [{ slide: 2, change: "Shorter" }] });
    const turn = String(pageCalls(w)[0]!.messages.at(-1)!.content);
    expect(turn).toContain(CHANGE_REACH.reach);
    expect(turn).toContain(CHANGE_REACH.writer);
    // After the change turn as the Bench words it, so a stored CHANGE text never drops it.
    expect(turn.indexOf(CHANGE_ASK)).toBeLessThan(turn.indexOf(CHANGE_REACH.reach));
  }, 60_000);

  it("no not_done: the same words read as they always have", async () => {
    const start = await madeDeck();
    const t = changeServices(start, writer({ same: true }).model);
    const done = await change(t, { changes: [{ slide: 2, change: "Shorter" }] });
    expect(done.edited?.line).toBe("Slide 2 came out with the same words, so it is as it was.");
    expect(outcomeOf(t, done.id)).not.toHaveProperty("notDone");
  }, 60_000);

  it("a new deck: a reply carrying not_done gives no notDone, and its prompts never ask for one", async () => {
    const w = writer({ notDone: "Something could not be done" });
    const made: AgentResult[] = [];
    await madeDeck(w, made);
    const pages = (made[0]!.outcome as { pages: Record<string, unknown>[] }).pages;
    expect(pages.length).toBeGreaterThan(0);
    for (const p of pages) expect(p).not.toHaveProperty("notDone");
    for (const c of w.calls) expect(JSON.stringify(c.messages)).not.toContain("not_done");
  }, 60_000);

  it("Moe's edit words say what code draws, and that a change can't alter it", () => {
    const props = (
      makeFileSpec(["pptx"]).function.parameters as {
        properties: Record<string, { description?: string }>;
      }
    ).properties;
    expect(props.edit?.description).toContain(
      "A slide's source line, the cover's counts and the Sources slide are drawn by code from the sources the slides cite; a change can't alter them."
    );
  });

  it("chat-copy-1: Moe's edit words carry the same statement of what a slide change can do as the writer's, and Moe's line on it", () => {
    switchOn();
    const edit = (
      makeFileSpec(["pptx"]).function.parameters as {
        properties: Record<string, { description?: string }>;
      }
    ).properties.edit!.description!;
    expect(edit).toContain(CHANGE_REACH.reach);
    expect(edit).toContain(CHANGE_REACH.moe);
    // A change the analyst already agreed is never asked again.
    expect(edit).toContain("never ask them to confirm it or its scope again");
    // A Bench text for the statement reaches both readers.
    const said = "A change reaches words only.";
    switchOn([["prompt:slides.CHANGE_REACH", { reach: said }]]);
    const again = (
      makeFileSpec(["pptx"]).function.parameters as {
        properties: Record<string, { description?: string }>;
      }
    ).properties.edit!.description!;
    expect(again).toContain(said);
    expect(again).not.toContain(CHANGE_REACH.reach);
  });

  it("chat-copy-1: with the HTML deck path off, the edit words name no Style", () => {
    const edit = (
      makeFileSpec(["pptx"]).function.parameters as {
        properties: Record<string, { description?: string }>;
      }
    ).properties.edit!.description!;
    expect(edit).not.toContain(CHANGE_REACH.reach);
  });
});

describe("a simpleslides deck renamed by hand", () => {
  it("the cover and every page's marker take the new title; each page's written form is as it was; the kit carries it", async () => {
    const start = await madeDeck();
    const deck = deckOfBytes(start.bytes);
    const kit: SlideKit = readKit(start.kit.bytes, start.kit.sha)!;
    const next = retitledDeck(deck, kit, "Pods in Germany")!;
    expect(next.deck.title).toBe("Pods in Germany");
    expect(next.deck.slides[0]!.html).toContain("Pods in Germany");
    expect(next.deck.kit!.sha).toBe(next.kit.sha);
    expect(readKit(next.kit.bytes, next.kit.sha)!.input.title).toBe("Pods in Germany");
    expect(next.kit.sha).toBe(
      kitBytes({ ...kit, input: { ...kit.input, title: "Pods in Germany" } }).sha
    );
    for (const k of [1, 2, 3])
      expect(JSON.stringify(next.deck.slides[k]!.env)).toBe(JSON.stringify(deck.slides[k]!.env));
    // The same name again is no change.
    expect(retitledDeck(next.deck, kit, "Pods in Germany")).toBeNull();
  }, 60_000);
});

describe("a simpleslides deck reordered by asking (3.5.12)", () => {
  it("'move slide 4 to 2': code only, no model call; every page keeps its words; the card reads the move back", async () => {
    const start = await madeDeck();
    const before = deckOfBytes(start.bytes);
    const w = writer();
    const t = changeServices(start, w.model);
    const done = await change(t, { changes: [{ kind: "move", slide: 4, to: 2, change: "" }] });
    expect(done.status).toBe("done");
    expect(w.calls).toHaveLength(0);
    expect(done.edited?.line).toBe("Slide 4 moved to 2.");
    const after = deckOfBytes(t.saved[0]!.bytes);
    const ids = before.slides.map((s) => s.id);
    expect(after.slides.map((s) => s.id)).toEqual([ids[0], ids[3], ids[1], ids[2], ids[4]]);
    // Slides not named keep their written form; the moved one keeps its own too.
    for (const s of after.slides.slice(1, 4))
      expect(s.env).toEqual(before.slides.find((b) => b.id === s.id)!.env);
  }, 60_000);

  it("a move with a change and a removal: the move lands in the deck as it will be, the others as asked", async () => {
    const start = await madeDeck();
    const before = deckOfBytes(start.bytes);
    const t = changeServices(start, writer().model);
    const done = await change(t, {
      changes: [
        { kind: "remove", slide: 2 },
        { kind: "move", slide: 4, to: 2, change: "" },
      ],
    });
    expect(done.status).toBe("done");
    const after = deckOfBytes(t.saved[0]!.bytes);
    const ids = before.slides.map((s) => s.id);
    expect(after.slides.map((s) => s.id)).toEqual([ids[0], ids[3], ids[2], ids[4]]);
    expect(done.edited?.line).toBe(
      "Slide 2 removed; the other 3 are as they were. Slide 4 moved to 2."
    );
  }, 60_000);

  it("the cover stays first: a move to 1, or of the cover, is declined with a reason that names it; nothing changes", async () => {
    const start = await madeDeck();
    const t = changeServices(start, writer().model);
    const done = await change(t, {
      changes: [
        { kind: "move", slide: 3, to: 1, change: "" },
        { kind: "move", slide: 1, to: 3, change: "" },
      ],
    });
    expect(done.edited?.unchanged).toBe(true);
    expect(done.edited?.line).toContain("Slide 3 wasn't moved to 1: the cover stays first.");
    expect(done.edited?.line).toContain("Slide 1 is the cover");
    expect(t.saved).toHaveLength(0);
  }, 60_000);
});

describe("Wave 1 (review of #1381): a page changed by asking follows the ask, not its planned chart kind", () => {
  it("a page changed by asking is not told its row's kind and logs no kind miss; a slide added is told it, and a miss is logged", async () => {
    const made = writer({ chart: "column" });
    const start = await madeDeck(made);
    const said = (c: Opts) => c.messages.map((m) => String(m.content)).join("\n");
    expect(pageCalls(made).every((c) => said(c).includes("ITS CHART:"))).toBe(true);
    // The stored rows keep the kind, so a change reads it from its row (planFor).
    const stored = Object.values(deckOfBytes(start.bytes).plan?.rows ?? {});
    expect(stored.length).toBeGreaterThan(0);
    expect(stored.every((r) => r.chart === "column")).toBe(true);
    const w = writer({ chart: "column" });
    const warned: { o: object; m: string }[] = [];
    const t = changeServices(start, w.model, {
      log: {
        info: () => {},
        warn: (o: object, m: string) => warned.push({ o, m }),
        error: () => {},
      },
    });
    const done = await change(t, {
      changes: [
        { slide: 2, change: "Show it as a line chart" },
        {
          kind: "add",
          slide: 3,
          change: "The top players and their shares",
          headline: "Three brands sell most pods",
          from: { answers: [1] },
        },
      ],
    });
    expect(done.status).toBe("done");
    const isChange = (c: Opts) => String(c.messages.at(-1)?.content ?? "").startsWith(CHANGE_ASK);
    const changed = pageCalls(w).filter(isChange);
    expect(changed.length).toBeGreaterThan(0);
    for (const c of changed) expect(said(c)).not.toContain("ITS CHART:");
    // The new slide is written fresh from its new row: told the kind; it draws none, so its miss is logged, naming the
    // page it follows as the card does, and its page in the deck as it now stands.
    const added = pageCalls(w).filter((c) => !isChange(c));
    expect(added.length).toBeGreaterThan(0);
    for (const c of added) expect(said(c)).toContain("ITS CHART:");
    const misses = warned.filter((x) => x.m === "simpleslides.page.chart_kind_mismatch");
    expect(misses.map((x) => x.o)).toEqual([
      expect.objectContaining({ page: 4, after: 3, planned: "column", drawn: [] }),
    ]);
  });
});

describe("W3-B (review of #1395, S1): a change by asking in Charter saves true Figure and Table numbers", () => {
  it("a chart taken out of one page renumbers the pages after it in the saved deck; the page before keeps its bytes", async () => {
    switchOn();
    const kit: SlideKit = { ...KIT, look: "charter" };
    const stored = kitBytes(kit);
    const deck = { ...rebuildDeck(batteryWritten(), kit).deck, kit: { sha: stored.sha } };
    const linesOf = (d: SimpleDeck) => d.slides.map((s) => figureLinesOf(s.html)).filter(Boolean);
    expect(linesOf(deck)).toEqual(["Table 1", "Figure 1", "Figure 2", "Figure 3"]);
    // The writer gives page 3 back with its chart (Figure 1) taken out and its title reworded, as a real rewrite would
    // (a chart taken out with every word kept is a change too: "a change that only touches a page's charts" below).
    const calls: Opts[] = [];
    const chatJSON = async (opts: Opts) => {
      calls.push(opts);
      const was = JSON.parse(String(opts.messages.at(-2)!.content)) as { html: string };
      const html = was.html.replace(/<div data-chart="c1"[^>]*><\/div>/, "");
      if (html === was.html) throw new Error("no chart c1 on the page asked about");
      const data = {
        ...was,
        title: "Three regions hold most grid-scale storage",
        html,
        charts: [],
      };
      return { data, calls: [callOf(data)] };
    };
    const t = changeServices(
      { bytes: Buffer.from(JSON.stringify(deck)), kit: stored },
      { chatJSON: chatJSON as never }
    );
    const done = await change(t, { changes: [{ slide: 3, change: "Take the chart out" }] });
    expect(done.status).toBe("done");
    expect(calls.length).toBeGreaterThan(0);
    expect(done.edited?.unchanged).toBeUndefined();
    // Saved through changeAs (keptWhole): the pages after the changed one are drawn again, numbered on, none stale.
    const after = deckOfBytes(t.saved[0]!.bytes);
    expect(after.slides[2]!.html).not.toContain('data-chart="c1"');
    expect(linesOf(after)).toEqual(["Table 1", "Figure 1", "Figure 2"]);
    // The page before it is as it was: its bytes kept.
    expect(JSON.stringify(after.slides[1])).toBe(JSON.stringify(deck.slides[1]));
  }, 60_000);
});

describe('A change by asking that only touches a page\'s charts is saved, not "the same words"', () => {
  const kit: SlideKit = { ...KIT, look: "charter" };
  const linesOf = (d: SimpleDeck) => d.slides.map((s) => figureLinesOf(s.html)).filter(Boolean);
  /** The battery deck in Charter, its page 3 (Figure 1) without its chart when `bare`, stored as a change reads it. */
  const charterDeck = (bare = false) => {
    const w = batteryWritten();
    const written = bare
      ? {
          ...w,
          slides: w.slides.map((s, k) =>
            k === 2 && s.env
              ? {
                  ...s,
                  env: {
                    ...s.env,
                    html: s.env.html.replace(/<div data-chart="c1"[^>]*><\/div>/, ""),
                    charts: [],
                  },
                }
              : s
          ),
        }
      : w;
    const stored = kitBytes(kit);
    return {
      stored,
      deck: { ...rebuildDeck(written as SimpleDeck, kit).deck, kit: { sha: stored.sha } },
    };
  };
  /** A writer that gives every page back as `reply` makes it from the page it was given (its words all kept). */
  const run = async (
    start: ReturnType<typeof charterDeck>,
    reply: (was: Record<string, unknown> & { html: string }) => object,
    ask: string
  ) => {
    const calls: Opts[] = [];
    const chatJSON = async (opts: Opts) => {
      calls.push(opts);
      const was = JSON.parse(String(opts.messages.at(-2)!.content)) as { html: string };
      const data = reply(was);
      return { data, calls: [callOf(data)] };
    };
    const warned: { o: Record<string, unknown>; m: string }[] = [];
    const t = changeServices(
      { bytes: Buffer.from(JSON.stringify(start.deck)), kit: start.stored },
      { chatJSON: chatJSON as never },
      {
        log: {
          info: () => {},
          warn: (o: Record<string, unknown>, m: string) => warned.push({ o, m }),
          error: () => {},
        } as never,
      }
    );
    const done = await change(t, { changes: [{ slide: 3, change: ask }] });
    expect(done.status).toBe("done");
    expect(calls.length).toBeGreaterThan(0);
    /** The chart_taken_out log lines (fix-1408-followup, fix-1411). */
    const takenOut = warned
      .filter((x) => x.m === "simpleslides.page.chart_taken_out")
      .map((x) => x.o);
    return { t, done, calls, takenOut };
  };
  /** The writer's turns that carry the chart-out line: a chart was taken out of the page (fix-charter-r5, fix-1411). */
  const relays = (calls: Opts[]) =>
    calls.filter((c) => /took 1 of the page's charts out/.test(String(c.messages.at(-1)!.content)));

  it("a chart taken out, every word kept: saved, and the pages after it renumber", async () => {
    switchOn();
    const start = charterDeck();
    expect(linesOf(start.deck)).toEqual(["Table 1", "Figure 1", "Figure 2", "Figure 3"]);
    const { t, done } = await run(
      start,
      (was) => {
        const html = was.html.replace(/<div data-chart="c1"[^>]*><\/div>/, "");
        if (html === was.html) throw new Error("no chart c1 on the page asked about");
        return { ...was, html, charts: [] };
      },
      "Take the chart out"
    );
    expect(done.edited?.unchanged).toBeUndefined();
    expect(done.edited?.line).not.toMatch(/same words/);
    expect(t.saved).toHaveLength(1);
    const after = deckOfBytes(t.saved[0]!.bytes);
    expect(after.slides[2]!.html).not.toContain('data-chart="c1"');
    expect(linesOf(after)).toEqual(["Table 1", "Figure 1", "Figure 2"]);
  }, 60_000);

  it("a chart taken out: the writer is asked once to re-lay the page, and its re-laid page is the one saved (fix-charter-r5)", async () => {
    switchOn();
    const start = charterDeck();
    const relaid = '<div class="ss-col"><p class="ss-lede">Re-laid across the column.</p></div>';
    const { t, calls } = await run(
      start,
      (was) => {
        // The first turn takes the chart out and keeps the layout; the fix round's re-lays the page.
        if (!was.html.includes("data-chart")) return { ...was, html: relaid, charts: [] };
        return {
          ...was,
          html: was.html.replace(/<div data-chart="c1"[^>]*><\/div>/, ""),
          charts: [],
        };
      },
      "Take the chart out"
    );
    const asked = relays(calls);
    expect(asked).toHaveLength(1);
    expect(String(asked[0]!.messages.at(-1)!.content)).toContain(
      "If the change asked for that, re-lay the page so the parts that stay fill its box"
    );
    const after = deckOfBytes(t.saved[0]!.bytes);
    expect(after.slides[2]!.html).toContain("Re-laid across the column.");
    expect(after.slides[2]!.html).not.toContain("ss-chart");
  }, 60_000);

  it("an unasked drop ('Shorten the words') gets the one line: the reply that puts the chart back stands, and the log tags it asked: false, kept (fix-1411)", async () => {
    switchOn();
    let turn = 0;
    const full = batteryWritten().slides[2]!.env!;
    const { t, calls, takenOut } = await run(
      charterDeck(),
      (was) => {
        turn += 1;
        return turn === 1
          ? {
              ...was,
              html: was.html.replace(/<div data-chart="c1"[^>]*><\/div>/, ""),
              charts: [],
            }
          : { ...was, html: full.html, charts: full.charts };
      },
      "Shorten the words"
    );
    const asked = relays(calls);
    expect(asked).toHaveLength(1);
    const line = String(asked[0]!.messages.at(-1)!.content);
    expect(line).toContain("If the change did not ask for that, put each chart back as it was");
    // The page given back is the page as it was, chart and all: the same words, so nothing is saved and no chart is
    // lost.
    expect(t.saved).toHaveLength(0);
    expect(takenOut).toEqual([
      expect.objectContaining({ was: 3, n: 1, asked: false, round: "kept" }),
    ]);
  }, 60_000);

  it("the log names an asked chart taken out and the re-lay that followed (fix-1411)", async () => {
    switchOn();
    const relaid = '<div class="ss-col"><p class="ss-lede">Re-laid across the column.</p></div>';
    const { takenOut } = await run(
      charterDeck(),
      (was) =>
        !was.html.includes("data-chart")
          ? { ...was, html: relaid, charts: [] }
          : {
              ...was,
              html: was.html.replace(/<div data-chart="c1"[^>]*><\/div>/, ""),
              charts: [],
            },
      "Take the chart out"
    );
    expect(takenOut).toEqual([
      expect.objectContaining({ was: 3, n: 1, asked: true, round: "relaid" }),
    ]);
  }, 60_000);

  it("an ask the matcher does not know ('Just the numbers'): the same line, the writer's re-lay is saved, the log tags it asked: false (fix-1411)", async () => {
    switchOn();
    const relaid = '<div class="ss-col"><p class="ss-lede">Re-laid across the column.</p></div>';
    const { t, calls, takenOut } = await run(
      charterDeck(),
      (was) =>
        !was.html.includes("data-chart")
          ? { ...was, html: relaid, charts: [] }
          : {
              ...was,
              html: was.html.replace(/<div data-chart="c1"[^>]*><\/div>/, ""),
              charts: [],
            },
      "Just the numbers"
    );
    expect(relays(calls)).toHaveLength(1);
    const after = deckOfBytes(t.saved[0]!.bytes);
    expect(after.slides[2]!.html).toContain("Re-laid across the column.");
    expect(after.slides[2]!.html).not.toContain("ss-chart");
    expect(takenOut).toEqual([
      expect.objectContaining({ was: 3, n: 1, asked: false, round: "relaid" }),
    ]);
  }, 60_000);

  it("a round that puts the chart back after an asked drop is the writer's call: it stands, and the log tags it asked: true, kept (fix-1411)", async () => {
    switchOn();
    let turn = 0;
    const { t, calls, takenOut } = await run(
      charterDeck(),
      (was) => {
        turn += 1;
        const full = batteryWritten().slides[2]!.env!;
        // The first turn takes the chart out; the fix round gives the page back with its chart.
        return turn === 1
          ? {
              ...was,
              html: was.html.replace(/<div data-chart="c1"[^>]*><\/div>/, ""),
              charts: [],
            }
          : { ...was, html: full.html, charts: full.charts };
      },
      "Take the chart out"
    );
    expect(relays(calls)).toHaveLength(1);
    // No code refusal any more: the page is as it was, so nothing is saved.
    expect(t.saved).toHaveLength(0);
    expect(takenOut).toEqual([
      expect.objectContaining({ was: 3, n: 1, asked: true, round: "kept" }),
    ]);
  }, 60_000);

  it("a chart turned into a table is no exhibit taken out: no re-lay", async () => {
    switchOn();
    const table =
      '<table class="ss-table"><tr><th>Region</th></tr><tr><td>China</td></tr><tr><td>US</td></tr></table>';
    const { calls } = await run(
      charterDeck(),
      (was) => ({
        ...was,
        html: was.html.replace(/<div data-chart="c1"[^>]*><\/div>/, table),
        charts: [],
      }),
      "Show the regions as a table"
    );
    expect(relays(calls)).toHaveLength(0);
  }, 60_000);

  it("a change that keeps or adds its charts is never asked to re-lay", async () => {
    switchOn();
    const full = batteryWritten().slides[2]!.env!;
    const added = await run(
      charterDeck(true),
      (was) => ({ ...was, html: full.html, charts: full.charts }),
      "Add a chart of the regions"
    );
    expect(relays(added.calls)).toHaveLength(0);
    const kept = await run(
      charterDeck(),
      (was) => ({ ...was, title: "China, the US and Europe hold most grid-scale storage" }),
      "Retitle it"
    );
    expect(relays(kept.calls)).toHaveLength(0);
  }, 60_000);

  it("a chart put in, every word kept: saved and drawn, and the pages after it renumber", async () => {
    switchOn();
    const start = charterDeck(true);
    expect(linesOf(start.deck)).toEqual(["Table 1", "Figure 1", "Figure 2"]);
    const full = batteryWritten().slides[2]!.env!;
    const { t, done } = await run(
      start,
      (was) => {
        // The page as it was given, with the slot and its spec the writer adds (the words all as they were).
        expect(was.html).not.toContain("data-chart");
        return { ...was, html: full.html, charts: full.charts };
      },
      "Add a chart of the regions"
    );
    expect(done.edited?.unchanged).toBeUndefined();
    expect(done.edited?.line).not.toMatch(/same words/);
    expect(t.saved).toHaveLength(1);
    const after = deckOfBytes(t.saved[0]!.bytes);
    expect(after.slides[2]!.html).toContain("ss-chart");
    expect(linesOf(after)).toEqual(["Table 1", "Figure 1", "Figure 2", "Figure 3"]);
  }, 60_000);

  it("a page given back as it was, chart and all, is still the same words: nothing saved", async () => {
    switchOn();
    const start = charterDeck();
    // Its chart specs given back with their keys in another order: the same chart, so the same page.
    const { t, done } = await run(
      start,
      (was) => {
        const charts = (was.charts as Record<string, unknown>[]) ?? [];
        expect(charts.length).toBeGreaterThan(0);
        return {
          ...was,
          charts: charts.map((c) => Object.fromEntries(Object.entries(c).reverse())),
        };
      },
      "Make it clearer"
    );
    expect(done.edited?.unchanged).toBe(true);
    expect(done.edited?.line).toBe("Slide 3 came out with the same words, so it is as it was.");
    expect(t.saved).toHaveLength(0);
  }, 60_000);
});
