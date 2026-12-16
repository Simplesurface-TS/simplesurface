/**
 * The figure check after Make, through the job runner (fake models, the chat's own answers and sources; no database, no
 * paid call). A deck whose cited figures are all in their sources' stored text says nothing new: its result line is as
 * it was. A deck whose cited source has no stored text says so on the result line, slide by slide, and the job's record
 * counts what the check read, so the rate can be measured. The deck itself is never changed by the check.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fileJobSchema, type FileJob } from "@simplesurface/shared";
import { createOffer, readJob, startJob, type FileServices } from "../../lib/file-jobs.js";
import { EMPTY_SNAPSHOT, setSnapshot, type Snapshot } from "../../moe-content/store.js";
import { planSystem } from "../../simpleslides/plan.js";
import type { CallResult } from "../../moe-next/llm.js";
import type { OutlineIn } from "../deck-material.js";
import type { AgentResult } from "../types.js";
import { DECK_CHAT, DECK_SOURCES, fakeServices, THREAD, USER, WS } from "./helpers.js";

const OUTLINE: OutlineIn[] = [
  { title: "The German pod market reached €1.9B in 2025", from: { answers: [1] } },
  { title: "Discounters sell far below the leading brand", from: { answers: [2] } },
];

afterEach(() => setSnapshot(EMPTY_SNAPSHOT));

/** simpleslides on, its editor off: the writer's calls alone. */
function switchOn() {
  const on: [string, unknown][] = [
    ["setting:slides.simpleslides", 1],
    ["setting:slides.edit.casual", 0],
    ["setting:slides.edit.serious", 0],
  ];
  const snap: Snapshot = {
    version: 99,
    values: new Map<string, unknown>(on),
    hashes: new Map(on.map(([k, v]) => [k, String(v)])),
  };
  setSnapshot(snap);
}

type Opts = { messages: { role: string; content: unknown }[] };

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

/** A plan that passes, then a page per row placing the first figure its facts show, as a token. */
const model = {
  chatJSON: (async (o: Opts) => {
    if (o.messages[0]?.content === planSystem()) {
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
    const user = String(o.messages.find((m) => m.role === "user")?.content ?? "");
    const ref = /\[([A-Za-z]\d+:n\d+)\]/.exec(user)?.[1];
    const data = {
      label: "Market",
      title: "The market is growing",
      html: `<div class="ss-grid-2"><div class="ss-tile ss-accent"><div class="ss-tile-value">{${ref}}</div><div class="ss-tile-label">In 2025</div></div><p>Private label leads the growth.</p></div><div style="height:340px"></div>`,
      charts: [],
      facts: [],
    };
    return { data, calls: [callOf(data)] };
  }) as never,
};

async function made(sessionSources = DECK_SOURCES) {
  switchOn();
  const results: AgentResult[] = [];
  const { svc } = fakeServices({
    model,
    putFile: async () => {},
    addDocument: async (_job, m) => {
      results.push(m);
      return "00000000-0000-4000-8000-0000000000e1";
    },
    deckSources: async () => ({ messages: DECK_CHAT, sessionSources, report: null }),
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
  const id = (job as FileJob).id;
  await vi.waitFor(async () => expect((await svc.store.getJob(id))!.status).not.toBe("running"), {
    timeout: 30_000,
    interval: 10,
  });
  const done = fileJobSchema.parse(await readJob(svc as FileServices, id));
  expect(done.status).toBe("done");
  return { done, result: results[0]! };
}

const record = (r: AgentResult) =>
  (r.outcome as { figureCheck: Record<string, unknown> }).figureCheck;

describe("the figure check after Make", () => {
  it("every cited figure in its source's stored text: nothing new is said, and the record counts them", async () => {
    const { done, result } = await made();
    expect(done.resultLine).toBe("3 slides + 1 source page made.");
    expect(record(result)).toMatchObject({ absent: 0, year: 0, quoted: 0, no_text: 0 });
    expect(record(result).checked).toBeGreaterThan(0);
    expect(record(result).held).toBe(record(result).checked);
  });

  it("a cited source with no stored text: the result line names the slide and the figure; the deck is made as before", async () => {
    const bare = DECK_SOURCES.map((s) =>
      s.sourceId === "s1" ? { ...s, bodyText: null, readStatus: null } : s
    );
    const before = await made();
    const { done, result } = await made(bare);
    expect(done.resultLine).toMatch(
      /^3 slides \+ 1 source page made\. Slide 2: .+ couldn't be checked; no text is stored for its source \(.+\)\.$/
    );
    expect(record(result).no_text).toBeGreaterThan(0);
    // The check only reads: the same pages are drawn either way.
    expect(result.bytes.toString().length).toBe(before.result.bytes.toString().length);
  });
});
