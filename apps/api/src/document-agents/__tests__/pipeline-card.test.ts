/**
 * PRD 3.5.3, 3.5.4 and 3.5.6, from the card to the deck, through the job runner (fake models, no renderer, no database,
 * no paid call). The card is the contract: what the analyst leaves on it is what the deck is made from.
 *   3.5.4  the deck type the card shows after research is the one the deck is made as: the analyst's Change holds
 *          through research and Make, and a type Moe names later never replaces it unsaid.
 *   3.5.6  one slide per row, the cover on top and not a row; a row removed on the card is a slide fewer, and the plan
 *          never sees it.
 *   3.5.3  every row of a 12-row outline is on the card and in the deck, in the card's order (drag).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fileOfferSchema, readSimpleDeck, type FileOffer } from "@simplesurface/shared";
import { createOffer, saveCard, startJob, type FileServices } from "../../lib/file-jobs.js";
import { EMPTY_SNAPSHOT, setSnapshot, type Snapshot } from "../../moe-content/store.js";
import { planSystem } from "../../simpleslides/plan.js";
import { readKit } from "../../simpleslides/deck.js";
import type { CallResult } from "../../moe-next/llm.js";
import type { OutlineIn } from "../deck-material.js";
import type { FileHints, AgentResult } from "../types.js";
import { fakeServices, THREAD, USER, WS } from "./helpers.js";

vi.mock("../../lib/slide-render.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  slideRenderAvailable: () => false,
}));

beforeEach(() => {
  const on: [string, unknown][] = [["setting:slides.simpleslides", 1]];
  const snap: Snapshot = {
    version: 99,
    values: new Map<string, unknown>(on),
    hashes: new Map(on.map(([k, v]) => [k, String(v)])),
  };
  setSnapshot(snap);
});
afterEach(() => setSnapshot(EMPTY_SNAPSHOT));

type Opts = { model: string; messages: { role: string; content: unknown }[] };

const callOf = (data: unknown): CallResult =>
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
    usd: 0.01,
  }) as CallResult;

/** A planner that plans one row per outline row it is shown, and a writer whose page names its own row. */
function deckModel() {
  const plans: string[] = [];
  const chatJSON = async (o: Opts) => {
    if (o.messages[0]?.content === planSystem()) {
      const user = String(o.messages[1]?.content ?? "");
      plans.push(user);
      const n = Number(/THE OUTLINE \((\d+) rows/.exec(user)?.[1] ?? 0);
      const plan = {
        cover: "",
        rows: Array.from({ length: n }, (_, i) => ({
          row: i + 1,
          job: `Job ${i + 1}`,
          claim: `Claim ${i + 1}`,
          refs: [],
          example: i % 2 ? "example-bluf" : "example-kpi-band",
          exhibit: "The point in words",
        })),
      };
      return { data: plan, calls: [callOf(plan)] };
    }
    const data = {
      label: "Market",
      title: "The market is growing",
      html: "<p>Private label leads the growth.</p>",
      charts: [],
      facts: [],
    };
    return { data, calls: [callOf(data)] };
  };
  return { model: { chatJSON: chatJSON as never }, plans };
}

function services(model: FileServices["model"]) {
  const made: AgentResult[] = [];
  const s = fakeServices({
    model,
    putFile: async () => undefined,
    addDocument: async (_job, m) => {
      made.push(m);
      return "00000000-0000-4000-8000-0000000000e1";
    },
  });
  return { ...s, made };
}

const offer = async (svc: FileServices, hints: FileHints): Promise<FileOffer> =>
  fileOfferSchema.parse(
    await createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: null,
      format: "pptx",
      request: { what: "a market assessment deck on German coffee pods" },
      hints,
    })
  );

async function make(svc: FileServices, offerId: string) {
  const started = (await startJob(svc, offerId, {
    userId: USER,
    answers: {},
    onlyPartsWithMaterial: false,
  })) as { id: string };
  await vi.waitFor(
    async () => expect((await svc.store.getJob(started.id))!.status).not.toBe("running"),
    { timeout: 30_000, interval: 10 }
  );
  return (await svc.store.getJob(started.id))!;
}

/** The deck as made: its body pages (no cover, no end pages), and the type it was made as (its kit's). */
function deckOf(made: AgentResult[]) {
  const deck = readSimpleDeck(JSON.parse(made[0]!.bytes.toString("utf8")))!;
  const kit = readKit(made[0]!.kit!.bytes, deck.kit!.sha)!;
  return { body: deck.slides.slice(1).filter((s) => !s.end), deckType: kit.deckType };
}

const FIRST: OutlineIn[] = [
  { title: "The German pod market reached €1.9B in 2025", from: {} },
  { title: "Discounters sell far below the leading brand", from: {} },
  { title: "Launch with one discounter first", from: {} },
];
const RESEARCHED: OutlineIn[] = FIRST.map((r, i) => ({ ...r, from: { answers: [i + 1] } }));

