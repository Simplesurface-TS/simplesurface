/**
 * The eval runner: one grade call per turn with the batch id, the same
 * thread for a case's later turns, a stop on cancel, and an abort with a
 * clear line when the server says the turn record is off.
 * runMoe and apiFetch are mocked; no timers beyond the settle (set to 0).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BenchSet } from "@simplesurface/shared";

const { apiFetchImpl, runMoeImpl } = vi.hoisted(() => ({
  apiFetchImpl: vi.fn(),
  runMoeImpl: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, init?: { method?: string; body?: string }) => apiFetchImpl(path, init),
  apiDownloadDocument: vi.fn(),
  ApiUnreachableError: class extends Error {},
}));

vi.mock("@/lib/moe-run", () => ({ runMoe: (opts: unknown) => runMoeImpl(opts) }));

import { createEvalControl, evalWaits } from "@/lib/moe-bench/eval-runner";
import { runEvalSet, type RunEvalOptions, type TurnProgress } from "../use-eval-runner";

/** The runner's own waits (the done row, the chat read) are zero here; a test that needs one sets it. */
const REAL_WAITS = { ...evalWaits };

const BATCH = "22222222-2222-4222-8222-222222222222";

const SET: BenchSet = {
  schema: 1,
  id: "core",
  version: 1,
  title: "Core",
  cases: [
    {
      id: "coffee",
      title: "Coffee",
      turns: [
        { ask: "How big is the Indian coffee market?", expect: [] },
        { ask: "put this in the report", expect: [{ type: "filed" }] },
      ],
    },
    {
      id: "vague",
      title: "Vague",
      turns: [{ ask: "Look into the best option for us", expect: [{ type: "no_refusal" }] }],
    },
  ],
};

type RunOpts = {
  workspaceId: string;
  prompt: string;
  sessionId?: string;
  onRunStarted: (id: string) => void;
  onFrame: (f: Record<string, unknown>) => void;
  onRunCompleted: (s: { runId: string }) => void;
  onError: (m: string) => void;
};

let runCounter = 0;
let workspaceCounter = 0;

/** A run that starts, carries a round id, and completes on the next tick. */
function completingRun(opts: RunOpts) {
  const runId = opts.sessionId ?? `00000000-0000-4000-8000-00000000000${++runCounter}`;
  queueMicrotask(() => {
    opts.onRunStarted(runId);
    opts.onFrame({ type: "text", roundId: `round-${runId}-${opts.prompt.length}` });
    opts.onRunCompleted({ runId });
  });
  return vi.fn();
}

function gradeCalls() {
  return apiFetchImpl.mock.calls
    .filter(([path]) => path === "/admin/moe/bench/grade")
    .map(([, init]) => JSON.parse(init.body as string));
}

afterEach(() => {
  Object.assign(evalWaits, REAL_WAITS);
});

beforeEach(() => {
  Object.assign(evalWaits, {
    recordPollMs: 0,
    recordGraceMs: 0,
    recordFloorMs: 0,
    offerRetryMs: 0,
  });
  apiFetchImpl.mockReset();
  runMoeImpl.mockReset();
  runCounter = 0;
  workspaceCounter = 0;
  apiFetchImpl.mockImplementation((path: string, init?: { body?: string }) => {
    if (path === "/workspaces") return Promise.resolve({ id: `ws-${++workspaceCounter}` });
    if (path === "/admin/moe/bench/grade") {
      return Promise.resolve({
        resultId: "res",
        // The grader reports the run's own tier: the one asked for, else the default.
        tier: (JSON.parse(init!.body!) as { tier?: string }).tier ?? "casual",
        passed: true,
        checks: [{ type: "answered", pass: true, detail: "ok" }],
        usd: 0.05,
        ms: 1000,
      });
    }
    return Promise.resolve({});
  });
});

