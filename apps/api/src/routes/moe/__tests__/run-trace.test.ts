/**
 * The Moe bench's turn record through the chat shell (stub DB, scripted turn, in-memory store): with MOE_TRACE=1 a turn
 * leaves its steps in order and ends with `done`; with the flag off it leaves nothing; and a store that never answers
 * cannot hold up the stream.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  collectSse,
  createHarness,
  newSessionId,
  type Harness,
} from "../../../test-utils/inject-sse.js";
import { fakeTurn, type TurnInput } from "../../../test-utils/fake-turn.js";
import type { ChatVoice } from "../../../moe-next/voice.js";
import type { runAgentTurn } from "../../../moe-next/run.js";
import { memoryTraceStore, type TraceRow, type TraceStore } from "../../../moe-next/trace.js";
import { workspaces } from "../../../db/schema.js";
import { EMPTY_SNAPSHOT, registeredDefaults, setSnapshot } from "../../../moe-content/store.js";
import { TURN_BOX_LABEL, TURN_BOX_SEQ, type TurnBox } from "@simplesurface/shared";

const quiet = {
  start: async () => ({
    ack: { text: "Looking at EV share.", voiced: true },
    voiced: true,
    call: null,
  }),
  round: async () => ({ line: null, call: null }),
  answer: async () => ({ text: null, call: null }),
} as unknown as Partial<ChatVoice>;

const ANSWER = "Viessmann and Vaillant lead the German market [S1.1].";

async function run(
  harness: Harness,
  prompt = "What was EV market share in 2024?",
  extra: { bench?: boolean } = {}
) {
  return collectSse(
    harness.injectSseStream(`/workspaces/${harness.fixtures.workspaceId}/moe/run`, {
      sessionId: newSessionId(),
      prompt,
      ...extra,
    })
  );
}

/** The turn record's rows in order; the turn box (seq 0, H6) is kept beside the record, for every turn. */
const sorted = (rows: TraceRow[]) =>
  [...rows].filter((r) => r.seq !== TURN_BOX_SEQ).sort((a, b) => a.seq - b.seq);
/** The record's rows a store was handed, the turn box left out. */
const recordRows = (insert: { mock: { calls: unknown[][] } }) =>
  insert.mock.calls.flatMap((c) => c[0] as TraceRow[]).filter((r) => r.seq !== TURN_BOX_SEQ);
/** The turn boxes a store was handed. */
const boxRows = (rows: TraceRow[]) => rows.filter((r) => r.seq === TURN_BOX_SEQ);

