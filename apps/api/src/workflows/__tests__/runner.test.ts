/**
 * The workflow runner, end to end with a mocked model: a two-step workflow, a fan-out workflow, the Gate, resume, the
 * library, checks, and the three things code enforces (the spend cap, Stop, the helper tool allow-list).
 */
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { WorkflowRunState } from "@simplesurface/shared";

type Call = {
  model: string;
  messages: { role: string; content: unknown }[];
  tools?: { function: { name: string } }[];
  lane?: string;
  signal?: AbortSignal;
};
const calls = vi.hoisted(() => [] as Call[]);
const behaviour = vi.hoisted(() => ({
  usd: 0.01,
  /** ms each call takes (it rejects early when its signal aborts). */
  delayMs: 0,
  reply: (c: Call): string => {
    void c;
    return "ok";
  },
  pick: ["market-size"] as string[],
}));

vi.mock("../../moe-next/llm.js", async (orig) => {
  const real = (await orig()) as object;
  const reply = (c: Call, content: string) => ({
    message: { role: "assistant", content },
    finish: "stop",
    host: "together",
    model: c.model,
    ms: 1,
    inTok: 10,
    cachedTok: 0,
    outTok: 10,
    thinkTok: 0,
    usd: behaviour.usd,
  });
  const wait = (signal?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      if (!behaviour.delayMs) return resolve();
      const t = setTimeout(resolve, behaviour.delayMs);
      signal?.addEventListener("abort", () => {
        clearTimeout(t);
        const e = new Error("aborted");
        e.name = "AbortError";
        reject(e);
      });
    });
  return {
    ...real,
    chat: vi.fn(async (c: Call) => {
      calls.push(c);
      if (c.signal?.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
      await wait(c.signal);
      return reply(c, behaviour.reply(c));
    }),
    chatJSON: vi.fn(async (c: Call) => {
      calls.push(c);
      return { data: { skills: behaviour.pick }, calls: [reply(c, "{}")] };
    }),
  };
});

import { runWorkflow } from "../runner.js";
import { checkTarget, registerCheck, __unregisterCheckForTests } from "../catalogue/checks.js";
import {
  EMPTY_SNAPSHOT,
  __clearDeriveMemoForTests,
  setSnapshot,
  withContentScope,
} from "../../moe-content/store.js";
import type { TurnRecord } from "../../moe-next/trace.js";
import "../keys.js";

const sys = (c: Call) => String(c.messages[0]?.content ?? "");

function fakeRecord() {
  const rows: {
    kind: string;
    label: string;
    input?: unknown;
    output?: unknown;
    parentSeq?: number | null;
  }[] = [];
  let seq = 0;
  const rec: TurnRecord = {
    enabled: true,
    spans: false,
    step(kind, label, input, opts) {
      const row = {
        kind,
        label,
        input,
        parentSeq: opts?.parentSeq ?? null,
      } as (typeof rows)[number];
      rows.push(row);
      const s = ++seq;
      return {
        seq: s,
        end: (output?: unknown) => {
          row.output = output;
        },
        fail: (err: unknown) => {
          row.output = { error: (err as Error).message };
        },
      };
    },
    done(kind, label, d) {
      rows.push({ kind, label, input: d?.input, output: d?.output });
      return ++seq;
    },
    finish: async () => {},
  };
  return { rec, rows };
}

const run = (definition: unknown, more: Partial<Parameters<typeof runWorkflow>[0]> = {}) =>
  runWorkflow({
    workflowId: "test",
    definition,
    input: { text: "UK quick-service restaurants" },
    tier: "casual",
    capUsd: 5,
    signal: new AbortController().signal,
    ...more,
  });

const TWO_STEP = {
  title: "Two steps",
  tool: { name: "two_steps", description: "Answers in two steps." },
  input: "question",
  mode: "turn",
  steps: [
    { id: "answer", block: "helper", helper: { brief: "ANSWER HELPER. Answer the question." } },
    { id: "back", block: "handoff", to: "moe", from: "$answer" },
  ],
};

