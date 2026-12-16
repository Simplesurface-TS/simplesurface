/**
 * simpleslides through the job runner, with fake models and the chat's own answers as material: no database, no paid
 * call. The Bench switch off leaves today's .pptx path as it was; on, the same card's Make plans the deck (one call),
 * then writes HTML pages in order, a batch at a time, one call per slide, each published as it lands, and stores a
 * "simpleslides" document with its plan.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fileJobSchema,
  readSimpleDeck,
  simpleDeckEditable,
  SIMPLESLIDES_MIME,
  type FileJob,
  type SimpleDeckPlan,
} from "@simplesurface/shared";
import {
  createOffer,
  readJob,
  saveCard,
  signOffFor,
  startJob,
  type FileServices,
} from "../../lib/file-jobs.js";
import { PPTX_MIME } from "../../slide-maker/index.js";
import { EMPTY_SNAPSHOT, setSnapshot, type Snapshot } from "../../moe-content/store.js";
import { estimateSimpleSlidesUsd } from "../../simpleslides/switch.js";
import { planSystem } from "../../simpleslides/plan.js";
import { editPrompt } from "../../simpleslides/edit.js";
import { readKit, rebuildDeck } from "../../simpleslides/deck.js";
import { seenTitle } from "../../simpleslides/make.js";
import { TIERS } from "../../moe-next/models.js";
import { estimateSlidesUsd, SLIDE_STEPS } from "../pptx.js";
import { fakeModel } from "../../slide-maker/__tests__/fake-model.js";
import type { CallResult } from "../../moe-next/llm.js";
import type { OutlineIn } from "../deck-material.js";
import type { AgentResult } from "../types.js";
import { fakeServices, outlineOfRows, THREAD, USER, WS } from "./helpers.js";

const OUTLINE: OutlineIn[] = [
  { title: "The German pod market reached €1.9B in 2025", from: { answers: [1] } },
  { title: "Discounters sell far below the leading brand", from: { answers: [2] } },
];

/** The switch on; the editor (edit.ts) off unless asked, so these tests count the writer's calls alone. */
const switchOn = (editor = false) => {
  const on: [string, unknown][] = [
    ["setting:slides.simpleslides", 1],
    ["setting:slides.edit.casual", editor ? 1 : 0],
    ["setting:slides.edit.serious", editor ? 1 : 0],
  ];
  const snap: Snapshot = {
    version: 99,
    values: new Map<string, unknown>(on),
    hashes: new Map(on.map(([k, v]) => [k, String(v)])),
  };
  setSnapshot(snap);
};

afterEach(() => setSnapshot(EMPTY_SNAPSHOT));

type Opts = {
  model: string;
  effort?: string;
  maxTokens?: number;
  messages: { role: string; content: unknown }[];
};

/** A call's result as the host returns it, at `usd`. */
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

/** The planning call is the one whose system prompt is prompt:slides.PLAN. */
const isPlan = (o: Opts) => o.messages[0]?.content === planSystem();
/** The editor's call is the one whose system prompt starts with prompt:slides.EDIT. */
const isEdit = (o: Opts) => String(o.messages[0]?.content ?? "").startsWith(editPrompt());

