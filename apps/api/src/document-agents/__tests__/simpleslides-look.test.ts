/**
 * simpleslides step D through the job runner, with fake models and a fake renderer (lib/slide-render.ts mocked): no
 * database, no paid call, no browser. The look runs after every page is written; a page whose figure still fails after
 * its write goes to the fixer, and the one deletion is made only when the fix rounds are over. With no renderer, or a
 * look whose reply is malformed, the deck is exactly what it was before step D. Nothing about the look reaches the card.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fileJobSchema, readSimpleDeck, type FileJob } from "@simplesurface/shared";
import { createOffer, readJob, startJob, type FileServices } from "../../lib/file-jobs.js";
import { EMPTY_SNAPSHOT, setSnapshot, type Snapshot } from "../../moe-content/store.js";
import { planSystem } from "../../simpleslides/plan.js";
import { lookLines, lookSystem } from "../../simpleslides/look.js";
import { editSystem } from "../../simpleslides/edit.js";
import type { CallResult, ContentPart } from "../../moe-next/llm.js";
import type { OutlineIn } from "../deck-material.js";
import type { AgentResult } from "../types.js";
import { fakeServices, THREAD, USER, WS } from "./helpers.js";

const renderer = vi.hoisted(() => ({ up: true, drawn: [] as number[] }));
vi.mock("../../lib/slide-render.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  slideRenderAvailable: () => renderer.up,
  renderSlides: async (deck: { slides: { html: string }[] }) => {
    renderer.drawn.push(deck.slides.length);
    return deck.slides.map((_, k) => ({ n: k + 1, png: Buffer.from(`png${k}`) }));
  },
}));

const OUTLINE: OutlineIn[] = [
  { title: "The German pod market reached €1.9B in 2025", from: { answers: [1] } },
  { title: "Discounters sell far below the leading brand", from: { answers: [2] } },
];

beforeEach(() => {
  renderer.up = true;
  renderer.drawn = [];
  const snap: Snapshot = {
    version: 99,
    values: new Map<string, unknown>([["setting:slides.simpleslides", 1]]),
    hashes: new Map([["setting:slides.simpleslides", "on"]]),
  };
  setSnapshot(snap);
});
afterEach(() => setSnapshot(EMPTY_SNAPSHOT));

type Opts = { model: string; messages: { role: string; content: unknown }[]; effort?: string };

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
const isLook = (o: Opts) =>
  String(o.messages[0]?.content ?? "").startsWith(lookSystem().slice(0, 200));
/** step D's fix call: its last turn is the look's own (parts), not code's list of failures. */
const isLookFix = (o: Opts) => Array.isArray(o.messages.at(-1)?.content);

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
 * The writer always types a figure (its own fix round never mends it); step D's fixer writes the page clean. The look
 * answers with `look` (by the pages it was shown).
 */
function deckModel(look: (pages: number[]) => unknown, fixTypes = false, clean = false) {
  const looks: Opts[] = [];
  const fixes: Opts[] = [];
  const all: Opts[] = [];
  const chatJSON = async (o: Opts) => {
    all.push(o);
    if (isPlan(o)) {
      const plan = planOf(o);
      return { data: plan, calls: [callOf(plan)] };
    }
    if (isLook(o)) {
      looks.push(o);
      const head = ((o.messages[1]!.content as ContentPart[])[0] as { text: string }).text;
      const shown = (/shown slides ([\d, ]+),/.exec(head)?.[1] ?? "").split(", ").map(Number);
      const data = look(shown);
      return { data, calls: [callOf(data)] };
    }
    const fix = isLookFix(o);
    if (fix) fixes.push(o);
    const user = String(o.messages.find((m) => m.role === "user")?.content ?? "");
    const ref = /\[([A-Za-z]\d+:n\d+)\]/.exec(user)?.[1];
    const data = {
      label: "Market",
      title: "The market is growing",
      html: `<div class="ss-grid-2"><div class="ss-tile ss-accent"><div class="ss-tile-value">{${ref}}</div><div class="ss-tile-label">In 2025</div></div><p>Private label leads the growth.</p>${(fix && !fixTypes) || clean ? "" : "<p>Pods sold 42% more.</p>"}</div><div style="height:340px"></div>`,
      charts: [],
      facts: [],
    };
    return { data, calls: [callOf(data)] };
  };
  return { model: { chatJSON: chatJSON as never }, looks, fixes, all };
}