const FANOUT = {
  title: "Fan out",
  tool: { name: "fan_out", description: "Lists angles, then writes each." },
  input: "brief",
  mode: "turn",
  units: { one: "part", many: "parts" },
  steps: [
    {
      id: "plan",
      block: "helper",
      helper: { brief: "PLAN HELPER", output: "list", model: "planner" },
    },
    {
      id: "parts",
      block: "fanout",
      over: "$plan.items",
      with: ["$input.text"],
      concurrency: 2,
      helper: { brief: "PART HELPER", tools: ["search", "read", "calculate", "gather"] },
    },
    { id: "merged", block: "merge", from: "$parts", order_by: "$plan.items" },
    { id: "back", block: "handoff", to: "moe", from: "$merged" },
  ],
};

const listReply = (n: number) =>
  JSON.stringify({ items: Array.from({ length: n }, (_, i) => ({ name: `p${i + 1}` })) });

beforeEach(() => {
  calls.length = 0;
  behaviour.usd = 0.01;
  behaviour.delayMs = 0;
  behaviour.pick = ["market-size"];
  behaviour.reply = (c) =>
    sys(c).includes("PLAN HELPER")
      ? listReply(3)
      : sys(c).includes("PART HELPER")
        ? `Part written for ${/"name": "(p\d+)"/.exec(String(c.messages[1]?.content))?.[1]}`
        : "The answer.";
  setSnapshot(EMPTY_SNAPSHOT);
  __clearDeriveMemoForTests();
});
afterEach(() => {
  __unregisterCheckForTests("citation");
});

describe("a two-step workflow, end to end", () => {
  it("runs the helper, then hands its answer back to Moe", async () => {
    const { rec, rows } = fakeRecord();
    const out = await run(TWO_STEP, { record: rec });
    expect(out.status).toBe("done");
    expect(out.result?.text).toBe("The answer.");
    expect(out.state.steps.answer?.status).toBe("done");
    expect(out.state.spentUsd).toBeCloseTo(0.01);
    // One model call, in the helpers lane, briefed by the step.
    expect(calls).toHaveLength(1);
    expect(calls[0]!.lane).toBe("helpers");
    expect(sys(calls[0]!)).toContain("ANSWER HELPER");
    // A row per step through the record, and the helper's model call mirrored into it as Moe's are.
    expect(rows.filter((r) => r.label.startsWith("wf.")).map((r) => r.label)).toEqual([
      "wf.helper",
      "wf.handoff",
    ]);
    expect(rows.some((r) => !r.label.startsWith("wf."))).toBe(true);
  });

  it("a definition that does not read fails, with the reason (the draft run shows it)", async () => {
    const out = await run({ ...TWO_STEP, steps: [{ id: "x", block: "loop" }] });
    expect(out.status).toBe("failed");
    expect(out.error).toMatch(/does not read/);
    expect(calls).toHaveLength(0);
  });

  it("a wire to a step below fails that step", async () => {
    const out = await run({
      ...TWO_STEP,
      steps: [{ id: "back", block: "handoff", to: "moe", from: "$answer" }, TWO_STEP.steps[0]],
    });
    expect(out.status).toBe("failed");
    expect(out.failedStep).toBe("back");
    expect(out.error).toMatch(/names no step above/);
  });

  it("a gate in a turn fails: a Start card needs a job", async () => {
    const out = await run({
      ...TWO_STEP,
      steps: [
        ...TWO_STEP.steps.slice(0, 1),
        { id: "start", block: "gate", shows: "$answer", items: "$input.text", per_item_cents: 5 },
      ],
    });
    expect(out.status).toBe("failed");
    expect(out.error).toMatch(/needs a job/);
  });
});