describe("runEvalSet", () => {
  it("grades once per turn with the batch id, and continues the same thread", async () => {
    runMoeImpl.mockImplementation(completingRun);
    const updates: TurnProgress[][] = [];

    const note = await runEvalSet(SET, {
      batchId: BATCH,
      control: createEvalControl(),
      onUpdate: (t) => updates.push(t),
      settleMs: 0,
    });

    expect(note).toBeNull();
    const grades = gradeCalls();
    expect(grades).toHaveLength(3);
    expect(grades.map((g) => [g.caseId, g.turnIndex])).toEqual([
      ["coffee", 0],
      ["coffee", 1],
      ["vague", 0],
    ]);
    for (const g of grades) {
      expect(g.setId).toBe("core");
      expect(g.batchId).toBe(BATCH);
      expect(typeof g.roundId).toBe("string");
      expect(typeof g.runId).toBe("string");
    }

    // Turn 2 of a case is the same thread; the next case is a fresh one in its own workspace.
    const calls = runMoeImpl.mock.calls.map(([o]) => o as RunOpts);
    // Every turn says it is a bench turn (the live service writes the turn record only for such a request).
    for (const c of calls) expect(c).toHaveProperty("bench", true);
    expect(calls[0]!.sessionId).toBeUndefined();
    expect(calls[1]!.sessionId).toBe(grades[0].runId);
    expect(calls[1]!.workspaceId).toBe(calls[0]!.workspaceId);
    expect(calls[2]!.sessionId).toBeUndefined();
    expect(calls[2]!.workspaceId).not.toBe(calls[0]!.workspaceId);

    const workspaceNames = apiFetchImpl.mock.calls
      .filter(([path]) => path === "/workspaces")
      .map(([, init]) => JSON.parse(init.body as string).name);
    expect(workspaceNames).toEqual(["bench core 1", "bench core 2"]);

    const last = updates[updates.length - 1]!;
    expect(last.every((t) => t.status === "graded" && t.result?.passed)).toBe(true);
  });

  it("sends the picked tier on every turn request, and each graded line carries it", async () => {
    runMoeImpl.mockImplementation(completingRun);
    const updates: TurnProgress[][] = [];

    await runEvalSet(SET, {
      batchId: BATCH,
      control: createEvalControl(),
      onUpdate: (t) => updates.push(t),
      settleMs: 0,
      tier: "serious",
    });

    const calls = runMoeImpl.mock.calls.map(([o]) => o as RunOpts & { tier?: string });
    expect(calls).toHaveLength(3);
    // Turn 2 of a case carries it too: the whole set runs at one tier.
    expect(calls.map((c) => c.tier)).toEqual(["serious", "serious", "serious"]);
    const graded = updates[updates.length - 1]!.flatMap((t) => (t.result ? [t.result] : []));
    expect(graded.map((r) => r.tier)).toEqual(["serious", "serious", "serious"]);
    // The grade request names the tier asked for, so the grader can refuse a mismatch.
    expect(gradeCalls().map((g) => g.tier)).toEqual(["serious", "serious", "serious"]);
  });

  describe("one case, repeated", () => {
    const play = async (extra: Partial<RunEvalOptions>) => {
      const updates: TurnProgress[][] = [];
      const note = await runEvalSet(SET, {
        batchId: BATCH,
        control: createEvalControl(),
        onUpdate: (t) => updates.push(t),
        settleMs: 0,
        ...extra,
      });
      return { note, last: updates[updates.length - 1]! };
    };

    it("with no case chosen, plays every case once and labels no repeat", async () => {
      runMoeImpl.mockImplementation(completingRun);
      const { last } = await play({ times: 3 });
      expect(gradeCalls().map((g) => [g.caseId, g.turnIndex])).toEqual([
        ["coffee", 0],
        ["coffee", 1],
        ["vague", 0],
      ]);
      expect(last.every((t) => t.repeat === undefined)).toBe(true);
    });

    it("plays one case three times: three fresh chats, one batch", async () => {
      runMoeImpl.mockImplementation(completingRun);
      const { note, last } = await play({ caseId: "vague", times: 3 });
      expect(note).toBeNull();
      const created = apiFetchImpl.mock.calls.filter(([path]) => path === "/workspaces");
      expect(created).toHaveLength(3);
      // Every play starts a new chat: no turn request carries a session id.
      const calls = runMoeImpl.mock.calls.map(([o]) => o as RunOpts);
      expect(calls).toHaveLength(3);
      expect(calls.every((c) => c.sessionId === undefined)).toBe(true);
      expect(new Set(calls.map((c) => c.workspaceId)).size).toBe(3);
      const grades = gradeCalls();
      expect(grades.map((g) => g.caseId)).toEqual(["vague", "vague", "vague"]);
      expect(new Set(grades.map((g) => g.batchId))).toEqual(new Set([BATCH]));
      expect(new Set(grades.map((g) => g.runId)).size).toBe(3);
      expect(last.map((t) => [t.repeat, t.repeats])).toEqual([
        [1, 3],
        [2, 3],
        [3, 3],
      ]);
      expect(last.map((t) => t.result?.repeat)).toEqual([1, 2, 3]);
    });

    it("a multi-turn case repeats whole conversations, and the tier passes through", async () => {
      runMoeImpl.mockImplementation(completingRun);
      await play({ caseId: "coffee", times: 2, tier: "serious" });
      const calls = runMoeImpl.mock.calls.map(([o]) => o as RunOpts & { tier?: string });
      expect(calls).toHaveLength(4);
      // Turn 2 continues its own play's chat; the second play starts new.
      expect(calls.map((c) => c.sessionId === undefined)).toEqual([true, false, true, false]);
      expect(calls.every((c) => c.tier === "serious")).toBe(true);
      expect(gradeCalls().every((g) => g.tier === "serious")).toBe(true);
    });

    it("sends the drafts flag on every repeat's grade request", async () => {
      runMoeImpl.mockImplementation(completingRun);
      await play({ caseId: "vague", times: 2, content: "draft" });
      expect(gradeCalls().map((g) => g.content)).toEqual(["draft", "draft"]);
    });

    it("keeps the repeats between 1 and 5, and says so for a case the set lacks", async () => {
      runMoeImpl.mockImplementation(completingRun);
      await play({ caseId: "vague", times: 9 });
      expect(gradeCalls()).toHaveLength(5);
      apiFetchImpl.mockClear();
      const { note } = await play({ caseId: "nope", times: 2 });
      expect(note).toMatch(/no case/);
      expect(gradeCalls()).toHaveLength(0);
    });
  });

  it("with no tier picked, no turn request carries one", async () => {
    runMoeImpl.mockImplementation(completingRun);
    await runEvalSet(SET, {
      batchId: BATCH,
      control: createEvalControl(),
      onUpdate: () => undefined,
      settleMs: 0,
    });
    for (const [o] of runMoeImpl.mock.calls) expect(o).not.toHaveProperty("tier");
    for (const g of gradeCalls()) expect(g).not.toHaveProperty("tier");
  });

  it("stops the run in flight on cancel and skips the rest without grading", async () => {
    const stop = vi.fn();
    let started!: () => void;
    const runStarted = new Promise<void>((r) => (started = r));
    runMoeImpl.mockImplementation((opts: RunOpts) => {
      queueMicrotask(() => {
        opts.onRunStarted("00000000-0000-4000-8000-0000000000aa");
        opts.onFrame({ roundId: "round-1" });
        started();
      });
      return stop; // never completes
    });
    const control = createEvalControl();
    let latest: TurnProgress[] = [];

    const done = runEvalSet(SET, {
      batchId: BATCH,
      control,
      onUpdate: (t) => (latest = t),
      settleMs: 0,
    });
    await runStarted;
    const cancelNote = await control.cancel();
    const note = await done;

    expect(cancelNote).toBeNull();
    expect(stop).toHaveBeenCalled();
    expect(note).toMatch(/Cancelled/);
    expect(gradeCalls()).toHaveLength(0);
    expect(runMoeImpl).toHaveBeenCalledTimes(1);
    expect(latest.map((t) => t.status)).toEqual(["skipped", "skipped", "skipped"]);
    const cancelCall = apiFetchImpl.mock.calls.find(([path]) => String(path).endsWith("/cancel"));
    expect(cancelCall?.[0]).toBe(
      "/workspaces/ws-1/moe/run/00000000-0000-4000-8000-0000000000aa/cancel"
    );
    expect(cancelCall?.[1]).toMatchObject({ method: "POST" });
  });

  it("aborts with a clear line when the server says the turn record is off", async () => {
    runMoeImpl.mockImplementation(completingRun);
    apiFetchImpl.mockImplementation((path: string) => {
      if (path === "/workspaces") return Promise.resolve({ id: "ws-1" });
      if (path === "/admin/moe/bench/grade") {
        return Promise.reject(Object.assign(new Error("trace_off"), { status: 409 }));
      }
      return Promise.resolve({});
    });
    let latest: TurnProgress[] = [];

    const note = await runEvalSet(SET, {
      batchId: BATCH,
      control: createEvalControl(),
      onUpdate: (t) => (latest = t),
      settleMs: 0,
    });

    expect(note).toMatch(/MOE_TRACE/);
    expect(gradeCalls()).toHaveLength(1);
    expect(runMoeImpl).toHaveBeenCalledTimes(1);
    expect(latest.map((t) => t.status)).toEqual(["error", "skipped", "skipped"]);
  });

  it("marks a failed turn, skips the rest of that case and carries on with the next", async () => {
    runMoeImpl.mockImplementationOnce((opts: RunOpts) => {
      queueMicrotask(() => opts.onError("model unavailable"));
      return vi.fn();
    });
    runMoeImpl.mockImplementation(completingRun);
    let latest: TurnProgress[] = [];

    const note = await runEvalSet(SET, {
      batchId: BATCH,
      control: createEvalControl(),
      onUpdate: (t) => (latest = t),
      settleMs: 0,
    });

    expect(note).toBeNull();
    expect(latest.map((t) => t.status)).toEqual(["error", "skipped", "graded"]);
    expect(latest[0]!.note).toBe("model unavailable");
    expect(gradeCalls().map((g) => g.caseId)).toEqual(["vague"]);
  });

  it("stops at once with a clear line when no organization is active", async () => {
    apiFetchImpl.mockImplementation((path: string) =>
      path === "/workspaces"
        ? Promise.reject(Object.assign(new Error("active_org_required"), { status: 400 }))
        : Promise.resolve({})
    );
    const note = await runEvalSet(SET, {
      batchId: BATCH,
      control: createEvalControl(),
      onUpdate: () => undefined,
      settleMs: 0,
    });
    expect(note).toMatch(/no active organization/);
    expect(runMoeImpl).not.toHaveBeenCalled();
  });
});

