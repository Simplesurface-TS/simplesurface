// Golden conversations: the set as bench content (seed, draft, published, a broken value), its contract on save, and
// the grader's whole-conversation rows (judge, tokens_max, replies_min).
import { afterEach, describe, expect, it, vi } from "vitest";
import { BenchSetSchema, contentKeyMeta, turnOutcome } from "@simplesurface/shared";
import { goldenSet } from "../sets/golden.js";
import { getBenchSet, storedSetKey } from "../sets/index.js";
import { grade } from "../grade.js";
import { extrasFor, judgeCriterion, turnFacts } from "../judge.js";
import type { Database } from "../../../db/index.js";
import { hardFailure, runContract } from "../../../moe-content/contract.js";
import {
  EMPTY_SNAPSHOT,
  registeredDefaults,
  setSnapshot,
  withContentScope,
  type ContentScope,
} from "../../../moe-content/store.js";
import { input, step } from "./fixtures.js";

const KEY = storedSetKey("golden-conversations");
const draftOf = (value: unknown): ContentScope => ({
  snap: EMPTY_SNAPSHOT,
  drafts: new Map([[KEY, value]]),
  draftOf: "00000000-0000-4000-8000-000000000001",
});
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

afterEach(() => setSnapshot(EMPTY_SNAPSHOT));

describe("golden conversations: the set", () => {
  it("parses, holds 12 conversations, and every last turn has pass criteria", () => {
    expect(BenchSetSchema.safeParse(goldenSet).success).toBe(true);
    expect(goldenSet.cases).toHaveLength(12);
    for (const c of goldenSet.cases) expect(c.turns.at(-1)!.expect.length).toBeGreaterThan(0);
  });

  it("starts no file job, so a run stays cheap", () => {
    expect(goldenSet.cases.flatMap((c) => c.turns).some((t) => t.startFile)).toBe(false);
  });

  it("grades wording by criteria, never by a word pattern", () => {
    const rows = goldenSet.cases.flatMap((c) => c.turns.flatMap((t) => t.expect));
    expect(rows.some((e) => e.type === "mentions" || e.type === "not_mentions")).toBe(false);
    expect(rows.filter((e) => e.type === "judge").length).toBeGreaterThan(10);
  });

  it("the 'go' turn is held to no search, a small token count, a cent and 20 seconds", () => {
    const go = goldenSet.cases
      .find((c) => c.id === "slides-storyline-then-go")!
      .turns.find((t) => t.ask === "go")!;
    expect(go.expect).toEqual(
      expect.arrayContaining([
        { type: "steps_exclude", kind: "search" },
        { type: "tokens_max", n: 40_000 },
        { type: "usd_max", usd: 0.01 },
        { type: "ms_max", ms: 20_000 },
      ])
    );
  });
});

describe("golden conversations: stored as bench content", () => {
  it("is a platform content key (rule, JSON) whose seed is the TypeScript set", () => {
    expect(contentKeyMeta(KEY)).toMatchObject({ kind: "rule", value: "json" });
    expect(registeredDefaults().get(KEY)).toBe(goldenSet);
    expect(getBenchSet("golden-conversations")).toBe(goldenSet);
  });

  it("the runner and the grader read the admin's draft inside a draft scope, and the published set outside it", () => {
    const draft = clone(goldenSet);
    draft.cases = draft.cases.slice(0, 1);
    draft.cases[0]!.title = "Edited on the bench";
    const seen = withContentScope(draftOf(draft), () => getBenchSet("golden-conversations"));
    expect(seen?.cases).toHaveLength(1);
    expect(seen?.cases[0]!.title).toBe("Edited on the bench");
    expect(getBenchSet("golden-conversations")).toBe(goldenSet);
  });

  it("a stored value that no longer parses gives the seed, never a broken set", () => {
    const seen = withContentScope(draftOf({ schema: 1, id: "golden-conversations" }), () =>
      getBenchSet("golden-conversations")
    );
    expect(seen).toBe(goldenSet);
  });

  it("the seed passes its own contract", () => {
    const r = runContract(KEY, clone(goldenSet), { def: goldenSet });
    expect(r.filter((t) => !t.ok)).toEqual([]);
    expect(hardFailure(r)).toBeNull();
  });

  it("a bad edit fails on save, saying where and what in plain words", () => {
    const bad = clone(goldenSet) as unknown as {
      cases: { turns: { expect: { type: string }[] }[] }[];
    };
    bad.cases[1]!.turns[0]!.expect[0] = { type: "sounds_good" };
    const r = runContract(KEY, bad, { def: goldenSet });
    const f = r.find((t) => t.id === "rule_schema")!;
    expect(f.ok).toBe(false);
    expect(f.why).toMatch(
      /^cases › 2 › turns › 1 › expect › 1( › type)?: unknown type; use one of /
    );
    // Hard: the save is refused and nothing is stored, so the runner never quietly falls back to the seed.
    expect(hardFailure(r)).toBe(f);
  });

  it("the registry's own checks run on save too (a file answer with no file started), and the id stays", () => {
    const bad = clone(goldenSet) as unknown as {
      id: string;
      cases: { turns: Record<string, unknown>[] }[];
    };
    bad.cases[0]!.turns[0]!.fileAnswers = { slides: "5" };
    const r1 = runContract(KEY, bad, { def: goldenSet }).find((t) => t.id === "rule_schema")!;
    expect(r1.ok).toBe(false);
    expect(r1.why).toContain("fileAnswers without startFile");
    const renamed = { ...clone(goldenSet), id: "other" };
    const r2 = runContract(KEY, renamed, { def: goldenSet }).find((t) => t.id === "rule_schema")!;
    expect(r2.why).toContain('id: must stay "golden-conversations"');
  });
});

