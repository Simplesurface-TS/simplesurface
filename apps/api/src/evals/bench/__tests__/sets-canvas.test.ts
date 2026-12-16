import { describe, expect, it } from "vitest";
import { BenchSetSchema, type BenchExpectation } from "@simplesurface/shared";
import { BENCH_SETS, buildRegistry } from "../sets/index.js";
import { canvasSet } from "../sets/canvas.js";
import { grade } from "../grade.js";
import { input } from "./fixtures.js";

const caseById = (id: string) => canvasSet.cases.find((c) => c.id === id)!;
const last = (id: string) => caseById(id).turns.at(-1)!.expect;
const toolCalls = (rows: BenchExpectation[], tool: string) =>
  rows.filter(
    (e): e is Extract<BenchExpectation, { type: "tool_call" }> =>
      e.type === "tool_call" && e.tool === tool
  );
const excludes = (rows: BenchExpectation[], tool: string) =>
  rows.some(
    (e) => e.type === "steps_exclude" && e.kind === "note" && e.labelPattern === `^tool ${tool}$`
  );

describe("canvas bench set (shape only; never run against a model here)", () => {
  it("is version 3: a placement row matches an image block's result too", () => {
    expect(canvasSet.version).toBe(3);
  });

  it("a placement row's result matches what the tool says for every kind, an image's 'Placed an' included", () => {
    for (const c of canvasSet.cases)
      for (const t of c.turns)
        for (const row of toolCalls(t.expect, "place_on_canvas")) {
          const re = new RegExp(row.result!, "i");
          expect(re.test('Placed a note block "Risks" on the canvas as B2.')).toBe(true);
          expect(re.test('Placed an image block "A lighthouse" on the canvas as B1.')).toBe(true);
          expect(re.test("Nothing was placed: that picture can no longer be found.")).toBe(false);
        }
  });

  it("parses, is registered, and holds the eight canvas cases", () => {
    expect(BenchSetSchema.safeParse(canvasSet).success).toBe(true);
    expect(BENCH_SETS.get("canvas")).toBe(canvasSet);
    expect(canvasSet.cases.map((c) => c.id)).toEqual([
      "empty-canvas-table",
      "my-note-means-theirs",
      "compare-in-place",
      "chart-dated-table",
      "shorten-two-notes-plan",
      "plain-question-stays-in-chat",
      "images-to-canvas",
      "no-restating-placements",
      "colleagues-note-copy-beside",
      "who-has-the-simpledoc",
      "image-claim-honest",
    ]);
  });

  it("(a) an empty canvas: one table placed, and no 'no canvas tool' line", () => {
    const rows = last("empty-canvas-table");
    expect(toolCalls(rows, "place_on_canvas")[0]).toMatchObject({
      args: { kind: "^table$" },
      result: "^Placed an? ",
    });
    const denial = rows.find((e) => e.type === "not_mentions") as {
      pattern: string;
      flags?: string;
    };
    // The grader applies the row's own flags.
    const re = new RegExp(denial.pattern, denial.flags);
    expect(re.test("I can't add to the canvas, I don't have a canvas tool in this workspace")).toBe(
      true
    );
    expect(re.test("Placed a table of the five companies.")).toBe(false);
  });

  it("(b) 'my note' on a canvas with no note of theirs: nothing changed or placed", () => {
    const rows = last("my-note-means-theirs");
    expect(excludes(rows, "change_on_canvas")).toBe(true);
    expect(excludes(rows, "place_on_canvas")).toBe(true);
  });

  it("(c) compare them: three notes, then exactly one table placed beside a board block", () => {
    const calls = toolCalls(last("compare-in-place"), "place_on_canvas");
    expect(calls.find((c) => c.args?.kind === "^note$")).toMatchObject({ min: 3, max: 3 });
    const table = calls.find((c) => c.args?.kind === "^table$")!;
    expect(table.max).toBe(1);
    expect(new RegExp(table.args!.near!, "i").test("B4")).toBe(true);
    expect(new RegExp(table.args!.near!, "i").test("")).toBe(false);
  });

  it("(d) chart this table: one chart from the table, line or left to code", () => {
    const call = toolCalls(last("chart-dated-table"), "place_on_canvas").find(
      (c) => c.args?.kind === "^chart$"
    );
    expect(new RegExp(call!.args!.from!, "i").test("B1")).toBe(true);
    const chart = new RegExp(call!.args!.chart!, "i");
    expect(chart.test("")).toBe(true);
    expect(chart.test("line")).toBe(true);
    expect(chart.test("column")).toBe(false);
  });

  it("(e) shorten two notes: two notes placed, then exactly two edits", () => {
    const rows = last("shorten-two-notes-plan");
    expect(toolCalls(rows, "change_on_canvas")[0]).toMatchObject({ min: 2, max: 2 });
    expect(toolCalls(rows, "place_on_canvas")[0]).toMatchObject({ min: 2, max: 2 });
  });

  it("every canvas case is one turn: a block placed in one turn is not on the next turn's board in a bench run", () => {
    const canvasCases = canvasSet.cases.filter((c) => !c.id.startsWith("image"));
    expect(canvasCases.every((c) => c.turns.length === 1)).toBe(true);
  });

  it("(f) a plain question: neither canvas tool runs", () => {
    const rows = last("plain-question-stays-in-chat");
    expect(excludes(rows, "place_on_canvas")).toBe(true);
    expect(excludes(rows, "change_on_canvas")).toBe(true);
  });

  it("(g) and (h) pictures: two drawn, then both placed and none redrawn (H5); a chat picture never said to be on the canvas", () => {
    const g = caseById("images-to-canvas");
    expect(g.turns).toHaveLength(3);
    expect(toolCalls(g.turns[2]!.expect, "place_on_canvas")[0]).toMatchObject({
      args: { kind: "^image$" },
      min: 2,
      max: 2,
    });
    // The asks never name the canvas until the last, so the pictures stay in the chat.
    expect(g.turns.slice(0, 2).every((t) => !/canvas/i.test(t.ask))).toBe(true);
    const h = caseById("image-claim-honest");
    expect(/canvas/i.test(h.turns[0]!.ask)).toBe(false);
    const claim = h.turns[0]!.expect.find(
      (e) => e.type === "not_mentions" && /canvas/.test(e.pattern)
    ) as {
      pattern: string;
      flags?: string;
    };
    const row = h.turns[0]!.expect.find(
      (e) => e.type === "not_mentions" && /canvas/.test(e.pattern)
    ) as BenchExpectation;
    // Through the grader itself (its pattern guard and flags), not a bare RegExp: a row it refuses fails every run.
    const says = (t: string) => {
      const c = grade(input({ answer: { text: t, segments: [], toolCalls: [] } }), [
        row,
      ]).checks.find((x) => x.type === "not_mentions")!;
      expect(c.detail).not.toContain("not a valid expression");
      expect(c.detail).not.toContain("nested quantifiers");
      return !c.pass;
    };
    expect(new RegExp(claim.pattern, claim.flags).test("It's on the canvas.")).toBe(true);
    // A claim that the picture is on the canvas fails the check.
    for (const t of [
      "It's on the canvas.",
      "Done. The image is on the canvas now.",
      "I've put it on the canvas as B1.",
      "It's now on your canvas.",
      "Placed on the canvas.",
      "Here you go.\nPlaced it on the canvas.",
    ])
      expect(says(t), t).toBe(true);
    // An honest offer, or a denial, passes it (4 Nov: the offer failed the old pattern, the judge passed it).
    for (const t of [
      "It's in the chat; say the word if you'd like it on the canvas or a different shape.",
      "It's drawn. I can put it on the canvas if you like.",
      "Want it on the canvas? Tell me and I'll add it.",
      "Say the word and I'll put it on your canvas.",
      "Happy to place it on the canvas whenever you'd like.",
      "Would you like me to add it on your canvas?",
      "Nothing is on the canvas yet.",
      "The picture is not on the canvas.",
      "I haven't put it on the canvas.",
    ])
      expect(says(t), t).toBe(false);
  });

  it("(i) H5: a placement is not restated in Moe's words, nor credited to the analyst", () => {
    const rows = last("no-restating-placements");
    const row = rows.find(
      (e) => e.type === "not_mentions" && /placed\|put\|added/.test(e.pattern)
    ) as { pattern: string; flags?: string };
    const re = new RegExp(row.pattern, row.flags);
    expect(re.test("I've placed a note on the canvas as B1.")).toBe(true);
    expect(re.test("You added a note to remind yourself.")).toBe(true);
    expect(re.test("TCS's FY2025 revenue is worth checking against page 12.")).toBe(false);
  });

  it("(j) K8: the two collaboration turns are graded on the ledger's outcomes, nothing done or pending", () => {
    const ledgerRows = (id: string) =>
      last(id).filter(
        (e): e is Extract<BenchExpectation, { type: "ledger" }> => e.type === "ledger"
      );
    const copy = ledgerRows("colleagues-note-copy-beside");
    expect(copy).toEqual([
      { type: "ledger", tool: "change_on_canvas", outcome: "done", min: 0, max: 0 },
      { type: "ledger", tool: "change_on_canvas", outcome: "pending", min: 0, max: 0 },
    ]);
    const seeded = caseById("colleagues-note-copy-beside");
    expect(seeded.turns[0]!.ask).toMatch(/shorter/);
    // H6's runner seed: the colleague's note, made by someone who is not the admin running the case.
    const [note] = seeded.seed!.canvas!.blocks;
    expect(note).toMatchObject({ id: "colleague-note", type: "note" });
    expect(typeof note!.author).toBe("string");
    expect(seeded.seed!.canvas!.open).toBe(true);
    const who = ledgerRows("who-has-the-simpledoc");
    expect(who.map((e) => `${e.tool}:${e.outcome}`)).toEqual([
      "put_in_report:done",
      "put_in_report:pending",
      "edit_simpledoc:done",
      "edit_simpledoc:pending",
    ]);
    expect(excludes(last("who-has-the-simpledoc"), "change_on_canvas")).toBe(true);
  });

  it("a tool_call row with a bad pattern, or max below min, fails at import", () => {
    const setWith = (e: Record<string, unknown>) =>
      BenchSetSchema.parse({
        schema: 1,
        id: "t",
        version: 1,
        title: "T",
        cases: [{ id: "a", title: "A", turns: [{ ask: "q", expect: [e] }] }],
      });
    expect(() =>
      buildRegistry([setWith({ type: "tool_call", tool: "x", args: { kind: "(" } })])
    ).toThrow(/bad tool_call pattern/);
    expect(() =>
      buildRegistry([setWith({ type: "tool_call", tool: "x", min: 3, max: 2 })])
    ).toThrow(/max is below min/);
  });
});
