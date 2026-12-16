/**
 * Workflow jobs: the Start card, Start, Stop, "Start the rest", a restart, the limits and the billing rule (CEO,
 * 22 Oct): a job charges everything it metered up to its stop, failure or end, at cost + margin, never above its cap,
 * and its line says what was charged.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Call = { messages: { role: string; content: unknown }[]; model: string; signal?: AbortSignal };
const behaviour = vi.hoisted(() => ({
  usd: 0.1,
  delayMs: 0,
  items: 4,
  failOn: null as string | null,
}));

vi.mock("../../moe-next/llm.js", async (orig) => {
  const real = (await orig()) as object;
  const reply = (c: Call, content: string) => ({
    message: { role: "assistant", content },
    finish: "stop",
    host: "together",
    model: c.model,
    ms: 1,
    inTok: 1,
    cachedTok: 0,
    outTok: 1,
    thinkTok: 0,
    usd: behaviour.usd,
  });
  return {
    ...real,
    chat: vi.fn(async (c: Call) => {
      const sys = String(c.messages[0]?.content ?? "");
      const user = String(c.messages[1]?.content ?? "");
      if (behaviour.delayMs)
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, behaviour.delayMs);
          c.signal?.addEventListener("abort", () => {
            clearTimeout(t);
            reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
          });
        });
      if (sys.includes("PLAN"))
        return reply(
          c,
          JSON.stringify({
            items: Array.from({ length: behaviour.items }, (_, i) => ({ name: `s${i + 1}` })),
          })
        );
      if (behaviour.failOn && user.includes(`"${behaviour.failOn}"`))
        throw new Error("the search provider was busy");
      return reply(c, "a section");
    }),
    chatJSON: vi.fn(async () => ({ data: {}, calls: [] })),
  };
});

import { runWorkflow } from "../runner.js";
import {
  endedLine,
  memoryWorkflowJobStore,
  meteredUsd,
  offerWorkflowJob,
  readWorkflowJob,
  startWorkflowJob,
  stopWorkflowJob,
  type WorkflowJobServices,
} from "../jobs.js";
import "../keys.js";
import { EMPTY_SNAPSHOT, currentScope, withContentScope } from "../../moe-content/store.js";

const JOB = {
  title: "Deep one",
  tool: { name: "deep_one", description: "x" },
  input: "brief",
  mode: "job",
  units: { one: "section", many: "sections" },
  steps: [
    { id: "plan", block: "helper", helper: { brief: "PLAN", output: "list" } },
    { id: "start", block: "gate", shows: "$plan", items: "$plan.items", per_item_cents: 20 },
    {
      id: "parts",
      block: "fanout",
      over: "$plan.items",
      concurrency: 1,
      helper: { brief: "PART" },
    },
    { id: "merged", block: "merge", from: "$parts" },
    { id: "back", block: "handoff", to: "moe", from: "$merged" },
  ],
};
const PLACE = { userId: "u1", workspaceId: "w1", threadId: "t1" };

function services(store = memoryWorkflowJobStore()) {
  const settled: { session: number; usd: number }[] = [];
  const svc: WorkflowJobServices = {
    store,
    gate: vi.fn(async () => ({ ok: true as const })),
    settle: vi.fn(async (job, usd) => {
      settled.push({ session: job.session, usd });
      return { chargedUsd: Math.round(usd * 1.2 * 1e6) / 1e6, charged: true };
    }),
    // The same margin settle charges at.
    price: vi.fn(async (usd: number) => Math.round(usd * 1.2 * 1e6) / 1e6),
    place: () => PLACE,
    log: { info: () => {}, warn: () => {}, error: () => {} },
    now: () => new Date(),
    heartbeatMs: 10,
  };
  return { svc, store, settled };
}

async function offered(store = memoryWorkflowJobStore(), orgId: string | null = null) {
  const outcome = await runWorkflow({
    workflowId: "deep-one",
    definition: JOB,
    input: { text: "EVs" },
    tier: "casual",
    phase: "offer",
    capUsd: 1,
    signal: new AbortController().signal,
  });
  expect(outcome.status).toBe("waiting");
  return offerWorkflowJob(store, {
    place: { ...PLACE, orgId },
    workflowId: "deep-one",
    definition: JOB,
    title: JOB.title,
    units: JOB.units,
    input: { text: "EVs" },
    tier: "casual",
    outcome,
  });
}

beforeEach(() => {
  behaviour.usd = 0.1;
  behaviour.delayMs = 0;
  behaviour.items = 4;
  behaviour.failOn = null;
});

describe("the Start card", () => {
  it("holds the steps above the Gate, the estimate and the cap; nothing past it has run", async () => {
    const job = await offered();
    expect(job.status).toBe("offered");
    expect(job.estimateUsd).toBeCloseTo(0.8);
    expect(job.capUsd).toBeCloseTo(1.2);
    expect(job.state.steps.plan?.status).toBe("done");
    expect(job.state.steps.parts).toBeUndefined();
  });
});

describe("a job that finishes", () => {
  it("charges what it metered once, at cost + margin, and says so", async () => {
    const { svc, store, settled } = services();
    const job = await offered(store);
    const out = await startWorkflowJob(svc, job.id, { by: "u1" });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    await out.done;
    const end = (await store.get(job.id))!;
    expect(end.status).toBe("done");
    // Four sections at 10¢; the plan (before the Gate) was billed on Moe's turn, never here.
    expect(settled).toEqual([{ session: 1, usd: 0.4 }]);
    expect(end.chargedUsd).toBeCloseTo(0.48);
    expect(end.detail.line).toMatch(/^4 of 4 sections written in \d+:\d\d\. 48¢\.$/);
  });

  it("a failed item: what was metered is charged, and the line says it failed", async () => {
    behaviour.failOn = "s2";
    const { svc, store, settled } = services();
    const job = await offered(store);
    const out = await startWorkflowJob(svc, job.id, { by: "u1" });
    if (!out.ok) throw new Error("not started");
    await out.done;
    expect(settled[0]!.usd).toBeCloseTo(0.3);
    expect((await store.get(job.id))!.detail.line).toMatch(/1 of 4 sections failed/);
  });
});

describe("a settle that fails", () => {
  it("fails once then succeeds: retried, charged once", async () => {
    const { svc, store, settled } = services();
    const job = await offered(store);
    const real = svc.settle;
    svc.settle = vi
      .fn(real)
      .mockRejectedValueOnce(new Error("connection reset")) as WorkflowJobServices["settle"];
    const out = await startWorkflowJob(svc, job.id, { by: "u1" });
    if (!out.ok) throw new Error("not started");
    await out.done;
    const end = (await store.get(job.id))!;
    expect(svc.settle).toHaveBeenCalledTimes(2);
    expect(settled).toEqual([{ session: 1, usd: 0.4 }]);
    expect(end.billedProviderUsd).toBeCloseTo(0.4);
    expect(end.chargedUsd).toBeCloseTo(0.48);
  });

  it("keeps failing: nothing counted as billed, and the metering alert is raised", async () => {
    const { svc, store } = services();
    const job = await offered(store);
    const error = vi.fn();
    svc.log = { ...svc.log, error };
    svc.settle = vi.fn(async () => {
      throw new Error("db down");
    });
    const out = await startWorkflowJob(svc, job.id, { by: "u1" });
    if (!out.ok) throw new Error("not started");
    await out.done;
    const end = (await store.get(job.id))!;
    expect(svc.settle).toHaveBeenCalledTimes(2);
    expect(end.status).toBe("done");
    expect(end.billedProviderUsd).toBe(0);
    expect(end.chargedUsd).toBe(0);
    expect(end.detail.settlementFailed).toBe(true);
    expect(end.detail.owedUsd).toBeCloseTo(0.48);
    expect(end.detail.line).toMatch(
      /written in \d+:\d\d\. The charge didn't save\. It cost 48¢\.$/
    );
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "moe.metering.write_failed",
        site: "workflow-jobs.settle",
        providerCostUsd: 0.4,
        idempotencyKey: `workflow-job:${job.id}:1`,
      }),
      expect.any(String)
    );
  });

  it("an end never overwrites a row that is no longer running", async () => {
    behaviour.delayMs = 30;
    const { svc, store } = services();
    const job = await offered(store);
    const out = await startWorkflowJob(svc, job.id, { by: "u1" });
    if (!out.ok) throw new Error("not started");
    await new Promise((r) => setTimeout(r, 45));
    // Another instance's stale sweep has already ended it.
    Object.assign(store.rows.get(job.id)!, { status: "interrupted", chargedUsd: 0.12 });
    await out.done;
    const end = (await store.get(job.id))!;
    expect(end.status).toBe("interrupted");
    expect(end.chargedUsd).toBe(0.12);
  });
});

describe("Stop, and Start the rest", () => {
  it("Stop charges what was metered up to the stop; the rest starts again and charges only what is new", async () => {
    behaviour.delayMs = 30;
    const { svc, store, settled } = services();
    const job = await offered(store);
    const out = await startWorkflowJob(svc, job.id, { by: "u1" });
    if (!out.ok) throw new Error("not started");
    await new Promise((r) => setTimeout(r, 75));
    await stopWorkflowJob(svc, job.id);
    await out.done;
    const stopped = (await store.get(job.id))!;
    expect(stopped.status).toBe("stopped");
    const kept = stopped.state.steps.parts!.items!.filter((i) => i.status === "done").length;
    expect(kept).toBeGreaterThan(0);
    expect(kept).toBeLessThan(4);
    // Everything metered after the Gate, finished or cut off (the plan was billed on Moe's turn).
    const metered = Math.round((stopped.state.spentUsd - 0.1) * 1e6) / 1e6;
    expect(metered).toBeGreaterThanOrEqual(kept * 0.1 - 1e-9);
    expect(settled).toEqual([{ session: 1, usd: metered }]);
    expect(stopped.detail.line).toBe(
      `Stopped. ${kept} sections kept. ${Math.round(metered * 1.2 * 100)}¢.`
    );

    behaviour.delayMs = 0;
    const again = await startWorkflowJob(svc, job.id, { by: "u1" });
    if (!again.ok) throw new Error("not restarted");
    await again.done;
    const end = (await store.get(job.id))!;
    expect(end.status).toBe("done");
    expect(end.session).toBe(2);
    expect(settled[1]!.session).toBe(2);
    expect(settled[1]!.usd).toBeCloseTo(end.state.spentUsd - 0.1 - metered);
    expect(end.billedProviderUsd).toBeCloseTo(end.state.spentUsd - 0.1);
  });

  it("a restart: a running job with a stale beat is settled as interrupted, all it metered charged", async () => {
    const { svc, store, settled } = services();
    const job = await offered(store);
    // As a dead instance left it: running, two items done, an old beat.
    const row = store.rows.get(job.id)!;
    row.status = "running";
    row.session = 1;
    row.heartbeatAt = new Date(Date.now() - 10 * 60_000);
    // Its last beat saved 35¢ metered: the plan's 10¢, two sections' 20¢ and 5¢ of a third the restart cut off.
    row.spentUsd = 0.35;
    row.state = {
      ...row.state,
      steps: {
        ...row.state.steps,
        start: { ...row.state.steps.start!, status: "done" },
        parts: {
          id: "parts",
          block: "fanout",
          status: "stopped",
          usd: 0.2,
          ms: 1,
          items: [
            { key: "s1", status: "done", usd: 0.1, ms: 1 },
            { key: "s2", status: "done", usd: 0.1, ms: 1 },
            { key: "s3", status: "not_run", usd: 0, ms: 0 },
            { key: "s4", status: "not_run", usd: 0, ms: 0 },
          ],
        },
      },
    };
    const read = (await readWorkflowJob(svc, job.id))!;
    expect(read.status).toBe("interrupted");
    expect(settled).toEqual([{ session: 1, usd: 0.25 }]);
    expect(read.detail.line).toBe(
      "The server restarted. 2 sections are kept. 30¢. Start the rest?"
    );
    // The state keeps the total, so "Start the rest" counts on from it and never charges these 25¢ again.
    expect(read.state.spentUsd).toBeCloseTo(0.35);
    expect(read.billedProviderUsd).toBeCloseTo(0.25);
    // A second read never charges it again.
    await readWorkflowJob(svc, job.id);
    expect(settled).toHaveLength(1);
  });
});

describe("limits, sign-off and balance", () => {
  it("one at a time per person; solo users never see company wording", async () => {
    const { svc, store } = services();
    const a = await offered(store);
    const b = await offered(store);
    store.rows.get(a.id)!.status = "running";
    store.rows.get(a.id)!.heartbeatAt = new Date();
    store.rows.get(a.id)!.threadId = "t-other";
    const out = await startWorkflowJob(svc, b.id, { by: "u1" });
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.refusal.error).toBe("limit_person");
    expect(out.refusal.message).not.toMatch(/company/i);
  });

  it("per company, with the company's wording, only for a company", async () => {
    const { svc, store } = services();
    for (let i = 0; i < 3; i++) {
      const other = await offered(store, "org1");
      Object.assign(store.rows.get(other.id)!, {
        status: "running",
        heartbeatAt: new Date(),
        userId: `someone-${i}`,
        threadId: `t${i}`,
      });
    }
    const mine = await offered(store, "org1");
    const out = await startWorkflowJob(svc, mine.id, { by: "u1" });
    if (out.ok) throw new Error("started");
    expect(out.refusal.error).toBe("limit_company");
    expect(out.refusal.message).toBe(
      "Your company has 3 going already. Try again when one finishes."
    );
  });

  it("asks to sign off when the card did, and gates on the balance at the cap", async () => {
    behaviour.items = 30; // past the casual tier's 25
    const { svc, store } = services();
    const job = await offered(store);
    expect(job.detail.signOff).toBe(true);
    const refused = await startWorkflowJob(svc, job.id, { by: "u1" });
    if (refused.ok) throw new Error("started");
    expect(refused.refusal.error).toBe("sign_off_required");
    // The sign-off shows what the job is charged at its cap (cap × margin), never the provider cap.
    const atCap = (await svc.settle(job, job.capUsd)).chargedUsd;
    expect(job.capUsd).toBeCloseTo(9);
    expect(refused.refusal.message).toBe(
      `This one is larger than usual: it can cost up to $${atCap.toFixed(2)}. Sign off to start.`
    );
    expect(refused.refusal.message).toContain("$10.80");
    const { toWorkflowJobView } = await import("../../routes/moe/workflow-jobs.js");
    const view = toWorkflowJobView(job, await svc.price(job.capUsd));
    expect(view.card.signOff).toBe(refused.refusal.message);
    expect(view.signOff).toEqual({ capUsd: atCap });
    svc.gate = vi.fn(async () => ({ ok: false as const, body: { reason: "low" } }));
    const broke = await startWorkflowJob(svc, job.id, { by: "u1", acceptSignOff: true });
    if (broke.ok) throw new Error("started");
    expect(broke.refusal.status).toBe(402);
    expect(svc.gate).toHaveBeenCalledWith(job.capUsd, job.workspaceId);
  });
});

describe("who can Start", () => {
  it("only the job's owner (who is charged): anyone else is refused before the gate", async () => {
    const { svc, store } = services();
    const job = await offered(store);
    const out = await startWorkflowJob(svc, job.id, { by: "u2" });
    if (out.ok) throw new Error("started");
    expect(out.refusal).toMatchObject({ status: 403, error: "not_owner" });
    expect(out.refusal.message).toBe(
      "Not started: only the person who asked for this one can start it."
    );
    expect(svc.gate).not.toHaveBeenCalled();
    expect((await store.get(job.id))!.status).toBe("offered");
    const mine = await startWorkflowJob(svc, job.id, { by: "u1" });
    if (!mine.ok) throw new Error("not started");
    await mine.done;
    expect(svc.gate).toHaveBeenCalledTimes(1);
  });
});

describe("the billing rule, pure", () => {
  it("charges everything metered after the Gate, finished or not, capped", () => {
    const state = {
      workflow: "x",
      defHash: "h",
      spentUsd: 1,
      steps: {
        plan: { id: "plan", block: "helper" as const, status: "done" as const, usd: 0.5, ms: 1 },
        parts: {
          id: "parts",
          block: "fanout" as const,
          status: "done" as const,
          usd: 0.3,
          ms: 1,
          items: [
            { key: "a", status: "done" as const, usd: 0.1, ms: 1 },
            { key: "b", status: "failed" as const, usd: 0.1, ms: 1 },
            { key: "c", status: "partial" as const, usd: 0.1, ms: 1 },
          ],
        },
      },
    };
    const job = { definition: JOB, state, capUsd: 5 } as unknown as Parameters<
      typeof meteredUsd
    >[0];
    // $1 metered, of which the plan's 50¢ (up to the Gate) was billed on Moe's turn.
    expect(meteredUsd(job)).toBeCloseTo(0.5);
    expect(meteredUsd({ ...job, capUsd: 0.6 })).toBeCloseTo(0.1);
    expect(
      endedLine("failed", {
        state,
        chargedUsd: 0,
        why: "the plan failed",
        elapsedMs: 0,
        units: JOB.units,
      })
    ).toBe("It could not finish: the plan failed. 2 sections are kept. 0¢. Start the rest?");
    expect(
      endedLine("failed", { state, chargedUsd: 0.24, why: "x", elapsedMs: 0, units: JOB.units })
    ).toBe("It could not finish: x. 2 sections are kept. 24¢. Start the rest?");
    // Money M1: every ending says its amount, the house way. Metered: what was charged.
    expect(
      endedLine("stopped", {
        state,
        chargedUsd: 0.12,
        costUsd: 0.12,
        charged: true,
        elapsedMs: 0,
        units: JOB.units,
      })
    ).toBe("Stopped. 2 sections kept. 12¢.");
    // Never charged (an admin, a free domain): what it would have cost, and "not charged", never "Charged $0.00".
    expect(
      endedLine("stopped", {
        state,
        chargedUsd: 0,
        costUsd: 0.12,
        charged: false,
        elapsedMs: 0,
        units: JOB.units,
      })
    ).toBe("Stopped. 2 sections kept. 12¢ · not charged.");
    // A charge that didn't save: what it cost, said once.
    expect(
      endedLine("interrupted", {
        state,
        chargedUsd: 0,
        unrecordedUsd: 0.05,
        elapsedMs: 0,
        units: JOB.units,
      })
    ).toBe(
      "The server restarted. 2 sections are kept. The charge didn't save. It cost 5¢. Start the rest?"
    );
  });

  it("an account never charged: the job's line says what it would have cost, and not charged", async () => {
    const { svc, store } = services();
    svc.settle = vi.fn(async () => ({ chargedUsd: 0, charged: false }));
    const job = await offered(store);
    const out = await startWorkflowJob(svc, job.id, { by: "u1" });
    if (!out.ok) throw new Error("not started");
    await out.done;
    const end = (await store.get(job.id))!;
    expect(end.chargedUsd).toBe(0);
    // Four sections at 10¢, through the same margin settle applies.
    expect(end.detail.line).toMatch(/written in \d+:\d\d\. 48¢ · not charged\.$/);
  });
});

describe("the content a job runs in", () => {
  it("is pinned at the offer: a draft job reads its admin's drafts again, whoever starts it", async () => {
    const { svc, store } = services();
    const draft = { snap: EMPTY_SNAPSHOT, drafts: new Map<string, unknown>(), draftOf: "admin-1" };
    const job = await withContentScope(draft, () => offered(store));
    expect(job.detail.content).toEqual({ version: EMPTY_SNAPSHOT.version, draftOf: "admin-1" });
    let ranIn: string | null | undefined;
    svc.draftScope = vi.fn(async (stored) => ({ ...draft, draftOf: stored.draftOf }));
    svc.place = () => {
      ranIn = currentScope()?.draftOf;
      return PLACE;
    };
    // Started from a request in the published content: the job still runs on the admin's drafts.
    const out = await startWorkflowJob(svc, job.id, { by: "u1" });
    if (!out.ok) throw new Error("not started");
    await out.done;
    expect(svc.draftScope).toHaveBeenCalledWith({
      version: EMPTY_SNAPSHOT.version,
      draftOf: "admin-1",
    });
    expect(ranIn).toBe("admin-1");
  });
});

describe("what the card reads", () => {
  it("the Start card's words and the progress line are the bench's copy, filled", async () => {
    const { toWorkflowJobView } = await import("../../routes/moe/workflow-jobs.js");
    const job = await offered();
    const v = toWorkflowJobView({ ...job, detail: { ...job.detail, seconds: 180 } }, null);
    expect(v.card).toEqual({
      title: "Deep one",
      line: "4 sections, about 3 minutes.",
      signOff: null,
      button: "Start",
    });
    const running = toWorkflowJobView(
      {
        ...job,
        status: "running",
        detail: {
          ...job.detail,
          startedAt: 1_000,
          progress: { done: 1, total: 4, failed: 0, running: 1 },
        },
      },
      null,
      101_000
    );
    expect(running.progressLine).toBe("Writing 4 sections · 1 done · 1:40");
  });
});