describe("fan-out", () => {
  it("runs one helper per item, merges in order, hands back", async () => {
    const out = await run(FANOUT, { input: { text: "EV makers" } });
    expect(out.status).toBe("done");
    const items = out.state.steps.parts!.items!;
    expect(items.map((i) => [i.key, i.status])).toEqual([
      ["p1", "done"],
      ["p2", "done"],
      ["p3", "done"],
    ]);
    const merged = out.state.steps.merged!.output as { items: { key: string }[] };
    expect(merged.items.map((i) => i.key)).toEqual(["p1", "p2", "p3"]);
    expect(out.result?.text).toContain("Part written for p2");
    // The shared context reached every item.
    const parts = calls.filter((c) => sys(c).includes("PART HELPER"));
    expect(parts).toHaveLength(3);
    for (const c of parts) expect(String(c.messages[1]!.content)).toContain("EV makers");
  });

  it("the tool allow-list: a helper never gets a tool off the list, nor one not built", async () => {
    await run(FANOUT);
    const offered = calls
      .filter((c) => sys(c).includes("PART HELPER"))
      .flatMap((c) => (c.tools ?? []).map((t) => t.function.name));
    // deep-research (L3): gather is built and on the list now.
    expect(new Set(offered)).toEqual(new Set(["search", "read", "calculate", "gather"]));
    // make_file, put_in_report, place_on_canvas or a workflow cannot even be written into a definition.
    const out = await run({
      ...FANOUT,
      steps: [{ id: "a", block: "helper", helper: { brief: "x", tools: ["make_file"] } }],
    });
    expect(out.status).toBe("failed");
    expect(out.error).toMatch(/does not read/);
  });

  it("a failed item is a failed row, never a failed job (allSettled)", async () => {
    behaviour.reply = (c) => {
      if (sys(c).includes("PLAN HELPER")) return listReply(3);
      if (String(c.messages[1]?.content).includes('"p2"'))
        throw new Error("the search provider was busy");
      return "fine";
    };
    const out = await run(FANOUT);
    expect(out.status).toBe("done");
    expect(out.state.steps.parts!.items!.map((i) => i.status)).toEqual(["done", "failed", "done"]);
    expect(out.state.steps.parts!.items![1]!.error).toMatch(/busy/);
    expect((out.state.steps.merged!.output as { failed: unknown[] }).failed).toHaveLength(1);
  });

  it("an item past its deadline fails; the others finish", async () => {
    behaviour.delayMs = 50;
    behaviour.reply = (c) => (sys(c).includes("PLAN HELPER") ? listReply(2) : "fine");
    const def = structuredClone(FANOUT);
    (def.steps[1] as Record<string, unknown>).item_deadline_s = 0.02;
    const out = await run(def);
    expect(out.state.steps.parts!.items!.every((i) => i.status === "failed")).toBe(true);
    expect(out.state.steps.parts!.items![0]!.error).toBe("it ran out of time");
    expect(out.status).toBe("failed");
  });
});

describe("what code enforces", () => {
  it("the spend cap: no item starts once the cap is reached, and the run ends capped", async () => {
    behaviour.usd = 0.1;
    behaviour.reply = (c) => (sys(c).includes("PLAN HELPER") ? listReply(6) : "fine");
    const def = structuredClone(FANOUT);
    (def.steps[1] as Record<string, unknown>).concurrency = 1;
    const out = await run(def, { capUsd: 0.35 });
    expect(out.status).toBe("capped");
    const items = out.state.steps.parts!.items!;
    expect(items.filter((i) => i.status === "done").length).toBeLessThanOrEqual(3);
    expect(items.some((i) => i.status === "not_run")).toBe(true);
    // Never more than one call past the cap (the call in flight when it passed).
    expect(out.state.spentUsd).toBeLessThanOrEqual(0.35 + 0.1 + 1e-9);
    expect(out.state.steps.merged).toBeUndefined();
  });

  it("Stop reaches every item in flight, and nothing new starts", async () => {
    behaviour.delayMs = 40;
    behaviour.reply = (c) => (sys(c).includes("PLAN HELPER") ? listReply(6) : "fine");
    const ctl = new AbortController();
    const p = run(FANOUT, { signal: ctl.signal });
    await new Promise((r) => setTimeout(r, 60));
    ctl.abort();
    const out = await p;
    expect(out.status).toBe("stopped");
    const items = out.state.steps.parts!.items!;
    expect(items.some((i) => i.status === "not_run")).toBe(true);
    expect(items.every((i) => i.status !== "failed")).toBe(true);
    const inFlight = calls.filter((c) => sys(c).includes("PART HELPER"));
    expect(inFlight.length).toBeLessThanOrEqual(2);
    for (const c of inFlight) expect(c.signal?.aborted).toBe(true);
  });

  it("resume keeps done items and runs the rest", async () => {
    behaviour.reply = (c) => (sys(c).includes("PLAN HELPER") ? listReply(3) : "fine");
    const first = await run(FANOUT);
    const state = structuredClone(first.state) as WorkflowRunState;
    // As if the server restarted after p1: p2 and p3 never ran.
    state.steps.parts!.items![1] = { key: "p2", status: "not_run", usd: 0, ms: 0 };
    state.steps.parts!.items![2] = { key: "p3", status: "failed", error: "x", usd: 0, ms: 0 };
    state.steps.parts!.status = "stopped";
    delete state.steps.merged;
    delete state.steps.back;
    calls.length = 0;
    const out = await run(FANOUT, { state });
    expect(out.status).toBe("done");
    expect(calls.filter((c) => sys(c).includes("PLAN HELPER"))).toHaveLength(0);
    expect(calls.filter((c) => sys(c).includes("PART HELPER"))).toHaveLength(2);
    expect(out.state.steps.parts!.items!.every((i) => i.status === "done")).toBe(true);
  });

  it("resume refuses a definition that changed under the job", async () => {
    const first = await run(TWO_STEP);
    const out = await run({ ...TWO_STEP, title: "Changed" }, { state: first.state });
    expect(out.status).toBe("failed");
    expect(out.error).toMatch(/changed/);
  });
});