/** A plan that passes: one row per outline row, alternating two body examples, no refs. */
function planOf(o: Opts) {
  const user = String(o.messages[1]?.content ?? "");
  const n = Number(/THE OUTLINE \((\d+) rows/.exec(user)?.[1] ?? 0);
  return {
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
}

/**
 * A writer that answers every page call with an envelope placing the first figure its facts show, as a token. `typed`:
 * every reply also types a figure (the fix round never mends it). The planning call gets a plan that passes. `opts`
 * records every call (plan and pages) in order: its model, effort and output allowance.
 */
function htmlModel(typed = false, body?: string, editTo?: (text: string) => string) {
  const asked: string[] = [];
  const opts: Opts[] = [];
  const edits: Opts[] = [];
  const chatJSON = async (o: Opts) => {
    // The editor: each page's words back, through `editTo` (as they were without it).
    if (isEdit(o)) {
      edits.push(o);
      const shown = (
        JSON.parse(String(o.messages[1]?.content ?? "{}")) as {
          slides: { n: number; texts: string[] }[];
        }
      ).slides;
      const data = {
        slides: shown.map((x) => ({ n: x.n, texts: x.texts.map(editTo ?? ((t) => t)) })),
      };
      return { data, calls: [callOf(data)] };
    }
    opts.push(o);
    if (isPlan(o)) {
      const plan = planOf(o);
      return { data: plan, calls: [callOf(plan)] };
    }
    const user = String(o.messages.find((m) => m.role === "user")?.content ?? "");
    asked.push(user);
    const ref = /\[([A-Za-z]\d+:n\d+)\]/.exec(user)?.[1];
    // A page that fills its box (the spacer stands for an exhibit): one that fills too little goes to the fix round.
    const fills = '<div style="height:340px"></div>';
    const data = {
      label: "Market",
      title: "The market is growing",
      html: body
        ? body.replace(/\{REF\}/g, ref ? `{${ref}}` : "")
        : ref
          ? `<div class="ss-grid-2"><div class="ss-tile ss-accent"><div class="ss-tile-value">{${ref}}</div><div class="ss-tile-label">In 2025</div></div><p>Private label leads the growth.</p>${typed ? "<p>Pods sold 42% more.</p>" : ""}</div>${fills}`
          : `<p>Private label leads the growth.</p>${fills}`,
      charts: [],
      facts: [],
    };
    return { data, calls: [callOf(data)] };
  };
  return { model: { chatJSON: chatJSON as never }, asked, opts, edits };
}

function services(model: FileServices["model"]) {
  const stored = new Map<string, Buffer>();
  const made: AgentResult[] = [];
  const s = fakeServices({
    model,
    putFile: async (path, bytes) => {
      stored.set(path, bytes);
    },
    addDocument: async (_job, m) => {
      made.push(m);
      return "00000000-0000-4000-8000-0000000000e1";
    },
  });
  return { ...s, stored, made };
}

async function settled(svc: FileServices, jobId: string): Promise<FileJob> {
  await vi.waitFor(
    async () => expect((await svc.store.getJob(jobId))!.status).not.toBe("running"),
    { timeout: 30_000, interval: 10 }
  );
  return fileJobSchema.parse(await readJob(svc, jobId));
}

async function makeDeck(svc: FileServices, outline: OutlineIn[] = OUTLINE) {
  const offer = await createOffer(svc, {
    threadId: THREAD,
    workspaceId: WS,
    userId: USER,
    documentId: null,
    format: "pptx",
    request: { what: "slides of the market answers" },
    hints: { outline },
  });
  const offerId = (offer as { offerId: string }).offerId;
  const job = await startJob(svc, offerId, {
    userId: USER,
    answers: {},
    onlyPartsWithMaterial: false,
  });
  expect(job).toMatchObject({ status: "running" });
  return { offerId, jobId: (job as FileJob).id };
}

describe("simpleslides behind its Bench switch", () => {
  it("switch off (the default): the same card makes today's .pptx, with its steps, quote and file", async () => {
    const { svc, mem, made, stored } = services(fakeModel().model);
    const { offerId, jobId } = await makeDeck(svc);
    expect(mem.offers.get(offerId)!.quoteUsd).toBe(
      Math.round(estimateSlidesUsd(3) * 1.2 * 1e6) / 1e6
    );
    const job = await settled(svc, jobId);
    expect(job.status).toBe("done");
    expect(job.deck).toBeUndefined();
    expect(job.steps).toEqual(SLIDE_STEPS);
    expect((await svc.store.getJob(jobId))!.detail.answers.deck).toBeUndefined();
    expect(made).toHaveLength(1);
    expect(made[0]!.mime).toBe(PPTX_MIME);
    expect(made[0]!.documentFormat).toBeUndefined();
    expect([...stored.keys()].some((p) => p.endsWith("/pages.json"))).toBe(false);
  }, 60_000);

  it("switch on: a plan, then one call a slide, pages published as they land, a simpleslides document with its plan and figures from refs", async () => {
    switchOn();
    const writer = htmlModel();
    const { svc, mem, made, stored, calls } = services(writer.model);
    const { offerId, jobId } = await makeDeck(svc);
    // Its own estimate (an HTML page costs more to write); the same gate and cap rules read it.
    expect(mem.offers.get(offerId)!.quoteUsd).toBe(
      Math.round(estimateSimpleSlidesUsd(3) * 1.2 * 1e6) / 1e6
    );
    const job = await settled(svc, jobId);
    expect(job.status).toBe("done");
    expect(job.deck).toBe("simpleslides");
    // The card counts the deck as its cover does: its slides, and its Sources page apart (23 Nov walk: "10 agreed ·
    // 12 made" when the 2 extra were Sources pages). The count made is the count agreed, so the card says nothing.
    expect(job.units).toBe("3 slides + 1 source page");
    expect(job.counts).toEqual({ asked: 3, made: 3 });
    expect(job.steps).toEqual([
      "Reading the sources",
      "Planning the slides",
      "Building the slides",
      "Finishing the slides",
    ]);
    // The plan first, then one call per row (the cover is code's), every one passing at once: no fix round.
    expect(writer.opts).toHaveLength(3);
    expect(isPlan(writer.opts[0]!)).toBe(true);
    expect(writer.asked).toHaveLength(2);
    expect(made).toHaveLength(1);
    expect(made[0]!.documentFormat).toBe("simpleslides");
    expect(made[0]!.mime).toBe(SIMPLESLIDES_MIME);
    const deck = readSimpleDeck(JSON.parse(made[0]!.bytes.toString("utf8")));
    // Deck v2: stable ids, each page kept as written (its reply and row), the material frozen beside it (the kit).
    expect(deck!.v).toBe(2);
    expect(simpleDeckEditable(deck!)).toBe(true);
    const ids = deck!.slides.map((s) => s.id);
    // The cover, a page a row, and the Sources slide code draws last (G1).
    expect(ids).toHaveLength(4);
    for (const id of ids) expect(id).toMatch(/^s_[0-9a-f]{8}$/);
    expect(new Set(ids).size).toBe(4);
    expect(deck!.slides[3]!.end).toBe("sources");
    // One size everywhere: the card and the cover's scope row say the slides and the Sources page apart, and every
    // page's mark counts them all (the Sources page's included).
    expect(job.units).toBe(`${ids.length - 1} slides + 1 source page`);
    expect(deck!.slides[0]!.html).toContain(
      `${ids.length - 1} slides + 1 source page, every figure traced`
    );
    for (const [k, s] of deck!.slides.slice(1).entries())
      expect(s.html, s.id).toContain(
        `${String(k + 2).padStart(2, "0")} / ${String(ids.length).padStart(2, "0")}`
      );
    expect(deck!.slides[3]!.html).toContain("Sources");
    expect(deck!.slides[1]!.env!.title).toBe("The market is growing");
    expect(deck!.slides[1]!.row!.sources.length).toBeGreaterThan(0);
    expect(deck!.kit!.sha).toBe(made[0]!.kit!.sha);
    // What is stored is code's drawing of what was written: drawn again from the kit, every page is the same.
    const kit = readKit(made[0]!.kit!.bytes, deck!.kit!.sha)!;
    expect(JSON.stringify(rebuildDeck(deck!, kit).deck)).toBe(JSON.stringify(deck));
    // The kit is stored in the new deck's own versions folder, under the name the deck holds.
    expect(
      stored.has(
        `workspaces/${WS}/file-versions/00000000-0000-4000-8000-0000000000e1/kit-${deck!.kit!.sha}.json`
      )
    ).toBe(true);
    expect(deck!.css).toContain(".ss-slide");
    const page2 = deck!.slides[1]!;
    expect(page2.html).toContain('class="ss-title">The market is growing');
    expect(page2.html).toMatch(/<span class="fig" data-fig="A1:n\d+" data-src="A1">/);
    expect(page2.refs.length).toBe(1);
    // The plan is stored with the deck, one row per outline row.
    expect(deck!.plan!.v).toBe(2);
    expect(ids.slice(1, -1).map((id) => (deck!.plan as SimpleDeckPlan).rows[id]!.example)).toEqual([
      "example-kpi-band",
      "example-bluf",
    ]);
    // The pages so far went out as each was finished.
    const pagesPath = (await svc.store.getJob(jobId))!.detail.pagesPath!;
    expect(stored.has(pagesPath)).toBe(true);
    const live = readSimpleDeck(JSON.parse(stored.get(pagesPath)!.toString("utf8")))!.slides;
    expect(live).toHaveLength(3);
    // While pages are written the total is not known yet: the live marks carry no "/ N" and the cover no count.
    for (const s of live) expect(s.html, s.id).not.toMatch(/\d{2} \/ \d{2}/);
    expect(live[0]!.html).not.toContain("every figure traced");
    // Metered as any deck: the plan and two pages at 1¢ each, charged with the margin.
    expect(calls.settle).toHaveLength(1);
    expect(calls.settle[0]!.spentUsd).toBeCloseTo(0.03, 6);
  }, 60_000);

  it("switch on, editor on: one editor call after every page is written; its edit kept where code's check holds; nothing on the card", async () => {
    switchOn(true);
    const writer = htmlModel(false, undefined, (t) =>
      t === "Private label leads the growth." ? "Private label drives the growth." : t
    );
    const { svc, made } = services(writer.model);
    const { jobId } = await makeDeck(svc);
    const job = await settled(svc, jobId);
    expect(job.status).toBe("done");
    // The card reads the deck's own time: the writing (at least a minute, 30 s a slide, the cover included) and the
    // finishing step's own time (setting:slides.look_time_ms), live 23 Nov.
    expect(job.expectedSeconds).toBe(90 + 360);
    expect(writer.asked).toHaveLength(2);
    expect(writer.edits).toHaveLength(1);
    // The editor read every page's words, never their markup.
    const shown = String(writer.edits[0]!.messages[1]!.content);
    expect(shown).toContain("Private label leads the growth.");
    expect(shown).not.toContain("ss-tile");
    const deck = readSimpleDeck(JSON.parse(made[0]!.bytes.toString("utf8")))!;
    for (const pg of deck.slides.slice(1, -1))
      expect(pg.html).toContain("Private label drives the growth.");
    // Its figure is still code's, from its ref.
    expect(deck.slides[1]!.html).toMatch(/<span class="fig" data-fig="A1:n\d+"/);
    const edit = (made[0]!.outcome as { edit: { ran: boolean; pages: unknown[] } }).edit;
    expect(edit).toMatchObject({
      ran: true,
      pages: [
        { page: 2, kept: true, changed: 1 },
        { page: 3, kept: true, changed: 1 },
      ],
    });
    // Nothing about the editor on the card.
    expect(JSON.stringify([job.flags, job.resultLine, job.steps])).not.toMatch(/edit/i);
  }, 60_000);

  it("switch on: a page whose only findings are hints is never sent to the paid fix round; the record keeps them (G1)", async () => {
    switchOn();
    // A block that starts mid-sentence, on a page that leaves most of its box empty: two hints, nothing provable.
    const writer = htmlModel(false, '<p class="ss-lede">of the market grew to {REF} in 2025.</p>');
    const { svc, made } = services(writer.model);
    const { jobId } = await makeDeck(svc);
    const job = await settled(svc, jobId);
    expect(job.status).toBe("done");
    // One call a row, and no fix round.
    expect(writer.asked).toHaveLength(2);
    const pages = (made[0]!.outcome as { pages: { failures: string[]; info?: string[] }[] }).pages;
    for (const p of pages) {
      expect(p.failures).toEqual([]);
      expect(p.info?.some((x) => /^hint: .*starts mid-sentence/.test(x))).toBe(true);
    }
  }, 60_000);

  it("switch on: a figure still typed after the one fix round is taken out; the slide keeps its place", async () => {
    switchOn();
    const writer = htmlModel(true);
    const { svc, made } = services(writer.model);
    const { jobId } = await makeDeck(svc);
    const job = await settled(svc, jobId);
    expect(job.status).toBe("done");
    // Each row: its call and one fix round, never more.
    expect(writer.asked).toHaveLength(4);
    const deck = readSimpleDeck(JSON.parse(made[0]!.bytes.toString("utf8")))!;
    expect(deck.slides).toHaveLength(4);
    for (const s of deck.slides.slice(1, -1)) {
      expect(s.html).not.toContain("42%");
      expect(s.html).toContain("Private label leads the growth.");
      expect(s.html).toMatch(/data-fig="A\d:n\d+"/);
    }
    expect(job.resultLine).toBe(
      "3 slides + 1 source page made. Slides 2, 3 lost a line that failed its check."
    );
  }, 60_000);

  it("switch on: a host that fails the fix round keeps the first reply, trimmed (review of #1137)", async () => {
    switchOn();
    const typed = htmlModel(true);
    let n = 0;
    const flaky = {
      chatJSON: (async (o: never) => {
        if (!isPlan(o as Opts)) n += 1;
        const user = String(
          (o as { messages: { role: string; content: unknown }[] }).messages.at(-1)?.content ?? ""
        );
        // A fix round's last message is code's list of failures: the host is down for it.
        if (user.startsWith("Code checked the slide")) throw new Error("host down");
        return (typed.model.chatJSON as (x: never) => Promise<unknown>)(o);
      }) as never,
    };
    const { svc, made } = services(flaky);
    const { jobId } = await makeDeck(svc);
    const job = await settled(svc, jobId);
    expect(job.status).toBe("done");
    expect(n).toBe(4);
    const deck = readSimpleDeck(JSON.parse(made[0]!.bytes.toString("utf8")))!;
    for (const s of deck.slides.slice(1, -1)) {
      expect(s.html).not.toContain("42%");
      expect(s.html).toContain("Private label leads the growth.");
    }
    expect(job.resultLine).toBe(
      "3 slides + 1 source page made. Slides 2, 3 lost a line that failed its check."
    );
  }, 60_000);

  it("switch on: title-only pages are named by their own reasons, and a row title never shows a typed figure", async () => {
    switchOn();
    const chatJSON = async (o: Opts) => {
      if (isPlan(o)) return { data: planOf(o), calls: [callOf(planOf(o), 0.001)] };
      const user = String(o.messages.find((m) => m.role === "user")?.content ?? "");
      // Slide 2's calls fail outright; slide 3's replies are never the page's JSON.
      if (user.includes("YOUR SLIDE: 2 of")) throw new Error("host down");
      const data = { nothing: true };
      return { data, calls: [callOf(data, 0.001)] };
    };
    const { svc, made } = services({ chatJSON: chatJSON as never });
    const { jobId } = await makeDeck(svc);
    const job = await settled(svc, jobId);
    expect(job.status).toBe("done");
    expect(job.resultLine).toBe(
      "3 slides + 1 source page made. Slide 2 kept only its title (the call failed). Slide 3 kept only its title (no usable reply)."
    );
    const deck = readSimpleDeck(JSON.parse(made[0]!.bytes.toString("utf8")))!;
    // Row 1's title types "€1.9B", a figure its own material states: it shows as code's figure, never typed.
    const title2 = /<h1 class="ss-title">(.*?)<\/h1>/.exec(deck.slides[1]!.html)![1]!;
    expect(title2).toMatch(/<span class="fig" data-fig="A1:n\d+"/);
    expect(title2.replace(/<span[^>]*>.*?<\/span>/g, "")).not.toMatch(/\d\.\d/);
  }, 60_000);

  it("switch on: a body too tall even at the floor (0.7) is no longer a title-only page: it ships drawn at 0.7, its overflow clipped by the frame, listed as worth a look", async () => {
    switchOn();
    const para =
      "<p>Interconnection queues keep growing faster than the grid can absorb new storage, and every project waits.</p>";
    const writer = htmlModel(false, para.repeat(60));
    const { svc, made } = services(writer.model);
    const { jobId } = await makeDeck(svc);
    const job = await settled(svc, jobId);
    expect(job.status).toBe("done");
    // Too tall to draw at the fix round's threshold: each page gets its one fix round first.
    expect(writer.asked).toHaveLength(4);
    // Fit is measured and reported, never answered by taking the page's words away (16 Nov): no title-only page for it.
    expect(job.resultLine).toBe("3 slides + 1 source page made.");
    expect(made[0]!.flags).toEqual(["Worth a look: slides 2, 3."]);
    const deck = readSimpleDeck(JSON.parse(made[0]!.bytes.toString("utf8")))!;
    expect(deck.slides[1]!.html).toContain("Interconnection queues");
    expect(deck.slides[1]!.html).toContain("transform:scale(0.7)");
  }, 60_000);

  it("switch on: a value wider than its box after the fix round is listed as worth a look (review M4)", async () => {
    switchOn();
    // A figure at hero size never breaks (17 Nov: the unit after it may wrap below it, so it is never cut off).
    const wide = `<div class="ss-hero"><div class="ss-hero-value">${"{REF}".repeat(8)}</div></div><div style="height:300px"></div>`;
    const writer = htmlModel(false, wide);
    const { svc, made } = services(writer.model);
    const { jobId } = await makeDeck(svc);
    const job = await settled(svc, jobId);
    expect(job.status).toBe("done");
    expect(writer.asked).toHaveLength(4);
    expect(made[0]!.flags).toEqual(["Worth a look: slides 2, 3."]);
  }, 60_000);

  it("switch on: pages are written in order, a batch at a time, each call reading the plan, the slides already written and its example", async () => {
    switchOn();
    const order: number[] = [];
    const seen = new Map<number, string>();
    let inFlight = 0;
    let most = 0;
    const writer = htmlModel();
    const inner = writer.model.chatJSON as unknown as (x: Opts) => Promise<unknown>;
    const chatJSON = async (o: Opts) => {
      if (isPlan(o)) return inner(o);
      const user = String(o.messages.find((m) => m.role === "user")?.content ?? "");
      const page = Number(/YOUR SLIDE: (\d+) of/.exec(user)![1]);
      order.push(page);
      seen.set(page, user);
      inFlight += 1;
      most = Math.max(most, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight -= 1;
      return inner(o);
    };
    const { svc, made } = services({ chatJSON: chatJSON as never });
    const { jobId } = await makeDeck(svc, outlineOfRows(6) as OutlineIn[]);
    const job = await settled(svc, jobId);
    expect(job.status).toBe("done");
    // The first batch (with the cover) is two slides, then batches of setting:slides.batch_size (3).
    expect(order.slice(0, 2).sort()).toEqual([2, 3]);
    expect(order.slice(2, 5).sort()).toEqual([4, 5, 6]);
    expect(order.slice(5)).toEqual([7]);
    expect(most).toBe(3);
    // Every call reads the whole plan; the first batch reads no slide before it; a later one reads every earlier page.
    // fact-library (contract 3.7): the plan completes the approved outline, so each claim is the row's title as code
    // settled it (a figure typed with no fact behind it, "Point 1", is never on a slide), never the planner's.
    for (const u of seen.values()) {
      expect(u).toContain("HOW THE DECK IS PLANNED");
      for (let k = 2; k <= 7; k++)
        expect(u).toContain(`${k}. job: Job ${k - 1} | claim: Point of the deck, as a sentence |`);
      expect(u).not.toContain("claim: Claim");
    }
    expect(seen.get(2)).not.toContain("THE SLIDES ALREADY WRITTEN");
    expect(seen.get(3)).not.toContain("--- Slide 2:");
    for (const p of [4, 5, 6]) {
      expect(seen.get(p)).toContain("--- Slide 2: The market is growing");
      expect(seen.get(p)).toContain("--- Slide 3: The market is growing");
      expect(seen.get(p)).not.toContain("--- Slide 4:");
    }
    expect(seen.get(7)).toContain("--- Slide 6: The market is growing");
    // The slides already written are one line each (fact-library, CTO answer 2): the figure each leads with as the model
    // wrote it, a token, never code's figure, and never the page itself.
    expect(seen.get(7)).toMatch(/--- Slide 2: [^\n]* \| leads with \{A\d:n\d+\}/);
    expect(seen.get(7)).not.toContain('<div class="ss-grid-2">');
    expect(seen.get(7)).not.toContain('class="fig"');
    // Each call reads the full example its plan row names, its tokens in a namespace no source has.
    expect(seen.get(2)).toContain("YOUR EXAMPLE: example-kpi-band");
    expect(seen.get(3)).toContain("YOUR EXAMPLE: example-bluf");
    const ex = seen.get(2)!.slice(seen.get(2)!.indexOf("YOUR EXAMPLE"));
    expect(ex).toMatch(/\{Z0\d+:n\d+\}/);
    expect(ex).not.toMatch(/\{[A-Y]\d+:n\d+\}/);
    // The writer and the planner run on their own roles' picks and Bench efforts, whatever the lab.
    const planCall = writer.opts.find(isPlan)!;
    expect(planCall.model).toBe("gpt-6.1-sol");
    expect(planCall.effort).toBe("medium");
    const writes = writer.opts.filter((o) => !isPlan(o));
    expect(writes.every((o) => o.model === "gpt-6.1-sol" && o.effort === "high")).toBe(true);
    const deck = readSimpleDeck(JSON.parse(made[0]!.bytes.toString("utf8")))!;
    expect(deck.slides).toHaveLength(8);
    expect(Object.keys(deck.plan!.rows)).toHaveLength(6);
  }, 60_000);

  it("switch on: a plan that does not hold one row per outline row goes back once, then the job is refused with a plain line", async () => {
    switchOn();
    let plans = 0;
    let pages = 0;
    const chatJSON = async (o: Opts) => {
      if (isPlan(o)) {
        plans += 1;
        // One row short, both times: the count is the outline's, never the model's.
        const p = planOf(o);
        const data = { ...p, rows: p.rows.slice(1) };
        return { data, calls: [callOf(data)] };
      }
      pages += 1;
      return { data: {}, calls: [callOf({})] };
    };
    const { svc, made } = services({ chatJSON: chatJSON as never });
    const { jobId } = await makeDeck(svc);
    const job = await settled(svc, jobId);
    expect(job.status).toBe("failed");
    expect(plans).toBe(2);
    expect(pages).toBe(0);
    expect(made).toHaveLength(0);
    expect(JSON.stringify(job)).toContain("The slides could not be planned");
  }, 60_000);

  it("the estimate: a 10-slide deck's cap is the tier's Bench figure ($3.00 casual, $4.00 serious), sized to the deck", () => {
    // The job's hard cap is 1.5x the estimate (setting:jobs.cap_factor_pct).
    expect(estimateSimpleSlidesUsd(10, "casual") * 1.5).toBeCloseTo(3.0, 6);
    expect(estimateSimpleSlidesUsd(10, "serious") * 1.5).toBeCloseTo(4.0, 6);
    // Two slides' worth of fixed calls (the job, the plan): a 4-slide deck's cap is half a 10-slide deck's.
    expect(estimateSimpleSlidesUsd(4, "casual") * 1.5).toBeCloseTo(1.5, 6);
    expect(estimateSimpleSlidesUsd(40, "serious") * 1.5).toBeCloseTo(14.0, 6);
  });

  it("the .pptx path keeps its own model: the HTML deck's roles are new picks, Sol on both tiers", () => {
    expect(TIERS.casual.models.slides).toBe("deepseek-v4-pro");
    for (const t of ["casual", "serious"] as const)
      for (const r of ["slides_plan", "slides_write", "slides_fix"] as const)
        expect(TIERS[t].models[r]).toBe("gpt-6.1-sol");
  });

  it("switch on: a 40-slide deck's sign-off is set from the simpleslides estimate", () => {
    const off = signOffFor(40, 1.2)!;
    switchOn();
    const on = signOffFor(40, 1.2)!;
    expect(on.estimateUsd).toBe(Math.round(estimateSimpleSlidesUsd(40) * 1.2 * 100) / 100);
    expect(off.estimateUsd).toBe(Math.round(estimateSlidesUsd(40) * 1.2 * 100) / 100);
    expect(on.capUsd).toBeGreaterThan(off.capUsd);
  });
});

/**
 * Live walk 28 Nov (S6): what the analyst set on the card reaches the HTML deck's own calls. Their sentence goes to the
 * plan as theirs (`thesis_own`); a row they retitled (`signed`) is told to the planner, its page's writer and the
 * editor; and a title of theirs the deck does not show as written is named in the result line. Rows Moe titled carry
 * none of it.
 */
describe("simpleslides keeps what the analyst set on the card (live walk 28 Nov)", () => {
  it("their sentence and title reach the plan, the writer and the editor; a title not kept is said", async () => {
    switchOn(true);
    const writer = htmlModel();
    const { svc } = services(writer.model);
    const offer = (await createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: null,
      format: "pptx",
      request: { what: "slides of the market answers" },
      hints: { outline: OUTLINE, thesis: "Moe's one sentence" },
    })) as { offerId: string; outline: { id: string; title: string }[] };
    const mine = "Discounters undercut the leading brand by 23%";
    const theirs = "Private label wins the German pod market";
    await saveCard(svc, offer.offerId, {
      cardVersion: 0,
      outline: offer.outline.map((r, i) => ({ id: r.id, title: i === 1 ? mine : r.title })),
      thesis: theirs,
    });
    const job = await startJob(svc, offer.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
    });
    const jobId = (job as FileJob).id;
    const answers = (await svc.store.getJob(jobId))!.detail.answers;
    expect(answers.thesis_own).toBe("1");
    expect((JSON.parse(answers.outline!) as OutlineIn[]).map((r) => !!r.signed)).toEqual([
      false,
      true,
    ]);
    const done = await settled(svc, jobId);
    expect(done.status).toBe("done");

    // The plan: their sentence as theirs, and only row 2 marked as their title.
    const plan = String(writer.opts.find(isPlan)!.messages[1]!.content);
    expect(plan).toContain(`THE DECK'S ANSWER, in the analyst's own words`);
    expect(plan).toContain(theirs);
    expect(plan.match(/the analyst wrote this title themselves/g)).toHaveLength(1);
    expect(plan).toContain(`2. ${mine} (draws on A2)\n   the analyst wrote this title themselves`);
    // The writer: slide 3's call is told its title is theirs; slide 2's is not.
    const own = writer.asked.filter((u) => u.includes("ITS TITLE IS THE ANALYST'S OWN"));
    expect(own).toHaveLength(1);
    expect(own[0]).toContain(`YOUR SLIDE: 3 of 3`);
    expect(own[0]).toContain(`"${mine}"`);
    // The editor: told which slide's title to return as it is.
    expect(writer.edits).toHaveLength(1);
    const edit = String(writer.edits[0]!.messages[1]!.content);
    expect(edit).toContain('marked "analyst_title": true');
    expect(edit).toContain('{"n":3,"analyst_title":true');
    expect(edit).not.toContain('{"n":2,"analyst_title"');
    // The fake writer titles every page "The market is growing": their title is not kept, and the result line says so
    // for slide 3 only (slide 2's title was Moe's).
    expect(done.resultLine).toContain("Slide 3's title");
    expect(done.resultLine).not.toContain("Slide 2's title");
    // Live walk C5: the same line is on the made deck's card (the result line is the bench's).
    expect(done.titlesLine).toContain("Slide 3's title");
    expect(done.titlesLine).not.toContain("Slide 2's title");
  }, 60_000);

  it("live walk C5: their 23% drawn as the sources' 21% is named on the made deck's card, once", async () => {
    switchOn();
    const writer = htmlModel();
    const mine = "Private label holds 23% of pod sales";
    // The writer keeps their words and puts the fact that states the figure in its place (words.ts own_title).
    const chatJSON = async (o: Opts) => {
      const user = String(o.messages.find((m) => m.role === "user")?.content ?? "");
      const got = (await (
        writer.model.chatJSON as unknown as (x: Opts) => Promise<{
          data: Record<string, unknown>;
          calls: unknown[];
        }>
      )(o)) as { data: Record<string, unknown>; calls: unknown[] };
      if (!user.includes("ITS TITLE IS THE ANALYST'S OWN")) return got;
      // The facts block writes each figure then its ref: "holds 21% [A1:n2] of pod sales".
      const id = /21% \[([A-Za-z]\d+:n\d+)\]/.exec(user)?.[1];
      expect(id, "the slide's facts name 21%").toBeTruthy();
      return { ...got, data: { ...got.data, title: `Private label holds {${id}} of pod sales` } };
    };
    const { svc } = services({ chatJSON: chatJSON as never });
    const offer = (await createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: null,
      format: "pptx",
      request: { what: "slides of the market answers" },
      hints: {
        outline: [OUTLINE[1]!, { title: "Private label is gaining share", from: { answers: [1] } }],
      },
    })) as { offerId: string; outline: { id: string; title: string }[] };
    await saveCard(svc, offer.offerId, {
      cardVersion: 0,
      outline: offer.outline.map((r, i) => ({ id: r.id, title: i === 1 ? mine : r.title })),
    });
    const job = await startJob(svc, offer.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
    });
    const done = await settled(svc, (job as FileJob).id);
    expect(done.status).toBe("done");
    expect(done.titlesLine).toBe(
      "Your slide 3 title said 23%; its sources say 21%, so I used 21%."
    );
    expect(done.resultLine).toContain(done.titlesLine);
  }, 60_000);

  it("29 Nov: a title signed off on the card is the slide's title word for word, whatever the writer and the editor return; an unsigned title stays theirs", async () => {
    switchOn(true);
    const mine = "Discounters undercut the leading brand on every pack size";
    // The writer titles every page its own way; the editor rewords every text it is given, titles included.
    const writer = htmlModel(false, undefined, (t) =>
      t === "The market is growing" || t.includes("Discounters") ? "Discount chains lead" : t
    );
    const { svc, made } = services(writer.model);
    const offer = (await createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: null,
      format: "pptx",
      request: { what: "slides of the market answers" },
      hints: { outline: OUTLINE },
    })) as { offerId: string; outline: { id: string; title: string }[] };
    await saveCard(svc, offer.offerId, {
      cardVersion: 0,
      outline: offer.outline.map((r, i) => ({ id: r.id, title: i === 1 ? mine : r.title })),
    });
    const job = await startJob(svc, offer.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
    });
    const done = await settled(svc, (job as FileJob).id);
    expect(done.status).toBe("done");
    expect(writer.edits.length).toBeGreaterThanOrEqual(1);
    const deck = readSimpleDeck(JSON.parse(made[0]!.bytes.toString("utf8")))!;
    // The drawn page's title (what the reader sees) and the stored reply's (what a later redraw uses) agree.
    const titles = deck.slides
      .slice(1, 3)
      .map((x) => seenTitle(/<h1 class="ss-title">(.*?)<\/h1>/.exec(x.html)![1]!));
    expect(deck.slides[2]!.env!.title).toBe(mine);
    // Slide 3 is the analyst's, as written; slide 2 (Moe's row) is the writer's, as the editor left it.
    expect(titles[1]).toBe(mine);
    expect(titles[0]).not.toBe(mine);
    // Code put their words back over the writer's: never in silence. The result line and the flags say so, once, and the
    // job's outcome keeps what the models returned, for the Bench.
    const kept = "Slide 3: the writer changed the title you signed off; your words are kept.";
    expect(done.resultLine).toContain(kept);
    expect(made[0]!.flags).toContain(kept);
    expect((done.resultLine ?? "").split(kept)).toHaveLength(2);
    const outcome = made[0]!.outcome as {
      signedKept?: { page: number; signed: string; returned: string[] }[];
    };
    expect(outcome.signedKept).toEqual([
      expect.objectContaining({
        page: 3,
        signed: mine,
        returned: expect.arrayContaining(["The market is growing"]),
      }),
    ]);
    // Slide 2 is Moe's row: its title was never replaced, so it is not named.
    expect(done.resultLine).not.toContain("Slide 2: the writer");
  }, 60_000);

  it("29 Nov: a writer that keeps the signed title's words: nothing replaced, so no line, no flag, nothing recorded", async () => {
    switchOn();
    const mine = "Discounters undercut the leading brand on every pack size";
    const base = htmlModel();
    // The writer returns the analyst's own words for their slide, as words.ts own_title asks.
    const chatJSON = async (o: Opts) => {
      const user = String(o.messages.find((m) => m.role === "user")?.content ?? "");
      const got = (await (
        base.model.chatJSON as unknown as (x: Opts) => Promise<{
          data: Record<string, unknown>;
          calls: unknown[];
        }>
      )(o)) as { data: Record<string, unknown>; calls: unknown[] };
      return user.includes("ITS TITLE IS THE ANALYST'S OWN")
        ? { ...got, data: { ...got.data, title: mine } }
        : got;
    };
    const { svc, made } = services({ chatJSON: chatJSON as never });
    const offer = (await createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: null,
      format: "pptx",
      request: { what: "slides of the market answers" },
      hints: { outline: OUTLINE },
    })) as { offerId: string; outline: { id: string; title: string }[] };
    await saveCard(svc, offer.offerId, {
      cardVersion: 0,
      outline: offer.outline.map((r, i) => ({ id: r.id, title: i === 1 ? mine : r.title })),
    });
    const job = await startJob(svc, offer.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
    });
    const done = await settled(svc, (job as FileJob).id);
    expect(done.status).toBe("done");
    const deck = readSimpleDeck(JSON.parse(made[0]!.bytes.toString("utf8")))!;
    expect(deck.slides[2]!.env!.title).toBe(mine);
    expect(done.resultLine).not.toContain("the title you signed off");
    expect(made[0]!.flags.join(" ")).not.toContain("the title you signed off");
    expect((made[0]!.outcome as { signedKept?: unknown }).signedKept).toBeUndefined();
  }, 60_000);
});