describe("3.5.4 · the deck type on the card is the deck's, through research and Make", () => {
  // The code seed publishes Board paper and General (the other kinds are Bench drafts until published there).
  it("the analyst's Change before research holds after it, whatever type research names, and the deck is made as it", async () => {
    const m = deckModel();
    const { svc, made } = services(m.model);
    const first = await offer(svc, { outline: FIRST, firstOutline: true, deckType: "board-paper" });
    expect(first.deckType).toBe("board-paper");
    await saveCard(svc, first.offerId, {
      cardVersion: 0,
      outline: first.outline!.map((r) => ({ id: r.id, title: r.title })),
      deckType: "general",
    });
    // Research's card: Moe names his first type again. The card keeps the analyst's, with no suggestion put to them.
    const next = await offer(svc, { outline: RESEARCHED, deckType: "board-paper" });
    expect(next.deckType).toBe("general");
    expect(next.deckTypeSuggested).toBeUndefined();
    const job = await make(svc, next.offerId);
    expect(job.status).toBe("done");
    expect(deckOf(made).deckType).toBe("general");
  }, 60_000);

  it("Moe's own first type stays through research; his different one is a suggestion on the card, never applied unsaid", async () => {
    const m = deckModel();
    const { svc, made } = services(m.model);
    const first = await offer(svc, { outline: FIRST, firstOutline: true, deckType: "general" });
    expect(first.deckType).toBe("general");
    const next = await offer(svc, { outline: RESEARCHED, deckType: "board-paper" });
    expect(next.deckType).toBe("general");
    expect(next.deckTypeSuggested).toBe("board-paper");
    const job = await make(svc, next.offerId);
    expect(job.status).toBe("done");
    expect(deckOf(made).deckType).toBe("general");
  }, 60_000);
});

describe("3.5.6 · one slide per row, the cover on top; a row removed is a slide fewer", () => {
  it("three rows make the cover and three slides", async () => {
    const m = deckModel();
    const { svc, made } = services(m.model);
    const card = await offer(svc, { outline: RESEARCHED });
    const job = await make(svc, card.offerId);
    expect(job.status).toBe("done");
    expect(deckOf(made).body).toHaveLength(3);
    expect(m.plans[0]).toContain("THE OUTLINE (3 rows");
  }, 60_000);

  it("a row removed on the card: the plan never sees it and the deck has one slide fewer", async () => {
    const m = deckModel();
    const { svc, made } = services(m.model);
    const card = await offer(svc, { outline: RESEARCHED });
    const kept = card.outline!.filter((_, i) => i !== 1);
    await saveCard(svc, card.offerId, {
      cardVersion: 0,
      outline: kept.map((r) => ({ id: r.id, title: r.title })),
    });
    const job = await make(svc, card.offerId);
    expect(job.status).toBe("done");
    expect(deckOf(made).body).toHaveLength(2);
    expect(m.plans[0]).toContain("THE OUTLINE (2 rows");
    expect(m.plans[0]).not.toContain(RESEARCHED[1]!.title);
    expect(m.plans[0]).toContain(RESEARCHED[0]!.title);
    expect(m.plans[0]).toContain(RESEARCHED[2]!.title);
  }, 60_000);
});

describe("3.5.3 · up to 12 rows, every one on the card and in the deck, in the card's order", () => {
  it("a 12-row outline shows all 12 rows on the card, and Make builds 12 slides after the cover, as dragged", async () => {
    const m = deckModel();
    const { svc, made } = services(m.model);
    const rows: OutlineIn[] = Array.from({ length: 12 }, (_, i) => ({
      title: `Finding ${i + 1} on the German pod market`,
      from: { answers: [1 + (i % 3)] },
    }));
    const card = await offer(svc, { outline: rows });
    expect(card.outline).toHaveLength(12);
    // The analyst drags the last row to the top.
    const order = [card.outline![11]!, ...card.outline!.slice(0, 11)];
    await saveCard(svc, card.offerId, {
      cardVersion: 0,
      outline: order.map((r) => ({ id: r.id, title: r.title })),
    });
    const job = await make(svc, card.offerId);
    expect(job.status).toBe("done");
    expect(deckOf(made).body).toHaveLength(12);
    const plan = m.plans[0]!;
    expect(plan).toContain("THE OUTLINE (12 rows");
    // In the outline the planner reads, the dragged row comes first.
    const outline = plan.slice(plan.indexOf("THE OUTLINE ("));
    expect(outline.indexOf("Finding 12 on")).toBeGreaterThan(0);
    expect(outline.indexOf("Finding 12 on")).toBeLessThan(outline.indexOf("Finding 1 on"));
  }, 60_000);
});
