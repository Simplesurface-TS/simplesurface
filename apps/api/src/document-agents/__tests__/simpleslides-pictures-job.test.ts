/**
 * Slides with pictures through the job runner (23 Nov): fake models, a fake image provider, no database. With the Bench
 * switch on, a plan row that asks for a picture gets one drawn by the image engine (metered on the job), the writer is
 * told the slot's id, the stored deck places it and holds it once, the job stores its bytes beside the deck, and the
 * done line says what the pictures cost. With it off: no picture call, and no slot offered to the planner.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { fileJobSchema, pictureIdsIn, readSimpleDeck, type FileJob } from "@simplesurface/shared";
import { createOffer, readJob, startJob, type FileServices } from "../../lib/file-jobs.js";
import { EMPTY_SNAPSHOT, setSnapshot, type Snapshot } from "../../moe-content/store.js";
import { planSystem } from "../../simpleslides/plan.js";
import type { CallResult } from "../../moe-next/llm.js";
import type { OutlineIn } from "../deck-material.js";
import type { AgentResult } from "../types.js";
import { fakeServices, THREAD, USER, WS } from "./helpers.js";

const draws = vi.hoisted(() => ({ n: 0 }));
vi.mock("../../lib/openai-image.js", async (orig) => {
  const real = await orig<typeof import("../../lib/openai-image.js")>();
  return {
    ...real,
    generateImageWithOpenAI: vi.fn(async () => {
      draws.n += 1;
      const png = await sharp({
        create: { width: 1024, height: 1024, channels: 3, background: "#4a8" },
      })
        .png()
        .toBuffer();
      return {
        pngBuffer: png,
        mimeType: "image/png" as const,
        widthPx: 1024,
        heightPx: 1024,
        costUsd: 0.011,
        durationMs: 1,
        modelId: "gpt-image-1-mini",
      };
    }),
  };
});

const OUTLINE: OutlineIn[] = [
  { title: "The German pod market reached €1.9B in 2025", from: { answers: [1] } },
  { title: "Discounters sell far below the leading brand", from: { answers: [2] } },
];

const set = (pictures: boolean) => {
  const on: [string, unknown][] = [
    ["setting:slides.simpleslides", 1],
    ["setting:slides.edit.casual", 0],
    ["setting:slides.edit.serious", 0],
    ["setting:slides.pictures.enabled", pictures ? 1 : 0],
    ["setting:slides.pictures.max_per_deck", 2],
    // The picture check is the chat's (moe-next/image.ts checkPicture); off here so no model is called for it.
    ["setting:image.check", 0],
  ];
  const snap: Snapshot = {
    version: 99,
    values: new Map<string, unknown>(on),
    hashes: new Map(on.map(([k, v]) => [k, String(v)])),
  };
  setSnapshot(snap);
};
afterEach(() => {
  setSnapshot(EMPTY_SNAPSHOT);
  draws.n = 0;
});

type Opts = { model: string; messages: { role: string; content: unknown }[] };
const callOf = (data: unknown, usd = 0.01): CallResult =>
  ({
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
  }) as CallResult;

/** The planner asks for a cover picture and one on row 1; the writer places the slot it is told of. */
function model() {
  const planUsers: string[] = [];
  const pageUsers: string[] = [];
  const chatJSON = async (o: Opts) => {
    const user = String(o.messages.find((m) => m.role === "user")?.content ?? "");
    if (o.messages[0]?.content === planSystem()) {
      planUsers.push(user);
      const n = Number(/THE OUTLINE \((\d+) rows/.exec(user)?.[1] ?? 0);
      const plan = {
        cover: "",
        cover_picture: "A quiet forecourt at dusk",
        rows: Array.from({ length: n }, (_, i) => ({
          row: i + 1,
          job: `Job ${i + 1}`,
          claim: `Claim ${i + 1}`,
          refs: [],
          example: i === 0 ? "example-text-picture" : "example-bluf",
          exhibit: "e",
          ...(i === 0 ? { picture: "A coffee pod machine on a counter" } : {}),
        })),
      };
      return { data: plan, calls: [callOf(plan)] };
    }
    pageUsers.push(user);
    const slot = /data-picture="(p_[0-9a-f]{8})"/.exec(user)?.[1];
    const data = {
      label: "Market",
      title: "The market is growing",
      html:
        `<div class="ss-row" style="height:420px"><div style="flex:3"><p>Private label leads the growth.</p></div>` +
        (slot
          ? `<figure class="ss-picture" data-picture="${slot}" style="height:400px;flex:2"></figure>`
          : "") +
        // A model's own image never survives.
        `<img src="https://example.com/x.png"></div>`,
      charts: [],
      facts: [],
    };
    return { data, calls: [callOf(data)] };
  };
  return { model: { chatJSON: chatJSON as never }, planUsers, pageUsers };
}

function services(m: FileServices["model"]) {
  const stored = new Map<string, Buffer>();
  const made: AgentResult[] = [];
  const s = fakeServices({
    model: m,
    putFile: async (path, bytes) => {
      stored.set(path, bytes);
    },
    addDocument: async (_job, r) => {
      made.push(r);
      return "00000000-0000-4000-8000-0000000000e1";
    },
  });
  return { ...s, stored, made };
}

async function run(svc: FileServices): Promise<FileJob> {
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
  const id = (job as FileJob).id;
  await vi.waitFor(async () => expect((await svc.store.getJob(id))!.status).not.toBe("running"), {
    timeout: 30_000,
    interval: 10,
  });
  return fileJobSchema.parse(await readJob(svc, id));
}

describe("slides with pictures, through the job", () => {
  it("on: the plan's pictures are drawn, metered, placed by id, stored once beside the deck, and their cost said", async () => {
    set(true);
    const m = model();
    const { svc, made, stored, calls } = services(m.model);
    const job = await run(svc);
    expect(job.status).toBe("done");
    expect(m.planUsers[0]).toContain("PICTURES:");
    expect(draws.n).toBe(2);
    const deck = readSimpleDeck(JSON.parse(made[0]!.bytes.toString("utf8")))!;
    const ids = Object.keys(deck.pictures ?? {});
    expect(ids).toHaveLength(2);
    // The cover's picture behind its words; row 1's in its slot; row 2 none.
    expect(pictureIdsIn(deck.slides[0]!.html)).toEqual([deck.slides[0]!.cover!.picture]);
    expect(pictureIdsIn(deck.slides[1]!.html)).toHaveLength(1);
    expect(pictureIdsIn(deck.slides[2]!.html)).toEqual([]);
    for (const s of deck.slides) {
      const m = /<img[^>]*>|example\.com\/x\.png/.exec(s.html);
      expect(m?.[0] ?? null, s.id).toBeNull();
    }
    // Stored metadata only; the bytes beside the deck, once each.
    expect(made[0]!.bytes.toString()).not.toContain('"src"');
    for (const p of Object.values(deck.pictures!)) {
      expect(p).toMatchObject({ by: "moe", mime: "image/jpeg", w: 1024, h: 1024 });
      expect(
        stored.has(
          `workspaces/${WS}/file-versions/00000000-0000-4000-8000-0000000000e1/pic-${p.sha}.jpg`
        )
      ).toBe(true);
    }
    // The done line says what they cost; the job is charged for them (the plan and two pages at 1¢, two pictures).
    expect(job.resultLine).toContain("2 pictures drawn ($0.02).");
    expect(calls.settle[0]!.spentUsd).toBeCloseTo(0.03 + 2 * 0.011, 6);
  }, 60_000);

  it("off (the default): no picture call, no slot offered, and a slot the writer copies anyway is taken out", async () => {
    set(false);
    const m = model();
    const { svc, made } = services(m.model);
    const job = await run(svc);
    expect(job.status).toBe("done");
    expect(draws.n).toBe(0);
    expect(m.planUsers[0]).not.toContain("PICTURES:");
    expect(m.pageUsers.join("\n")).not.toContain("YOUR PICTURE");
    const deck = readSimpleDeck(JSON.parse(made[0]!.bytes.toString("utf8")))!;
    expect(deck.pictures).toBeUndefined();
    for (const s of deck.slides) expect(s.html).not.toContain("data-picture");
    expect(job.resultLine).not.toMatch(/picture/i);
  }, 60_000);
});