describe("golden conversations: grading", () => {
  const criteria = "Moe points to the button and does not research.";

  it("a judge row passes or fails on the grader's verdict, with its quote and cost", () => {
    const pass = grade(
      input({
        judged: [
          { criteria, pass: true, why: "Short pointer.", quote: "Press Make slides", usd: 0.0012 },
        ],
      }),
      [{ type: "judge", criteria }]
    );
    const row = pass.checks.find((c) => c.type === "judge")!;
    expect(row.pass).toBe(true);
    expect(row.detail).toContain("Press Make slides");
    expect(row.usd).toBe(0.0012);
    const failed = grade(
      input({ judged: [{ criteria, pass: false, why: "It searched.", quote: "", usd: 0.001 }] }),
      [{ type: "judge", criteria }]
    );
    expect(failed.passed).toBe(false);
  });

  it("a judge row with no verdict does not pass, and reads as not graded: a caller that skips the grader never passes a criterion", () => {
    const r = grade(input(), [{ type: "judge", criteria }]);
    expect(r.passed).toBe(false);
    expect(r.checks.find((c) => c.type === "judge")).toMatchObject({ pass: false, ungraded: true });
    expect(turnOutcome(r.checks)).toBe("not_graded");
  });

  it("a grader error is neither a pass nor a fail: the turn reads as not graded, and a real failure beside it still fails", () => {
    const v = { criteria, pass: false, why: "the grader gave no verdict", quote: "", usd: 0.002 };
    const r = grade(input({ judged: [{ ...v, ungraded: true }] }), [{ type: "judge", criteria }]);
    const row = r.checks.find((c) => c.type === "judge")!;
    expect(row).toMatchObject({ pass: false, ungraded: true, usd: 0.002 });
    expect(row.detail).toContain("grader error, not graded");
    expect(turnOutcome(r.checks)).toBe("not_graded");
    // A verdict that says fail is a fail, not a grader error.
    const failed = grade(input({ judged: [{ ...v, why: "It searched." }] }), [
      { type: "judge", criteria },
    ]);
    expect(failed.checks.find((c) => c.type === "judge")).not.toHaveProperty("ungraded");
    expect(turnOutcome(failed.checks)).toBe("failed");
    // Another check that failed makes the turn a fail even though the grader also gave no verdict.
    const both = grade(input({ judged: [{ ...v, ungraded: true }] }), [
      { type: "mentions", pattern: "zzz-not-there" },
      { type: "judge", criteria },
    ]);
    expect(turnOutcome(both.checks)).toBe("failed");
    // An expected-to-fail control row has no verdict to turn around.
    const control = grade(input({ judged: [{ ...v, ungraded: true }] }), [
      { type: "judge", criteria, expect_fail: true },
    ]);
    expect(control.checks.find((c) => c.type === "judge")).toMatchObject({
      pass: false,
      ungraded: true,
    });
  });

  it("tokens_max counts the turn's model tokens, input and output", () => {
    const steps = [
      step("model", { tokens: { input: 20_000, output: 300 } }),
      step("model", { tokens: { input: 15_000, output: 200 } }),
      step("done", { output: { ok: true } }),
    ];
    expect(grade(input({ steps }), [{ type: "tokens_max", n: 40_000 }]).passed).toBe(true);
    expect(grade(input({ steps }), [{ type: "tokens_max", n: 30_000 }]).passed).toBe(false);
  });

  it("replies_min reads the reply options written after the turn", () => {
    const e = [{ type: "replies_min" as const, min: 2 }];
    expect(grade(input({ post: { replies: ["Retail", "Wholesale"], next: null } }), e).passed).toBe(
      true
    );
    expect(grade(input({ post: { replies: [], next: null } }), e).passed).toBe(false);
    const none = grade(input(), e).checks.find((c) => c.type === "replies_min")!;
    expect(none.detail).toBe("the chips under this answer were not read");
  });

  it("the reply options and next questions are the chips Moe wrote with the answer (no request after it)", async () => {
    const e = [{ type: "replies_min" as const, min: 2 }];
    // No judge row: nothing is read from the database and no model is called.
    const db = {} as Database;
    const at = { runId: "r", roundId: "q" };
    const replies = await extrasFor(
      db,
      { ...at, input: input({ chips: { kind: "reply_with", items: ["Retail", "Wholesale"] } }) },
      e
    );
    expect(replies.post).toEqual({ replies: ["Retail", "Wholesale"], next: [] });
    const next = await extrasFor(
      db,
      { ...at, input: input({ chips: { kind: "next_questions", items: ["Who leads?"] } }) },
      e
    );
    expect(next.post).toEqual({ replies: [], next: ["Who leads?"] });
    expect((await extrasFor(db, { ...at, input: input({ chips: null }) }, e)).post).toEqual({
      replies: [],
      next: [],
    });
  });

  it("the grader sees the turn's facts: tools offered and called, searches, drawing, reply options", () => {
    const steps = [
      step("model", {
        tokens: { input: 1000, output: 50 },
        input: { prompt: { messages: [], tools: ["web_search", "generate_image"] } },
        output: {
          reply: {
            text: null,
            finish: "tool_calls",
            toolCalls: [{ id: "1", name: "web_search", arguments: "{}" }],
          },
        },
      }),
      step("search"),
      step("done", { output: { ok: true } }),
    ];
    const facts = turnFacts(input({ steps }), { replies: ["Yes"], next: null });
    expect(facts).toContain("Searches this turn: 1.");
    expect(facts).toContain("Tools Moe called this turn: web_search.");
    expect(facts).toContain(
      "Picture drawing tool available this turn: yes. A picture was drawn: no."
    );
    expect(facts).toContain('"Reply with" options under the answer: "Yes"');
    expect(facts).toContain("Next questions under the answer: not read.");
  });

  it("judgeCriterion returns the model's verdict and cost, and a failed call as a fail", async () => {
    const ok = vi.fn().mockResolvedValue({
      data: { pass: true, why: "Fine.", quote: "x" },
      calls: [{ usd: 0.0009 }],
    });
    const v = await judgeCriterion("Analyst: hi\n\nMoe: hello", "facts", criteria, ok);
    expect(v).toMatchObject({ pass: true, why: "Fine.", quote: "x", usd: 0.0009 });
    const sent = ok.mock.calls[0]![0] as { messages: { content: string }[]; temperature: number };
    expect(sent.temperature).toBe(0);
    expect(sent.messages[1]!.content).toContain("<criterion>");
    expect(v.ungraded).toBeUndefined();
    const broken = vi.fn().mockRejectedValue(new Error("host down"));
    const f = await judgeCriterion("t", "f", criteria, broken);
    expect(f.pass).toBe(false);
    expect(f.ungraded).toBe(true);
    expect(f.why).toContain("host down");
  });

  it("the grader is given room to think and then answer", async () => {
    const ok = vi.fn().mockResolvedValue({ data: { pass: true }, calls: [{ usd: 0 }] });
    await judgeCriterion("t", "f", criteria, ok);
    const sent = ok.mock.calls[0]![0] as { maxTokens: number };
    expect(sent.maxTokens).toBeGreaterThanOrEqual(3000);
  });

  it("a reply with no true/false verdict, or a call that ran out of output, is a grader error and keeps its cost", async () => {
    const noVerdict = vi
      .fn()
      .mockResolvedValue({ data: { why: "unsure" }, calls: [{ usd: 0.0007 }] });
    const a = await judgeCriterion("t", "f", criteria, noVerdict);
    expect(a).toMatchObject({
      pass: false,
      ungraded: true,
      why: "the grader gave no verdict",
      usd: 0.0007,
    });
    const cutOff = vi
      .fn()
      .mockRejectedValue(
        Object.assign(
          new Error("the model used its whole output allowance (600 tokens) before replying"),
          { calls: [{ usd: 0.0004 }] }
        )
      );
    const b = await judgeCriterion("t", "f", criteria, cutOff);
    expect(b).toMatchObject({ pass: false, ungraded: true, usd: 0.0004 });
    expect(b.why).toContain("the grader gave no verdict");
    expect(b.why).toContain("output allowance");
  });
});