describe("the Gate (job mode)", () => {
  const JOB = {
    ...FANOUT,
    mode: "job",
    steps: [
      FANOUT.steps[0],
      {
        id: "start",
        block: "gate",
        shows: "$plan",
        items: "$plan.items",
        per_item_cents: 20,
        seconds_per_item: 30,
      },
      ...FANOUT.steps.slice(1),
    ],
  };

  it("phase offer stops at the card; phase run goes on from it", async () => {
    const offer = await run(JOB);
    expect(offer.status).toBe("waiting");
    expect(offer.state.offer).toMatchObject({
      items: 3,
      estimateUsd: 0.6,
      capUsd: 0.9,
      seconds: 90,
      signOff: false,
    });
    expect(calls.filter((c) => sys(c).includes("PART HELPER"))).toHaveLength(0);
    const again = await run(JOB, { state: offer.state, phase: "offer" });
    expect(again.status).toBe("waiting");
    const done = await run(JOB, { state: offer.state, phase: "run" });
    expect(done.status).toBe("done");
    expect(done.state.steps.start!.status).toBe("done");
    expect(calls.filter((c) => sys(c).includes("PLAN HELPER"))).toHaveLength(1);
  });

  it("asks to sign off above the threshold (a bench setting) or the tier's item count", async () => {
    const big = await run({
      ...JOB,
      steps: JOB.steps.map((s) => (s.id === "start" ? { ...s, per_item_cents: 200 } : s)),
    });
    expect(big.state.offer?.signOff).toBe(true);
    const lower = await withContentScope(
      {
        snap: EMPTY_SNAPSHOT,
        drafts: new Map([["setting:wf.casual.max_items", 2]]),
        draftOf: "admin",
      },
      () => run(JOB)
    );
    expect(lower.state.offer?.signOff).toBe(true);
  });
});