const allOk = (pages: number[]) => ({
  slides: pages.map((n) => ({ n, verdict: "ok", issues: [] })),
  deck: [],
  brief: [],
});

function services(model: FileServices["model"]) {
  const made: AgentResult[] = [];
  // The job's log: 3.5.1, a deck whose look did not run is flagged there (simpleslides.look_skipped).
  const warned: { fields: Record<string, unknown>; msg: string }[] = [];
  const s = fakeServices({
    model,
    putFile: async () => undefined,
    addDocument: async (_job, m) => {
      made.push(m);
      return "00000000-0000-4000-8000-0000000000e1";
    },
    log: {
      info: () => {},
      warn: (fields: unknown, msg?: string) =>
        void warned.push({ fields: fields as Record<string, unknown>, msg: msg ?? "" }),
      error: () => {},
    },
  });
  return { ...s, made, warned };
}
const skippedFlags = (warned: { fields: Record<string, unknown>; msg: string }[]) =>
  warned.filter((w) => w.msg === "simpleslides.look_skipped");

async function run(svc: FileServices): Promise<{ job: FileJob; outcome: Record<string, unknown> }> {
  const offer = await createOffer(svc, {
    threadId: THREAD,
    workspaceId: WS,
    userId: USER,
    documentId: null,
    format: "pptx",
    request: { what: "slides of the market answers" },
    hints: { outline: OUTLINE },
  });
  const started = await startJob(svc, (offer as { offerId: string }).offerId, {
    userId: USER,
    answers: {},
    onlyPartsWithMaterial: false,
  });
  const id = (started as FileJob).id;
  await vi.waitFor(async () => expect((await svc.store.getJob(id))!.status).not.toBe("running"), {
    timeout: 30_000,
    interval: 10,
  });
  return {
    job: fileJobSchema.parse(await readJob(svc, id)),
    outcome: (await svc.store.getJob(id))!.detail.outcome as Record<string, unknown>,
  };
}

const pagesOf = (made: AgentResult[]) =>
  readSimpleDeck(JSON.parse(made[0]!.bytes.toString("utf8")))!
    .slides.slice(1)
    .filter((s) => !s.end);