describe("Moe run — the turn record", () => {
  const harnesses: Harness[] = [];
  afterAll(async () => {
    for (const h of harnesses) await h.close();
  });
  beforeEach(() => {
    vi.stubEnv("MOE_TRACE", "1");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function setup(
    o: {
      store?: TraceStore;
      runTurn?: typeof runAgentTurn;
      voice?: Partial<ChatVoice>;
    } = {}
  ) {
    const store = memoryTraceStore();
    const harness = await createHarness({
      orchestrator: {
        runTurn: o.runTurn ?? fakeTurn({ rounds: 2 }),
        traceStore: o.store ?? store,
        voice: { ...quiet, ...o.voice },
      },
    });
    harnesses.push(harness);
    return { harness, store };
  }

  it("leaves the turn's steps in order and ends with a done row", async () => {
    const { harness, store } = await setup();
    const events = await run(harness);
    expect(events.at(-1)?.type).toBe("run:completed");
    const roundId = events[0]!.roundId as string;
    await vi.waitFor(() => expect(store.rows.some((r) => r.kind === "done")).toBe(true), {
      timeout: 3_000,
    });

    const rows = sorted(store.rows);
    expect(new Set(rows.map((r) => r.roundId))).toEqual(new Set([roundId]));
    expect(rows.map((r) => r.seq)).toEqual(rows.map((_, i) => i + 1));
    const kinds = rows.map((r) => r.kind);
    const inOrder = (want: string[]) => {
      let at = -1;
      for (const k of want) {
        at = kinds.indexOf(k as never, at + 1);
        expect(at, `${k} after ${want.slice(0, want.indexOf(k)).join(", ")}`).toBeGreaterThan(-1);
      }
    };
    inOrder(["gate", "plan", "model", "note", "search", "write", "source", "note", "done"]);
    expect(kinds.at(-1)).toBe("done");
    expect(kinds.filter((k) => k === "done")).toHaveLength(1);

    const gate = rows.find((r) => r.kind === "gate")!;
    expect(gate.input).toMatchObject({ ask: "What was EV market share in 2024?" });
    expect(rows.find((r) => r.kind === "plan")!.output).toMatchObject({ depth: "standard" });
    // The turn's paid steps, once each: a model row for the model call, a spend row for the search's cost.
    expect(rows.find((r) => r.kind === "model")).toMatchObject({
      label: "research",
      model: "DeepSeek V4 Pro",
      usd: 0.004,
    });
    expect(rows.find((r) => r.kind === "spend")).toMatchObject({
      label: "search cost",
      usd: 0.007,
    });
    // An activity points at its round's note.
    const round1 = rows.find((r) => r.label === "round 1")!;
    const search = rows.find((r) => r.kind === "search")!;
    expect(search.parentSeq).toBe(round1.seq);
    expect(search.input).toEqual({ query: "EV market share" });
    expect(search.output).toMatchObject({ count: 1 });
    expect(rows.find((r) => r.kind === "write")!.output).toMatchObject({
      text: "BEVs reached 18% of new-car sales in 2024 [S1.1].",
    });
    expect(rows.find((r) => r.kind === "source")!.output).toMatchObject({ n: 1 });
    expect(rows.find((r) => r.label === "persisted")).toBeTruthy();
    expect(rows.find((r) => r.kind === "ack")!.output).toMatchObject({
      text: "Looking at EV share.",
    });
    expect(rows.at(-1)!.output).toMatchObject({ ok: true, stopReason: "end_turn" });
  });

  it("a normal app turn (no bench, no drafts) still answers, and its done row says the content keys it read (B4)", async () => {
    const { harness, store } = await setup();
    const events = await run(harness);
    expect(events.at(-1)?.type).toBe("run:completed");
    await vi.waitFor(() => expect(store.rows.some((r) => r.kind === "done")).toBe(true), {
      timeout: 3_000,
    });
    const rows = sorted(store.rows);
    // The gate says live content, nothing asked of drafts.
    const gate = rows.find((r) => r.kind === "gate")!.input as { content: Record<string, unknown> };
    expect(gate.content).toMatchObject({ draft: false });
    expect(gate.content.askedDraft).toBeUndefined();
    const done = rows.at(-1)!.output as { ok: boolean; content?: { read?: unknown } };
    expect(done.ok).toBe(true);
    const read = done.content?.read as string[];
    // The keys the turn really read: sorted, each once, each a key the store knows, the research model among them.
    expect(Array.isArray(read)).toBe(true);
    expect(read).toEqual([...new Set(read)].sort());
    const known = new Set(registeredDefaults().keys());
    expect(read.filter((k) => !known.has(k) && !/^(workflow|library):/.test(k))).toEqual([]);
    expect(read.some((k) => k.startsWith("model:research."))).toBe(true);
  });

  it("a turn sent as a draft turn outside a bench workspace runs live, and its gate row says the drafts were asked for", async () => {
    const { harness, store } = await setup();
    const events = await collectSse(
      harness.injectSseStream(`/workspaces/${harness.fixtures.workspaceId}/moe/run`, {
        sessionId: newSessionId(),
        prompt: "What was EV market share in 2024?",
        bench: true,
        content: "draft",
        workspaceId: harness.fixtures.workspaceId,
      })
    );
    expect(events.at(-1)?.type).toBe("run:completed");
    await vi.waitFor(() => expect(store.rows.some((r) => r.kind === "done")).toBe(true), {
      timeout: 3_000,
    });
    const gate = store.rows.find((r) => r.kind === "gate")!.input as {
      content: Record<string, unknown>;
    };
    expect(gate.content).toMatchObject({ draft: false, askedDraft: true });
  });

  it("records make_file's call: the arguments, the exact text handed back and the check (no word-pattern refusal, C4b)", async () => {
    const answer = fakeTurn({ answer: ANSWER });
    const results: string[] = [];
    const runTurn = (async (input: TurnInput) => {
      const res = await input.makeFile?.({ format: "pptx", slides: 4 });
      if (res) results.push(res.text);
      return answer(input);
    }) as typeof runAgentTurn;
    const { harness, store } = await setup({ runTurn });
    await run(harness, "What was EV market share in 2024?");
    await vi.waitFor(() => expect(store.rows.some((r) => r.kind === "done")).toBe(true), {
      timeout: 3_000,
    });
    expect(results).toHaveLength(1);
    expect(results[0]).toMatch(/^No offer: slides need their outline/);
    const row = store.rows.find((r) => r.kind === "file" && r.label === "make_file")!;
    expect(row.input).toMatchObject({
      format: "pptx",
      slides: 4,
      toolArgs: { format: "pptx", slides: 4 },
    });
    expect(row.output).toMatchObject({
      offered: false,
      offerId: null,
      toolResult: results[0],
      decision: { guard: "make_file", verdict: "pass" },
    });
  });

  it("writes an error row, then done with ok:false, when the turn fails", async () => {
    const { harness, store } = await setup({
      runTurn: fakeTurn({ error: new Error("the host fell over") }),
    });
    const events = await run(harness);
    expect(events.at(-1)?.type).toBe("run:errored");
    await vi.waitFor(() => expect(store.rows.some((r) => r.kind === "done")).toBe(true), {
      timeout: 3_000,
    });
    const rows = sorted(store.rows);
    expect(rows.map((r) => r.kind).slice(-2)).toEqual(["error", "done"]);
    expect(rows.find((r) => r.kind === "error")!.output).toMatchObject({
      message: "the host fell over",
    });
    expect(rows.at(-1)!.output).toMatchObject({ ok: false, error: "the host fell over" });
  });

  it("does not hold the stream up when the store never answers", async () => {
    const never: TraceStore = { insert: () => new Promise(() => {}) };
    const { harness } = await setup({ store: never });
    const events = await run(harness);
    expect(events.at(-1)?.type).toBe("run:completed");
  });
});

describe("Moe run — the turn record, flag off", () => {
  let harness: Harness;
  afterAll(async () => {
    await harness?.close();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("writes no record rows; only the turn box, kept for every turn (H6)", async () => {
    vi.stubEnv("MOE_TRACE", "");
    const insert = vi.fn(async () => {});
    harness = await createHarness({
      orchestrator: { runTurn: fakeTurn(), traceStore: { insert }, voice: quiet },
    });
    const events = await run(harness);
    expect(events.at(-1)?.type).toBe("run:completed");
    await new Promise((r) => setTimeout(r, 400));
    expect(recordRows(insert)).toEqual([]);
    const all = insert.mock.calls.flatMap((c) => (c as unknown[])[0] as TraceRow[]);
    expect(all.map((r) => [r.seq, r.kind, r.label])).toEqual([
      [TURN_BOX_SEQ, "note", TURN_BOX_LABEL],
    ]);
  });
});

/**
 * The decision by service, request and workspace (Joshua, 19 Oct 2026: "Preview on; live bench-only"): on the live-named
 * service the record is written only for a turn whose request says `bench: true` in a workspace named "bench …", and
 * the handler reads the name only for such a request, there and nowhere else. The harness's stub DB answers a name
 * lookup with a fixed name; `workspaceNamed` swaps it for the test's.
 */
describe("Moe run — the turn record by service and workspace name", () => {
  const LIVE = "blitz-v3-api-staging";
  const harnesses: Harness[] = [];
  afterAll(async () => {
    for (const h of harnesses) await h.close();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /** Answers the handler's read of the workspace's name with `name` (or a failure), and counts the reads. */
  function workspaceNamed(harness: Harness, name: string | Error) {
    const db = harness.fastify.db as unknown as {
      select: (shape?: Record<string, unknown>) => { from: (t: unknown) => unknown };
    };
    const original = db.select.bind(db);
    const reads = { n: 0 };
    db.select = (shape) => {
      const chain = original(shape);
      if (!shape || Object.keys(shape).join() !== "name") return chain;
      return {
        from: (table: unknown) => {
          if (table !== workspaces) return chain.from(table);
          reads.n++;
          const rows = name instanceof Error ? Promise.reject(name) : Promise.resolve([{ name }]);
          rows.catch(() => {});
          const link: Record<string, unknown> = {
            where: () => link,
            limit: () => rows,
            then: (ok: (r: unknown) => unknown, bad?: (e: unknown) => unknown) =>
              rows.then(ok, bad),
          };
          return link;
        },
      };
    };
    return reads;
  }

  /**
   * Answers the platform-admin read (lib/admin/require-platform-admin.ts isPlatformAdmin: `{ role, isAdmin }` from
   * users) with `admin`, and counts the reads. The harness's stub user is an "owner", never an admin, by default.
   */
  function platformAdmin(harness: Harness, admin: boolean) {
    const db = harness.fastify.adminDb as unknown as {
      select: (shape?: Record<string, unknown>) => unknown;
    };
    const original = db.select.bind(db);
    const reads = { n: 0 };
    db.select = (shape) => {
      if (!shape || Object.keys(shape).sort().join() !== "isAdmin,role") return original(shape);
      reads.n++;
      const rows = Promise.resolve([{ role: admin ? "admin" : "owner", isAdmin: admin }]);
      const link: Record<string, unknown> = {
        from: () => link,
        where: () => link,
        limit: () => rows,
        then: (ok: (r: unknown) => unknown, bad?: (e: unknown) => unknown) => rows.then(ok, bad),
      };
      return link;
    };
    return reads;
  }

  async function setup(service: string, name: string | Error, o: { admin?: boolean } = {}) {
    vi.stubEnv("MOE_TRACE", "1");
    vi.stubEnv("K_SERVICE", service);
    const store = memoryTraceStore();
    const insert = vi.spyOn(store, "insert");
    const harness = await createHarness({
      orchestrator: { runTurn: fakeTurn({ rounds: 1 }), traceStore: store, voice: quiet },
    });
    harnesses.push(harness);
    const adminReads = platformAdmin(harness, o.admin ?? true);
    return { harness, store, insert, reads: workspaceNamed(harness, name), adminReads };
  }

  const LIVE_BENCH = { bench: true };
  const recorded = (store: { rows: TraceRow[] }) =>
    vi.waitFor(() => expect(store.rows.some((r) => r.kind === "done")).toBe(true), {
      timeout: 3_000,
    });

  it("records a bench turn (flag set) in a bench workspace on the live-named service, reading the name once", async () => {
    const { harness, store, reads } = await setup(LIVE, "bench 21:00");
    const events = await run(harness, undefined, LIVE_BENCH);
    expect(events.at(-1)?.type).toBe("run:completed");
    await recorded(store);
    expect(reads.n).toBe(1);
    expect(store.rows.find((r) => r.kind === "gate")).toBeTruthy();
    expect(new Set(store.rows.map((r) => r.workspaceId))).toEqual(
      new Set([harness.fixtures.workspaceId])
    );
  });

  it("records nothing and reads no name for a non-admin's turn with the flag in a bench workspace on the live-named service", async () => {
    const { harness, insert, reads, adminReads } = await setup(LIVE, "bench mine", {
      admin: false,
    });
    const events = await run(harness, undefined, LIVE_BENCH);
    expect(events.at(-1)?.type).toBe("run:completed");
    await new Promise((r) => setTimeout(r, 400));
    // The admin check ran (the auth plugin reads the same columns too, so the count is not exact).
    expect(adminReads.n).toBeGreaterThan(0);
    expect(reads.n).toBe(0);
    expect(recordRows(insert)).toEqual([]);
  });

  it("records nothing and reads no name for a turn without the flag, even in a bench workspace on the live-named service", async () => {
    const { harness, insert, reads } = await setup(LIVE, "bench 21:00");
    const events = await run(harness);
    expect(events.at(-1)?.type).toBe("run:completed");
    await new Promise((r) => setTimeout(r, 400));
    expect(reads.n).toBe(0);
    expect(recordRows(insert)).toEqual([]);
    // `bench: false` is the same as absent.
    const off = await run(harness, undefined, { bench: false });
    expect(off.at(-1)?.type).toBe("run:completed");
    await new Promise((r) => setTimeout(r, 400));
    expect(reads.n).toBe(0);
    expect(recordRows(insert)).toEqual([]);
  });

  it("records nothing for a plain workspace on the live-named service even when the request sends the flag, and the turn completes", async () => {
    const { harness, insert, reads } = await setup(LIVE, "Client notes");
    const events = await run(harness, undefined, LIVE_BENCH);
    expect(events.at(-1)?.type).toBe("run:completed");
    await new Promise((r) => setTimeout(r, 400));
    expect(reads.n).toBe(1);
    expect(recordRows(insert)).toEqual([]);
  });

  it("records nothing, and the turn still completes, when the name cannot be read", async () => {
    const { harness, insert } = await setup(LIVE, new Error("db blip"));
    const events = await run(harness, undefined, LIVE_BENCH);
    expect(events.at(-1)?.type).toBe("run:completed");
    await new Promise((r) => setTimeout(r, 400));
    expect(recordRows(insert)).toEqual([]);
  });

  it("keeps a plain workspace's turn box on the live-named service: the content, the snapshot, the ledger (H6)", async () => {
    const { harness, store } = await setup(LIVE, "Client notes");
    const events = await run(harness, "What was EV market share in 2024?");
    expect(events.at(-1)?.type).toBe("run:completed");
    await vi.waitFor(() => expect(boxRows(store.rows)).toHaveLength(1), { timeout: 3_000 });
    const row = boxRows(store.rows)[0]!;
    expect(row).toMatchObject({ kind: "note", label: TURN_BOX_LABEL, roundId: events[0]!.roundId });
    const box = (row.output as { box: TurnBox }).box;
    expect(box.v).toBe(1);
    expect(typeof box.content.version).toBe("number");
    expect(box.ask).toBe("What was EV market share in 2024?");
    expect(box.did.ended).toBe("answered");
    const reach = box.knew!.texts.find((t) => t.id === "reach")!;
    expect(reach.key).toBe("prompt:agent.MOE_REACH");
    expect(reach.fills.some((f) => f.key === "prompt:reach.TOOL.search")).toBe(true);
    expect(box.knew!.situation.workspace.id).toBe(harness.fixtures.workspaceId);
    expect(Buffer.byteLength(JSON.stringify(box))).toBeLessThanOrEqual(96 * 1024);
  });

  it("keeps no box on the live-named service while setting:trace.turn_box_live is 0, and still keeps one elsewhere", async () => {
    setSnapshot({
      version: 2,
      values: new Map<string, unknown>([["setting:trace.turn_box_live", 0]]),
      hashes: new Map<string, string>(),
    });
    try {
      const { harness, insert } = await setup(LIVE, "Client notes");
      const events = await run(harness);
      expect(events.at(-1)?.type).toBe("run:completed");
      await new Promise((r) => setTimeout(r, 400));
      expect(insert).not.toHaveBeenCalled();
      const preview = await setup("blitz-v3-api-preview", "Client notes");
      await run(preview.harness);
      await vi.waitFor(() => expect(boxRows(preview.store.rows)).toHaveLength(1), {
        timeout: 3_000,
      });
    } finally {
      setSnapshot(EMPTY_SNAPSHOT);
    }
  });

  it("on a preview service records any workspace, with or without the flag, and reads no name", async () => {
    const { harness, store, reads } = await setup("blitz-v3-api-preview", "Client notes");
    const events = await run(harness);
    expect(events.at(-1)?.type).toBe("run:completed");
    await recorded(store);
    const flagged = await run(harness, undefined, LIVE_BENCH);
    expect(flagged.at(-1)?.type).toBe("run:completed");
    const rounds = new Set<string>();
    await vi.waitFor(
      () => {
        for (const r of store.rows) if (r.kind === "done") rounds.add(r.roundId);
        expect(rounds.size).toBe(2);
      },
      { timeout: 3_000 }
    );
    expect(reads.n).toBe(0);
  });
});