describe("checks", () => {
  it("flag marks and keeps; gate holds back a failing item", async () => {
    registerCheck({
      id: "citation",
      accepts: "any",
      run: async (item) => ({
        flags: [
          {
            check: "citation",
            ok: !String(item.value).includes("p2"),
            text: "a figure is not in its passage",
            counts: { numbers: 2 },
          },
        ],
      }),
    });
    behaviour.reply = (c) =>
      sys(c).includes("PLAN HELPER")
        ? listReply(3)
        : `about ${/"name": "(p\d+)"/.exec(String(c.messages[1]?.content))?.[1]}`;
    const withCheck = (mode: "flag" | "gate") => ({
      ...FANOUT,
      steps: [
        ...FANOUT.steps.slice(0, 2),
        { id: "cite", block: "check", check: "citation", on: "$parts", mode },
        {
          id: "merged",
          block: "merge",
          from: "$cite",
          order_by: "$plan.items",
          totals: ["numbers"],
        },
        FANOUT.steps[3],
      ],
    });
    const flagged = await run(withCheck("flag"));
    const m1 = flagged.state.steps.merged!.output as {
      items: unknown[];
      totals: Record<string, number>;
    };
    expect(m1.items).toHaveLength(3);
    expect(m1.totals).toEqual({ numbers: 6 });
    const gated = await run(withCheck("gate"));
    const m2 = gated.state.steps.merged!.output as {
      items: { key: string }[];
      failed: { why: string }[];
    };
    expect(m2.items.map((i) => i.key)).toEqual(["p1", "p3"]);
    expect(m2.failed[0]!.why).toMatch(/held back/);
  });

  it("a check with no implementation fails its step with a plain reason", async () => {
    // deep-research (L3) registers number_grade when the runner loads: take it out for this test, then put it back.
    const real = checkTarget("number_grade");
    __unregisterCheckForTests("number_grade");
    onTestFinished(() => {
      if (real) registerCheck(real);
    });
    const out = await run({
      ...TWO_STEP,
      steps: [
        TWO_STEP.steps[0],
        { id: "grade", block: "check", check: "number_grade", on: "$answer" },
      ],
    });
    expect(out.status).toBe("failed");
    expect(out.error).toMatch(/not available/);
  });
});

describe("the skill library", () => {
  const lib = (entries: Record<string, unknown>) =>
    new Map(Object.entries(entries).map(([k, v]) => [`library:${k}`, v]));
  const scoped = <T>(drafts: Map<string, unknown>, fn: () => Promise<T>) =>
    withContentScope({ snap: EMPTY_SNAPSHOT, drafts, draftOf: "admin" }, fn);
  const ENTRIES = {
    "market-size": {
      when: "Sizing a market",
      body: "SIZE BODY: triangulate top-down and bottom-up.",
      tags: ["market"],
    },
    regulation: { when: "Mapping regulation", body: "REG BODY", tags: ["law"] },
  };

  it("a skill added on the bench (a draft, no code) loads into a helper that names it", async () => {
    const def = {
      ...TWO_STEP,
      steps: [
        {
          id: "answer",
          block: "helper",
          helper: { brief: "ANSWER HELPER", skills: ["market-size"] },
        },
        TWO_STEP.steps[1],
      ],
    };
    const out = await scoped(lib(ENTRIES), () => run(def));
    expect(out.status).toBe("done");
    expect(sys(calls[0]!)).toContain("SIZE BODY");
    expect(sys(calls[0]!)).not.toContain("REG BODY");
    expect(out.state.steps.answer!.skills).toEqual(["market-size"]);
  });

  it("the model picks from the when-lines only; the bodies load after; the pick is recorded", async () => {
    const { rec, rows } = fakeRecord();
    const def = {
      ...TWO_STEP,
      steps: [
        {
          id: "answer",
          block: "helper",
          helper: { brief: "ANSWER HELPER", skills: { pick: "model" } },
        },
        TWO_STEP.steps[1],
      ],
    };
    const out = await scoped(lib(ENTRIES), () => run(def, { record: rec }));
    expect(out.status).toBe("done");
    const picker = calls[0]!;
    const shown = JSON.stringify(picker.messages);
    expect(shown).toContain("Sizing a market");
    expect(shown).not.toContain("SIZE BODY");
    expect(sys(calls[1]!)).toContain("SIZE BODY");
    const pickRow = rows.find((r) => r.label === "wf.skills")!;
    expect(pickRow.output).toEqual({ picked: ["market-size"] });
    // The picker's call is metered with the helper's.
    expect(out.state.spentUsd).toBeCloseTo(0.02);
  });

  it("a fixed skill that is not in the library fails the step, naming it", async () => {
    const def = {
      ...TWO_STEP,
      steps: [
        { id: "answer", block: "helper", helper: { brief: "x", skills: ["nope"] } },
        TWO_STEP.steps[1],
      ],
    };
    const out = await scoped(lib(ENTRIES), () => run(def));
    expect(out.status).toBe("failed");
    expect(out.error).toMatch(/not in the library: nope/);
  });
});