describe("step D: look and fix, through the job", () => {
  it("a figure still failing after the write goes to the fixer; the deletion waits for the rounds, and the fixed page is kept", async () => {
    const m = deckModel(allOk);
    const { svc, made, calls, warned } = services(m.model);
    const { job, outcome } = await run(svc);
    expect(job.status).toBe("done");
    // Every written page drawn once and looked at in one call, with every picture.
    expect(m.looks).toHaveLength(2);
    expect(
      (m.looks[0]!.messages[1]!.content as ContentPart[]).filter((p) => p.type === "image_url")
    ).toHaveLength(2);
    expect(renderer.drawn).toEqual([2, 2]);
    // Each page went to the fixer once (casual: one round), with code's figure failure as a high issue and code's
    // measures; the default fixer (Sol) reads images (models.ts, 17 Nov), so it gets the page as drawn.
    expect(m.fixes).toHaveLength(2);
    const ask = m.fixes[0]!.messages.at(-1)!.content as ContentPart[];
    const words = (ask[0] as { text: string }).text;
    expect(words.startsWith(lookLines().fix_lead)).toBe(true);
    expect(words).toMatch(/- \[high\] .*42%/);
    expect(words).toContain("CODE'S MEASURES:");
    expect(ask.some((p) => p.type === "image_url")).toBe(true);
    // The fixed version is kept: the typed figure is gone and nothing else was taken out.
    for (const s of pagesOf(made)) {
      expect(s.html).not.toContain("42%");
      expect(s.html).toContain("Private label leads the growth.");
      expect(s.html).toMatch(/data-fig="A\d:n\d+"/);
    }
    // Nothing about the look on the card: the result line and flags are code's as before.
    expect(job.resultLine).toBe("3 slides + 1 source page made.");
    expect(made[0]!.flags).toEqual([]);
    // The record is ours: in the job's outcome.
    expect(outcome.look).toMatchObject({ ran: true, stop: "clean", left: [] });
    // A deck its look ran on is not flagged.
    expect(skippedFlags(warned)).toEqual([]);
    // Metered as any call: plan, 2 writes, 2 code fix rounds, the look, 2 fixes and the look again, 1¢ each.
    expect(calls.settle[0]!.spentUsd).toBeCloseTo(0.09, 6);
  }, 60_000);

  it("a fix that still types the figure is not kept; only when the rounds are over is the failing line taken out", async () => {
    const m = deckModel(allOk, true);
    const { svc, made } = services(m.model);
    const { job, outcome } = await run(svc);
    expect(job.status).toBe("done");
    // The look ran and each page went to the fixer once (casual: one round) before anything was taken out.
    expect(m.looks.length).toBeGreaterThanOrEqual(1);
    expect(m.fixes).toHaveLength(2);
    for (const s of pagesOf(made)) {
      expect(s.html).not.toContain("42%");
      expect(s.html).toContain("Private label leads the growth.");
    }
    expect(job.resultLine).toBe(
      "3 slides + 1 source page made. Slides 2, 3 lost a line that failed its check."
    );
    expect(outcome.look).toMatchObject({ ran: true, stop: "rounds", left: [2, 3] });
  }, 60_000);

  it("no renderer: the deck is exactly as before step D (the failing line taken out after the write's fix round)", async () => {
    renderer.up = false;
    const m = deckModel(allOk);
    const { svc, made, warned } = services(m.model);
    const { job, outcome } = await run(svc);
    expect(job.status).toBe("done");
    expect(m.looks).toHaveLength(0);
    expect(m.fixes).toHaveLength(0);
    expect(renderer.drawn).toEqual([]);
    // 3.5.1: the deck ships as written, and code flags it in the job's log, with the job's id; it never stops the deck.
    expect(skippedFlags(warned)).toEqual([
      {
        msg: "simpleslides.look_skipped",
        fields: expect.objectContaining({ skipped: "renderer", pages: 2, jobId: job.id }),
      },
    ]);
    for (const s of pagesOf(made)) {
      expect(s.html).not.toContain("42%");
      expect(s.html).toContain("Private label leads the growth.");
    }
    expect(job.resultLine).toBe(
      "3 slides + 1 source page made. Slides 2, 3 lost a line that failed its check."
    );
    expect(outcome.look).toMatchObject({ ran: false, skipped: "renderer" });
  }, 60_000);

  it("a malformed look: the deck ships as written, never failed", async () => {
    const m = deckModel(() => ({ looks: "fine" }));
    const { svc, made, warned } = services(m.model);
    const { job, outcome } = await run(svc);
    expect(job.status).toBe("done");
    expect(m.fixes).toHaveLength(0);
    expect(skippedFlags(warned).map((w) => w.fields.skipped)).toEqual(["review"]);
    expect(pagesOf(made)).toHaveLength(2);
    expect(job.resultLine).toBe(
      "3 slides + 1 source page made. Slides 2, 3 lost a line that failed its check."
    );
    expect(outcome.look).toMatchObject({ ran: false, skipped: "review" });
  }, 60_000);
});

describe("3.5.1 · the reviewer's and the editor's effort are the Bench's", () => {
  const isEdit = (o: Opts) => o.messages[0]?.content === editSystem();
  const withSettings = (more: [string, unknown][]) => {
    const values: [string, unknown][] = [["setting:slides.simpleslides", 1], ...more];
    setSnapshot({
      version: 100,
      values: new Map<string, unknown>(values),
      hashes: new Map(values.map(([k, v]) => [k, String(v)])),
    });
  };

  it("unset (0): the look and the editor ask no effort, exactly the calls made before", async () => {
    const m = deckModel(allOk, false, true);
    const { svc } = services(m.model);
    const { job } = await run(svc);
    expect(job.status).toBe("done");
    const looks = m.all.filter(isLook);
    const edits = m.all.filter(isEdit);
    expect(looks.length).toBeGreaterThanOrEqual(1);
    expect(edits.length).toBeGreaterThanOrEqual(1);
    for (const o of [...looks, ...edits]) expect(o).not.toHaveProperty("effort");
  }, 60_000);

  it("set on the Bench: the look asks for it, and the editor for its own", async () => {
    withSettings([
      ["setting:slides.effort_look", 3],
      ["setting:slides.effort_edit", 2],
    ]);
    const m = deckModel(allOk, false, true);
    const { svc } = services(m.model);
    const { job } = await run(svc);
    expect(job.status).toBe("done");
    const looks = m.all.filter(isLook);
    const edits = m.all.filter(isEdit);
    expect(looks.length).toBeGreaterThanOrEqual(1);
    expect(edits.length).toBeGreaterThanOrEqual(1);
    for (const o of looks) expect(o.effort).toBe("high");
    for (const o of edits) expect(o.effort).toBe("medium");
  }, 60_000);
});