describe("runEvalSet with startFile", () => {
  const RUN = "00000000-0000-4000-8000-0000000000f1";
  const OFFER = "offer-1";
  const JOB = "job-1";
  const FILE_SET: BenchSet = {
    schema: 1,
    id: "files",
    version: 1,
    title: "Files",
    cases: [
      {
        id: "excel",
        title: "Excel",
        turns: [
          {
            ask: "Make an Excel of the figures",
            startFile: true,
            fileAnswers: { count: "8" },
            expect: [{ type: "file_done", format: "xlsx" }],
          },
        ],
      },
    ],
  };

  function fileRun(opts: RunOpts) {
    queueMicrotask(() => {
      opts.onRunStarted(RUN);
      opts.onFrame({ type: "text", roundId: "round-file" });
      opts.onRunCompleted({ runId: RUN });
    });
    return vi.fn();
  }

  const job = (status: string, extra: Record<string, unknown> = {}) => ({
    id: JOB,
    status,
    steps: ["Reading the answer", "Checking the figures"],
    stepIndex: 1,
    chargedUsd: status === "done" ? 0.31 : 0,
    units: status === "done" ? "14 figures" : null,
    resultLine: null,
    endedNote: null,
    ...extra,
  });

  const detail = (segments: unknown[], roundId: string | null = "round-file") => ({
    run: {},
    plans: [],
    messages: [
      { id: "u1", role: "user", segments: [], round_id: null },
      { id: "a1", role: "assistant", segments, round_id: roundId },
    ],
  });

  const OFFER_SEGMENTS = [
    { type: "text", text: "Here." },
    { type: "file_offer", offerId: OFFER },
  ];

  /** Routes the file calls; `polls` is what GET job answers, in order (the last one repeats). */
  function route(opts: { segments?: unknown[]; start?: unknown; polls?: unknown[] }) {
    const polls = [...(opts.polls ?? [job("done")])];
    apiFetchImpl.mockImplementation((path: string, init?: { method?: string }) => {
      if (path === "/workspaces") return Promise.resolve({ id: "ws-1" });
      if (path === "/admin/moe/bench/grade") {
        return Promise.resolve({
          resultId: "res",
          tier: "casual",
          passed: true,
          checks: [],
          usd: 0,
          ms: 1,
        });
      }
      if (path === `/workspaces/ws-1/moe/runs/${RUN}`) {
        return Promise.resolve(detail(opts.segments ?? OFFER_SEGMENTS));
      }
      if (path === "/moe/files/jobs" && init?.method === "POST") {
        return opts.start instanceof Error
          ? Promise.reject(opts.start)
          : Promise.resolve(opts.start ?? job("running"));
      }
      if (path === `/moe/files/jobs/${JOB}/stop`) return Promise.resolve(job("stopped"));
      if (path === `/moe/files/jobs/${JOB}`) {
        return Promise.resolve(polls.length > 1 ? polls.shift() : polls[0]);
      }
      return Promise.resolve({});
    });
  }

  const paths = () => apiFetchImpl.mock.calls.map(([p]) => p as string);

  it("starts the offered job with the turn answers and grades only after it leaves running", async () => {
    runMoeImpl.mockImplementation(fileRun);
    route({ polls: [job("running"), job("running"), job("done")] });
    let latest: TurnProgress[] = [];
    const seen: string[] = [];

    const note = await runEvalSet(FILE_SET, {
      batchId: BATCH,
      control: createEvalControl(),
      onUpdate: (t) => {
        latest = t;
        seen.push(t[0]!.status);
      },
      settleMs: 0,
      filePollMs: 0,
    });

    expect(note).toBeNull();
    const start = apiFetchImpl.mock.calls.find(
      ([p, init]) => p === "/moe/files/jobs" && init?.method === "POST"
    );
    expect(JSON.parse(start![1].body)).toEqual({
      offerId: OFFER,
      answers: { count: "8" },
      onlyPartsWithMaterial: false,
    });
    const all = paths();
    expect(all.filter((p) => p === `/moe/files/jobs/${JOB}`)).toHaveLength(3);
    expect(all.indexOf("/admin/moe/bench/grade")).toBeGreaterThan(
      all.lastIndexOf(`/moe/files/jobs/${JOB}`)
    );
    expect(seen).toContain("filing");
    expect(seen.indexOf("filing")).toBeLessThan(seen.indexOf("grading"));
    expect(latest[0]!.status).toBe("graded");
    expect(latest[0]!.file).toMatchObject({ outcome: "done" });
    expect(latest[0]!.file!.text).toMatch(/14 figures/);
    expect(latest[0]!.file!.text).toMatch(/\$0\.31/);
  });

  it("records that there was no offer to start, and still grades", async () => {
    runMoeImpl.mockImplementation(fileRun);
    route({ segments: [{ type: "text", text: "Add some material to the report first." }] });
    let latest: TurnProgress[] = [];

    await runEvalSet(FILE_SET, {
      batchId: BATCH,
      control: createEvalControl(),
      onUpdate: (t) => (latest = t),
      settleMs: 0,
      filePollMs: 0,
    });

    expect(paths()).not.toContain("/moe/files/jobs");
    expect(latest[0]!.file).toMatchObject({ outcome: "no_offer" });
    expect(latest[0]!.status).toBe("graded");
    expect(gradeCalls()).toHaveLength(1);
  });

  it("only reads an offer from the message with this turn round id", async () => {
    runMoeImpl.mockImplementation(fileRun);
    route({});
    const routed = apiFetchImpl.getMockImplementation()!;
    apiFetchImpl.mockImplementation((path: string, init?: { method?: string }) =>
      path === `/workspaces/ws-1/moe/runs/${RUN}`
        ? Promise.resolve(detail([{ type: "file_offer", offerId: "old" }], "round-earlier"))
        : routed(path, init)
    );
    let latest: TurnProgress[] = [];

    await runEvalSet(FILE_SET, {
      batchId: BATCH,
      control: createEvalControl(),
      onUpdate: (t) => (latest = t),
      settleMs: 0,
    });

    expect(paths()).not.toContain("/moe/files/jobs");
    expect(latest[0]!.file?.outcome).toBe("no_offer");
  });

  it("names the job it started in the grade request", async () => {
    runMoeImpl.mockImplementation(fileRun);
    route({});
    await runEvalSet(FILE_SET, {
      batchId: BATCH,
      control: createEvalControl(),
      onUpdate: () => undefined,
      settleMs: 0,
      filePollMs: 0,
    });
    expect(gradeCalls().map((g) => g.jobId)).toEqual([JOB]);
  });

  it("startOffer latest starts the newest card of the chat, one shown on an earlier turn", async () => {
    runMoeImpl.mockImplementation(fileRun);
    route({});
    const routed = apiFetchImpl.getMockImplementation()!;
    // Two cards in the chat, both on earlier rounds; this turn's own message offers nothing.
    apiFetchImpl.mockImplementation((path: string, init?: { method?: string }) =>
      path === `/workspaces/ws-1/moe/runs/${RUN}`
        ? Promise.resolve({
            run: {},
            plans: [],
            messages: [
              {
                id: "a0",
                role: "assistant",
                segments: [{ type: "file_offer", offerId: "older" }],
                round_id: "r0",
              },
              {
                id: "a1",
                role: "assistant",
                segments: [{ type: "file_offer", offerId: OFFER }],
                round_id: "r1",
              },
              {
                id: "a2",
                role: "assistant",
                segments: [{ type: "text", text: "Yes." }],
                round_id: "round-file",
              },
            ],
          })
        : routed(path, init)
    );
    const latestSet: BenchSet = {
      ...FILE_SET,
      cases: [
        {
          ...FILE_SET.cases[0]!,
          turns: [{ ...FILE_SET.cases[0]!.turns[0]!, startOffer: "latest" }],
        },
      ],
    };
    let latest: TurnProgress[] = [];

    await runEvalSet(latestSet, {
      batchId: BATCH,
      control: createEvalControl(),
      onUpdate: (t) => (latest = t),
      settleMs: 0,
      filePollMs: 0,
    });

    const start = apiFetchImpl.mock.calls.find(
      ([p, init]) => p === "/moe/files/jobs" && init?.method === "POST"
    );
    expect(JSON.parse(start![1].body).offerId).toBe(OFFER);
    expect(latest[0]!.file).toMatchObject({ outcome: "done" });
    expect(gradeCalls()[0]!.jobId).toBe(JOB);
  });

  it("without startOffer, an earlier turn's card is not started", async () => {
    runMoeImpl.mockImplementation(fileRun);
    route({});
    const routed = apiFetchImpl.getMockImplementation()!;
    apiFetchImpl.mockImplementation((path: string, init?: { method?: string }) =>
      path === `/workspaces/ws-1/moe/runs/${RUN}`
        ? Promise.resolve({
            run: {},
            plans: [],
            messages: [
              {
                id: "a1",
                role: "assistant",
                segments: [{ type: "file_offer", offerId: OFFER }],
                round_id: "r1",
              },
              {
                id: "a2",
                role: "assistant",
                segments: [{ type: "text", text: "Yes." }],
                round_id: "round-file",
              },
            ],
          })
        : routed(path, init)
    );
    let latest: TurnProgress[] = [];
    await runEvalSet(FILE_SET, {
      batchId: BATCH,
      control: createEvalControl(),
      onUpdate: (t) => (latest = t),
      settleMs: 0,
    });
    expect(paths()).not.toContain("/moe/files/jobs");
    expect(latest[0]!.file?.outcome).toBe("no_offer");
    expect(gradeCalls()[0]!.jobId).toBeUndefined();
  });

  it("records a refusal as the file note and still grades", async () => {
    runMoeImpl.mockImplementation(fileRun);
    route({
      start: Object.assign(new Error("unprocessable"), {
        status: 422,
        body: { message: "The report has no parts yet." },
      }),
    });
    let latest: TurnProgress[] = [];

    await runEvalSet(FILE_SET, {
      batchId: BATCH,
      control: createEvalControl(),
      onUpdate: (t) => (latest = t),
      settleMs: 0,
      filePollMs: 0,
    });

    expect(latest[0]!.file).toEqual({
      outcome: "refused",
      text: "The file was refused: The report has no parts yet.",
    });
    expect(paths()).not.toContain(`/moe/files/jobs/${JOB}`);
    expect(latest[0]!.status).toBe("graded");
    expect(gradeCalls()).toHaveLength(1);
  });

  it("stops the job on cancel and does not grade", async () => {
    runMoeImpl.mockImplementation(fileRun);
    route({ polls: [job("running")] });
    const routed = apiFetchImpl.getMockImplementation()!;
    let inJob!: () => void;
    const jobStarted = new Promise<void>((r) => (inJob = r));
    apiFetchImpl.mockImplementation((path: string, init?: { method?: string }) => {
      if (path === `/moe/files/jobs/${JOB}`) inJob();
      return routed(path, init);
    });
    const control = createEvalControl();
    let latest: TurnProgress[] = [];

    const done = runEvalSet(FILE_SET, {
      batchId: BATCH,
      control,
      onUpdate: (t) => (latest = t),
      settleMs: 0,
      filePollMs: 5,
    });
    await jobStarted;
    expect(await control.cancel()).toBeNull();
    const note = await done;

    expect(note).toMatch(/Cancelled/);
    expect(paths()).toContain(`/moe/files/jobs/${JOB}/stop`);
    expect(gradeCalls()).toHaveLength(0);
    expect(latest[0]!.status).toBe("skipped");
  });

  it("times out after twelve minutes, stops the job and still grades", async () => {
    vi.useFakeTimers();
    try {
      runMoeImpl.mockImplementation(fileRun);
      route({ polls: [job("running")] });
      let latest: TurnProgress[] = [];

      const done = runEvalSet(FILE_SET, {
        batchId: BATCH,
        control: createEvalControl(),
        onUpdate: (t) => (latest = t),
        settleMs: 0,
      });
      await vi.advanceTimersByTimeAsync(12 * 60 * 1000 + 6000);
      await done;

      expect(paths()).toContain(`/moe/files/jobs/${JOB}/stop`);
      expect(latest[0]!.file?.outcome).toBe("timed_out");
      expect(latest[0]!.file?.text).toMatch(/timed out after 12 minutes/);
      expect(latest[0]!.status).toBe("graded");
      expect(gradeCalls()).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the turn's record, its card and its clock", () => {
  const RUN = "00000000-0000-4000-8000-0000000000e1";
  const ROUND = "round-e1";
  const JOB = "job-e1";
  const STEPS = `/admin/moe/bench/runs/${RUN}/steps?roundId=${ROUND}`;
  const stepRow = { seq: 1, kind: "answer" };
  const DONE = { steps: [stepRow], rounds: [ROUND], done: true };
  const RUNNING = { steps: [stepRow], rounds: [ROUND], done: false };

  const ONE: BenchSet = {
    schema: 1,
    id: "one",
    version: 1,
    title: "One",
    cases: [
      {
        id: "c",
        title: "C",
        turns: [
          { ask: "first", expect: [{ type: "answered" }] },
          { ask: "second", expect: [{ type: "answered" }] },
        ],
      },
    ],
  };
  const FILE_ONE: BenchSet = {
    ...ONE,
    cases: [
      {
        id: "c",
        title: "C",
        turns: [
          {
            ask: "make the deck",
            startFile: true,
            expect: [{ type: "file_done", format: "pptx" }],
          },
        ],
      },
    ],
  };

  const opts = (o: Partial<RunEvalOptions> = {}): RunEvalOptions => ({
    batchId: BATCH,
    control: createEvalControl(),
    onUpdate: () => undefined,
    settleMs: 0,
    filePollMs: 0,
    ...o,
  });

  /** A run that completes at once; `frames` are the stream frames sent before it does. */
  const finishing =
    (frames: Record<string, unknown>[] = []) =>
    (o: RunOpts) => {
      queueMicrotask(() => {
        o.onRunStarted(RUN);
        o.onFrame({ type: "text", roundId: ROUND });
        for (const f of frames) o.onFrame(f);
        o.onRunCompleted({ runId: RUN });
      });
      return vi.fn();
    };

  const makeFileFrame = (offerId: string) => ({
    type: "tool_call:completed",
    name: "make_file",
    output: { offerId },
  });

  const card = (offerId: string, round: string) => ({
    id: `m-${offerId}`,
    role: "assistant",
    segments: [{ type: "file_offer", offerId }],
    round_id: round,
  });

  /** Routes the calls these tests make; `steps` and `chat` answer in order (the last repeats). */
  function route(o: { steps?: unknown[]; chat?: unknown[][]; offers?: Record<string, string> }) {
    const steps = [...(o.steps ?? [DONE])];
    const chats = [...(o.chat ?? [[]])];
    apiFetchImpl.mockImplementation((path: string, init?: { method?: string }) => {
      if (path === "/workspaces") return Promise.resolve({ id: "ws-1" });
      if (path === "/admin/moe/bench/grade") {
        return Promise.resolve({
          resultId: "r",
          tier: "casual",
          passed: true,
          checks: [],
          usd: 0,
          ms: 1,
        });
      }
      if (path === STEPS) return Promise.resolve(steps.length > 1 ? steps.shift() : steps[0]);
      if (path === `/workspaces/ws-1/moe/runs/${RUN}`) {
        const messages = chats.length > 1 ? chats.shift() : chats[0];
        return Promise.resolve({ run: {}, plans: [], messages });
      }
      const offer = /^\/moe\/files\/offers\/(.+)$/.exec(path);
      if (offer) {
        return Promise.resolve({ id: offer[1], status: o.offers?.[offer[1]!] ?? "open" });
      }
      if (path === "/moe/files/jobs" && init?.method === "POST") {
        return Promise.resolve({
          ok: true,
          job: {
            id: JOB,
            status: "done",
            steps: [],
            stepIndex: 0,
            chargedUsd: 0,
            units: null,
            resultLine: null,
            endedNote: null,
          },
        });
      }
      return Promise.resolve({});
    });
  }

  const paths = () => apiFetchImpl.mock.calls.map(([p]) => p as string);
  const startedOffer = () => {
    const call = apiFetchImpl.mock.calls.find(
      ([p, init]) => p === "/moe/files/jobs" && init?.method === "POST"
    );
    return call ? (JSON.parse(call[1].body) as { offerId: string }).offerId : null;
  };

  it("grades a turn only once its done row exists, however long the correction round takes", async () => {
    runMoeImpl.mockImplementation(finishing());
    // The stream has ended; the correction round is still running for three reads, then the done row lands.
    route({ steps: [RUNNING, RUNNING, RUNNING, DONE] });
    let latest: TurnProgress[] = [];

    await runEvalSet(ONE, opts({ onUpdate: (t) => (latest = t) }));

    const all = paths();
    // Three reads that find the correction still running, and a fourth that finds the done row: only then the grade.
    const reads = all.flatMap((p, i) => (p === STEPS ? [i] : []));
    expect(reads.length).toBeGreaterThanOrEqual(4);
    expect(all.indexOf("/admin/moe/bench/grade")).toBeGreaterThan(reads[3]!);
    expect(latest[0]!.status).toBe("graded");
  });

  it("does not grade a turn whose done row never comes: not graded, not a fail", async () => {
    runMoeImpl.mockImplementation(finishing());
    route({ steps: [RUNNING] });
    let latest: TurnProgress[] = [];

    evalWaits.recordPollMs = 5;
    await runEvalSet(ONE, opts({ onUpdate: (t) => (latest = t), timeoutMs: 40 }));

    expect(latest[0]!.status).toBe("not_graded");
    expect(latest[0]!.note).toMatch(/^Not graded: still running after/);
    expect(gradeCalls()).toHaveLength(0);
    // The run is stopped, and the conversation cannot go on past a turn that is still going.
    expect(paths().some((p) => p.endsWith(`/moe/run/${RUN}/cancel`))).toBe(true);
    expect(latest[1]!.status).toBe("skipped");
  });

  it("starts the card whose id the stream carried, without reading the chat for it", async () => {
    runMoeImpl.mockImplementation(finishing([makeFileFrame("stream-card")]));
    route({});

    await runEvalSet(FILE_ONE, opts());

    expect(startedOffer()).toBe("stream-card");
    expect(paths()).not.toContain(`/workspaces/ws-1/moe/runs/${RUN}`);
  });

  it("takes the last card of the stream when a turn placed two", async () => {
    runMoeImpl.mockImplementation(finishing([makeFileFrame("first"), makeFileFrame("second")]));
    route({});

    await runEvalSet(FILE_ONE, opts());

    expect(startedOffer()).toBe("second");
  });

  it("with nothing on the stream, reads the chat again until the turn's message holds the card", async () => {
    runMoeImpl.mockImplementation(finishing());
    route({ chat: [[], [], [card("late-card", ROUND)]] });

    await runEvalSet(FILE_ONE, opts());

    expect(startedOffer()).toBe("late-card");
    expect(paths().filter((p) => p === `/workspaces/ws-1/moe/runs/${RUN}`)).toHaveLength(3);
  });

  it("a re-offer that made no new card starts the chat's open card", async () => {
    runMoeImpl.mockImplementation(finishing());
    // The card sits on an earlier turn's message; this turn's message holds none, and the stream carried none.
    route({ chat: [[card("open-card", "round-earlier"), { ...card("x", ROUND), segments: [] }]] });
    let latest: TurnProgress[] = [];

    await runEvalSet(FILE_ONE, opts({ onUpdate: (t) => (latest = t) }));

    expect(startedOffer()).toBe("open-card");
    expect(latest[0]!.file?.text).toMatch(/open card/);
  });

  it("passes over cards that are no longer open and starts the one that is", async () => {
    runMoeImpl.mockImplementation(finishing());
    route({
      chat: [[card("open-card", "r1"), card("replaced-card", "r2")]],
      offers: { "replaced-card": "replaced" },
    });

    await runEvalSet(FILE_ONE, opts());

    expect(startedOffer()).toBe("open-card");
  });

  it("with no open card, says there was no offer", async () => {
    runMoeImpl.mockImplementation(finishing());
    route({ chat: [[card("old", "r1")]], offers: { old: "started" } });
    let latest: TurnProgress[] = [];

    await runEvalSet(FILE_ONE, opts({ onUpdate: (t) => (latest = t) }));

    expect(startedOffer()).toBeNull();
    expect(latest[0]!.file?.outcome).toBe("no_offer");
  });

  describe("when the runner's own clock runs out", () => {
    /** A stream that starts, names its round, and then goes quiet. */
    function stalled(o: RunOpts) {
      queueMicrotask(() => {
        o.onRunStarted(RUN);
        o.onFrame({ type: "text", roundId: ROUND });
      });
      return vi.fn();
    }

    it("grades the turn normally when the server's record says it finished", async () => {
      runMoeImpl.mockImplementation(stalled);
      route({ steps: [DONE] });
      let latest: TurnProgress[] = [];

      await runEvalSet(ONE, opts({ onUpdate: (t) => (latest = t), timeoutMs: 30 }));

      expect(latest[0]!.status).toBe("graded");
      expect(gradeCalls().length).toBeGreaterThanOrEqual(1);
      expect(paths().some((p) => p.endsWith("/cancel"))).toBe(false);
    });

    it("records not graded, and stops the run, when the record says it is still running", async () => {
      runMoeImpl.mockImplementation(stalled);
      route({ steps: [RUNNING] });
      let latest: TurnProgress[] = [];

      await runEvalSet(ONE, opts({ onUpdate: (t) => (latest = t), timeoutMs: 30 }));

      expect(latest[0]!.status).toBe("not_graded");
      expect(latest[0]!.note).toMatch(/^Not graded: still running after/);
      expect(gradeCalls()).toHaveLength(0);
      expect(paths().some((p) => p.endsWith(`/moe/run/${RUN}/cancel`))).toBe(true);
      expect(latest[1]!.status).toBe("skipped");
    });

    it("is still an error when there is no record to read", async () => {
      runMoeImpl.mockImplementation(stalled);
      route({ steps: [{ steps: [], rounds: [], done: false }] });
      let latest: TurnProgress[] = [];

      await runEvalSet(ONE, opts({ onUpdate: (t) => (latest = t), timeoutMs: 30 }));

      expect(latest[0]!.status).toBe("error");
      expect(gradeCalls()).toHaveLength(0);
    });
  });
});

describe("runEvalSet with a seeded case (H6)", () => {
  // The shape "Make an eval from this turn" writes: the turn's canvas (closed, one note) and screen, plus what it
  // keeps for the reader only (pictures, earlier turns).
  const SEEDED: BenchSet = {
    schema: 1,
    id: "golden-conversations",
    version: 1,
    title: "Golden",
    cases: [
      {
        id: "turn-0000abcd",
        title: "From a recorded turn: Put both pictures on the canvas",
        seed: {
          from: { runId: "chat", roundId: "round", contentVersion: 12 },
          canvas: { open: false, blocks: [{ id: "b1", type: "note", x: 0, y: 0 }] },
          screen: { docPanelOpen: true },
          images: [{ id: "img-0000aaaa", alt: "A lighthouse", onCanvas: false, turn: 1 }],
          history: [{ turn: 1, ask: "Draw two pictures", ended: "answered", did: [] }],
        },
        turns: [
          { ask: "Put both pictures on the canvas", expect: [] },
          { ask: "And a note beside them", expect: [{ type: "answered" }] },
        ],
      },
    ],
  };

  it("saves the case's canvas into its fresh workspace before the first turn, and sends its screen on every turn", async () => {
    runMoeImpl.mockImplementation(completingRun);
    await runEvalSet(SEEDED, {
      batchId: BATCH,
      control: createEvalControl(),
      onUpdate: () => undefined,
      settleMs: 0,
    });
    const order = apiFetchImpl.mock.calls.map(([path, init]) => `${init?.method ?? "GET"} ${path}`);
    const put = order.indexOf("PUT /workspaces/ws-1/canvas");
    expect(put).toBeGreaterThan(order.indexOf("POST /workspaces"));
    const [, init] = apiFetchImpl.mock.calls[put]!;
    expect(JSON.parse(init.body as string)).toMatchObject({
      blocks: [{ id: "b1", type: "note", x: 0, y: 0 }],
      version: 1,
    });
    const calls = runMoeImpl.mock.calls.map(([o]) => o as RunOpts & { workspace?: unknown });
    expect(calls).toHaveLength(2);
    for (const c of calls)
      expect(c.workspace).toEqual({ openTabs: [], docPanelOpen: true, canvasOpen: false });
  });

  it("a case with no seed saves no canvas and sends no screen (as before)", async () => {
    runMoeImpl.mockImplementation(completingRun);
    await runEvalSet(SET, {
      batchId: BATCH,
      control: createEvalControl(),
      onUpdate: () => undefined,
      settleMs: 0,
    });
    expect(apiFetchImpl.mock.calls.some(([path]) => String(path).endsWith("/canvas"))).toBe(false);
    for (const [o] of runMoeImpl.mock.calls) expect(o).not.toHaveProperty("workspace");
  });

  it("a canvas that cannot be saved fails the case's turns with a plain line, and no turn runs", async () => {
    runMoeImpl.mockImplementation(completingRun);
    const base = apiFetchImpl.getMockImplementation()!;
    apiFetchImpl.mockImplementation((path: string, init?: { method?: string; body?: string }) =>
      path.endsWith("/canvas") ? Promise.reject(new Error("bad block")) : base(path, init)
    );
    let last: TurnProgress[] = [];
    await runEvalSet(SEEDED, {
      batchId: BATCH,
      control: createEvalControl(),
      onUpdate: (t) => (last = t),
      settleMs: 0,
    });
    expect(runMoeImpl).not.toHaveBeenCalled();
    expect(last.map((t) => t.status)).toEqual(["error", "error"]);
  });
});
