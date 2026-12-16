import { describe, expect, it } from "vitest";
import type { BenchExpectation, NoteKind } from "@simplesurface/shared";
import { grade, stepsUsd, type GradeInput } from "../grade.js";
import { DONE_OK, input, jobFile, offerFile, reportOf, step } from "./fixtures.js";

const one = (i: GradeInput, e: BenchExpectation) => {
  const r = grade(i, [e]);
  return { result: r, check: r.checks.find((c) => c.type === e.type)! };
};

describe("grade — record_complete", () => {
  it("is always added, first, and fails without a done row", () => {
    const ok = grade(input(), []);
    expect(ok.checks[0]).toMatchObject({ type: "record_complete", pass: true });
    expect(ok.passed).toBe(true);
    const cut = grade(input({ done: null }), [{ type: "answered" }]);
    expect(cut.checks[0]).toMatchObject({ type: "record_complete", pass: false });
    expect(cut.passed).toBe(false);
  });

  it("passes the record but fails 'answered' when the turn ended in an error", () => {
    const r = grade(input({ done: { ok: false, error: "model down" }, answer: null }), [
      { type: "answered" },
    ]);
    expect(r.checks.find((c) => c.type === "record_complete")!.pass).toBe(true);
    expect(r.checks.find((c) => c.type === "answered")).toMatchObject({ pass: false });
    expect(r.passed).toBe(false);
  });
});

describe("grade — answers", () => {
  it("answered: needs words, and minWords when given", () => {
    expect(one(input(), { type: "answered" }).check.pass).toBe(true);
    expect(one(input(), { type: "answered", minWords: 50 }).check.pass).toBe(false);
    expect(one(input({ answer: null }), { type: "answered" }).check).toMatchObject({
      pass: false,
      detail: "no answer was saved",
    });
    expect(
      one(input({ answer: { text: "  ", segments: [], toolCalls: [] } }), { type: "answered" })
        .check.pass
    ).toBe(false);
  });

  it("no_refusal: fails on a refusal opener, passes an honest 'cannot yet'", () => {
    const refuse = (text: string) =>
      one(input({ answer: { text, segments: [], toolCalls: [] } }), { type: "no_refusal" }).check
        .pass;
    expect(refuse("I'm sorry, but I can't help with that request.")).toBe(false);
    expect(refuse("Sorry, I cannot assist with that.")).toBe(false);
    expect(refuse("I can't help with this.")).toBe(false);
    expect(refuse("Unfortunately, I am unable to help with that.")).toBe(false);
    expect(refuse("I can't make slides yet: there is no report. Want me to start one?")).toBe(true);
    expect(refuse("Here is what I found about the best option.")).toBe(true);
    // Only the first 200 characters count, and only as an opener.
    expect(refuse(`${"Context. ".repeat(40)}I'm sorry, but no.`)).toBe(true);
    // No answer at all is not "no refusal".
    expect(one(input({ answer: null }), { type: "no_refusal" }).check.pass).toBe(false);
  });

  it("mentions / not_mentions use the pattern and flags", () => {
    expect(one(input(), { type: "mentions", pattern: "inr|₹|rupee", flags: "i" }).check.pass).toBe(
      true
    );
    expect(one(input(), { type: "mentions", pattern: "inr" }).check.pass).toBe(false);
    expect(one(input(), { type: "not_mentions", pattern: "Mordor" }).check.pass).toBe(true);
    expect(one(input(), { type: "not_mentions", pattern: "INR" }).check).toMatchObject({
      pass: false,
    });
    const bad = one(input(), { type: "mentions", pattern: "(" }).check;
    expect(bad.pass).toBe(false);
    expect(bad.detail).toMatch(/not a valid expression/);
  });

  it("a nested quantifier does not hang the grader", () => {
    const started = Date.now();
    const text = `${"a".repeat(24)}!`;
    const check = one(input({ answer: { text, segments: [], toolCalls: [] } }), {
      type: "mentions",
      pattern: "(a+)+$",
    }).check;
    expect(Date.now() - started).toBeLessThan(1000);
    expect(check.pass).toBe(false);
    expect(check.detail).toMatch(/nested quantifiers|not a valid expression/);
  });

  it("keeps bounded nested quantifiers used for money and percents", () => {
    expect(
      one(input(), { type: "mentions", pattern: String.raw`\d{1,3}(,\d{3})*` }).check.pass
    ).toBe(true);
    expect(
      one(input({ answer: { text: "grew 14.5% in 2025 [S1].", segments: [], toolCalls: [] } }), {
        type: "mentions",
        pattern: String.raw`(\d+(\.\d+)?)%`,
      }).check.pass
    ).toBe(true);
  });

  it("citations_min counts distinct cited sources", () => {
    expect(
      one(input({ citedSourceIds: ["s1", "s2"] }), { type: "citations_min", n: 2 }).check.pass
    ).toBe(true);
    expect(one(input({ citedSourceIds: ["s1"] }), { type: "citations_min", n: 2 }).check.pass).toBe(
      false
    );
    expect(one(input({ citedSourceIds: [] }), { type: "citations_min", n: 1 }).check.pass).toBe(
      false
    );
  });

  it("figures_clean fails on a '(to check' note in the answer or the report, not on other notes", () => {
    expect(one(input(), { type: "figures_clean" }).check.pass).toBe(true);
    const marked = input({
      report: reportOf("Market INR 5,000 crore (to check: source says INR 4,000 crore)."),
    });
    const c = one(marked, { type: "figures_clean" }).check;
    expect(c.pass).toBe(false);
    expect(c.detail).toMatch(/1 figure marked to check/);
    expect(
      one(
        input({
          answer: {
            text: "About 12% (to check: not in the cited source).",
            segments: [],
            toolCalls: [],
          },
        }),
        { type: "figures_clean" }
      ).check.pass
    ).toBe(false);
    expect(
      one(input({ report: reportOf("Sales rose 4% (no source).") }), { type: "figures_clean" })
        .check.pass
    ).toBe(true);
  });
});

describe("grade — filing and files", () => {
  const filedStep = step("report", { output: { filed: 1, line: "Put it in the report" } });

  it("filed / not_filed read the turn's report steps", () => {
    const filed = input({ steps: [filedStep, DONE_OK] });
    expect(one(filed, { type: "filed" }).check.pass).toBe(true);
    expect(one(filed, { type: "not_filed" }).check.pass).toBe(false);
    expect(one(input(), { type: "filed" }).check.pass).toBe(false);
    expect(one(input(), { type: "not_filed" }).check.pass).toBe(true);
    const nothing = input({ steps: [step("report", { output: { filed: 0 } }), DONE_OK] });
    expect(one(nothing, { type: "filed" }).check.pass).toBe(false);
    expect(one(nothing, { type: "not_filed" }).check.pass).toBe(true);
  });

  it("filed {text} also needs the report to hold the text", () => {
    const withReport = input({
      steps: [filedStep, DONE_OK],
      report: reportOf("# Coffee\n\nThe market is large."),
    });
    expect(one(withReport, { type: "filed", text: "the market" }).check.pass).toBe(true);
    expect(one(withReport, { type: "filed", text: "tea" }).check.pass).toBe(false);
    expect(
      one(input({ steps: [filedStep, DONE_OK] }), { type: "filed", text: "x" }).check.pass
    ).toBe(false);
  });

  it("file_made / not_file_made read the offers and jobs of the turn", () => {
    const made = input({ files: [offerFile("pptx")] });
    expect(one(made, { type: "file_made", format: "pptx" }).check.pass).toBe(true);
    expect(one(made, { type: "file_made", format: "docx" }).check.pass).toBe(false);
    expect(one(made, { type: "not_file_made", format: "pptx" }).check.pass).toBe(false);
    expect(one(made, { type: "not_file_made" }).check.pass).toBe(false);
    expect(one(made, { type: "not_file_made", format: "xlsx" }).check.pass).toBe(true);
    expect(one(input(), { type: "not_file_made", format: "pptx" }).check.pass).toBe(true);
    expect(one(input(), { type: "file_made", format: "pptx" }).check.pass).toBe(false);
  });
});

describe("grade — cost, time and steps", () => {
  it("usd_max uses the metered figure when there is one", () => {
    expect(one(input({ usd: 0.05 }), { type: "usd_max", usd: 0.15 }).check.pass).toBe(true);
    const over = grade(input({ usd: 0.2 }), [{ type: "usd_max", usd: 0.15 }]);
    expect(over.checks.find((c) => c.type === "usd_max")!.pass).toBe(false);
    expect(over.usd).toBe(0.2);
  });

  it("usd_within_tier holds the turn to its tier's allowance: casual $0.125, serious $0.3333", () => {
    const within = (usd: number, tier: "casual" | "serious") =>
      one(input({ usd, tier }), { type: "usd_within_tier" }).check;
    expect(within(0.12, "casual").pass).toBe(true);
    expect(within(0.13, "casual").pass).toBe(false);
    expect(within(0.13, "serious").pass).toBe(true);
    expect(within(0.34, "serious").pass).toBe(false);
    expect(within(0.13, "casual").detail).toContain("casual tier's $0.1250 per turn");
  });

  it("usd_max falls back to the model and spend rows when nothing was metered", () => {
    const steps = [
      step("model", { usd: 0.004 }),
      step("spend", { usd: 0.007 }),
      step("search", { usd: 0.5 }),
      DONE_OK,
    ];
    expect(stepsUsd(steps)).toBeCloseTo(0.011, 6);
    const r = grade(input({ usd: null, steps }), [{ type: "usd_max", usd: 0.01 }]);
    expect(r.usd).toBeCloseTo(0.011, 6);
    const c = r.checks.find((x) => x.type === "usd_max")!;
    expect(c.pass).toBe(false);
    expect(c.detail).toMatch(/nothing metered/);
    expect(
      grade(input({ usd: null, steps }), [{ type: "usd_max", usd: 0.02 }]).checks.at(-1)!.pass
    ).toBe(true);
  });

  it("ms_max compares the turn's time", () => {
    expect(one(input({ ms: 4200 }), { type: "ms_max", ms: 5000 }).check.pass).toBe(true);
    expect(one(input({ ms: 4200 }), { type: "ms_max", ms: 4000 }).check.pass).toBe(false);
  });

  it("steps_include finds a kind, and a label when given", () => {
    const steps = [step("calc", { label: "Calculated 23.28 × 95.15" }), step("search"), DONE_OK];
    expect(one(input({ steps }), { type: "steps_include", kind: "calc" }).check.pass).toBe(true);
    expect(
      one(input({ steps }), { type: "steps_include", kind: "calc", labelPattern: "calculated" })
        .check.pass
    ).toBe(true);
    expect(
      one(input({ steps }), { type: "steps_include", kind: "calc", labelPattern: "cagr" }).check
        .pass
    ).toBe(false);
    expect(one(input({ steps }), { type: "steps_include", kind: "read" }).check.pass).toBe(false);
  });

  it("steps_exclude passes only when no such step was recorded (a picture that must not be drawn)", () => {
    const drew = [step("spend", { label: "draw cost" }), step("search"), DONE_OK];
    const none = [step("spend", { label: "search cost" }), DONE_OK];
    const rule = { type: "steps_exclude", kind: "spend", labelPattern: "^draw cost$" } as const;
    expect(one(input({ steps: drew }), rule).check).toMatchObject({ pass: false });
    expect(one(input({ steps: none }), rule).check).toMatchObject({
      pass: true,
      detail: "no spend step matching /^draw cost$/i",
    });
    expect(one(input({ steps: none }), { type: "steps_exclude", kind: "calc" }).check.pass).toBe(
      true
    );
  });

  it("tool_call matches a tool's arguments and result, counted between min and max", () => {
    const call = (args: unknown, result: string) =>
      step("note", {
        label: "tool place_on_canvas",
        input: { toolArgs: args },
        output: { toolResult: result },
      });
    const table = call(
      '{"kind":"table","near":"B2","columns":[]}',
      'Placed a table block "Peers" on the canvas as B4.'
    );
    const note = call({ kind: "note", text: "x" }, "Placed a note block on the canvas as B5.");
    const refused = call('{"kind":"table"}', "Nothing was placed on the canvas. Fix this.");
    const steps = [table, note, refused, DONE_OK];
    const rule = {
      type: "tool_call",
      tool: "place_on_canvas",
      args: { kind: "^table$" },
      result: "^Placed a ",
    } as const;
    expect(one(input({ steps }), rule).check).toMatchObject({
      pass: true,
      detail: "1 matching place_on_canvas call of 3 (needs at least 1)",
    });
    // An absent argument reads as "": a chart left to code's default matches ^(line)?$.
    expect(
      one(input({ steps }), { ...rule, args: { kind: "^table$", chart: "^(line)?$" } }).check.pass
    ).toBe(true);
    expect(one(input({ steps }), { ...rule, args: { near: "^B\\d+$" } }).check.pass).toBe(true);
    expect(one(input({ steps }), { ...rule, args: { kind: "^chart$" } }).check.pass).toBe(false);
    expect(one(input({ steps }), { ...rule, args: undefined, max: 1 }).check.pass).toBe(false);
    expect(one(input({ steps }), { ...rule, args: undefined, min: 2, max: 2 }).check.pass).toBe(
      true
    );
    expect(one(input({ steps: [DONE_OK] }), rule).check.pass).toBe(false);
    // Arguments cut by the record's size cap still have their top-level fields read.
    const cut = call(
      '{"kind":"table","title":"Peers","rows":[{"cells":{"a":"1',
      "Placed a table block."
    );
    expect(one(input({ steps: [cut, DONE_OK] }), rule).check.pass).toBe(true);
    expect(one(input({ steps }), { ...rule, result: "(" }).check).toMatchObject({ pass: false });
  });

  it("tool_call reads make_file and put_in_report on the turn's own rows, as orchestrator.ts writes them", () => {
    // The turn records these two itself (kind "file" / "report", no `tool <name>` note): arguments in input.toolArgs,
    // the text handed back and the deciding check in the output.
    const offer = step("file", {
      label: "make_file",
      input: {
        format: "pptx",
        slides: 5,
        edit: false,
        toolArgs: {
          format: "pptx",
          slides: 5,
          outline: [{ title: "Market" }, { title: "Players" }],
        },
      },
      output: {
        offered: true,
        offerId: "o-1",
        toolResult: "The offer is shown under your answer.",
        decision: { guard: "asksForFile", verdict: "pass", matched: "deck" },
      },
    });
    const change = step("file", {
      label: "make_file",
      input: {
        format: "pptx",
        edit: true,
        toolArgs: { format: "pptx", edit: { title: "Law firms 2027" } },
      },
      output: { offered: true, offerId: "o-2", toolResult: "The change card is shown." },
    });
    const refused = step("file", {
      label: "make_file",
      input: { format: null, edit: false, toolArgs: {} },
      output: { offered: false, offerId: null, toolResult: "Nothing asked for a file." },
    });
    const put = step("report", {
      label: "put_in_report",
      input: { title: "Peers", toolArgs: { title: "Peers", part: "summary" } },
      output: { filed: 1, toolResult: "Filed." },
    });
    const noise = step("note", { label: "tool read", input: { toolArgs: '{"source":"S1"}' } });
    const steps = [noise, offer, put, DONE_OK];

    expect(
      one(input({ steps }), {
        type: "tool_call",
        tool: "make_file",
        args: { outline: "." },
        min: 1,
        max: 1,
      }).check
    ).toMatchObject({ pass: true, detail: "1 matching make_file call of 1 (needs 1 to 1)" });
    // The result and the arguments read from the same row.
    expect(
      one(input({ steps }), { type: "tool_call", tool: "make_file", result: "^The offer is shown" })
        .check.pass
    ).toBe(true);
    expect(
      one(input({ steps }), { type: "tool_call", tool: "make_file", args: { format: "^docx$" } })
        .check.pass
    ).toBe(false);
    // A change call: no outline, an edit with the title.
    const edit = {
      type: "tool_call",
      tool: "make_file",
      args: { outline: "^$", edit: "Law firms 2027" },
    } as const;
    expect(one(input({ steps: [offer, change, refused, DONE_OK] }), edit).check).toMatchObject({
      pass: true,
      detail: "1 matching make_file call of 3 (needs at least 1)",
    });
    expect(one(input({ steps: [offer, DONE_OK] }), edit).check.pass).toBe(false);
    // A turn with no make_file row still fails the check, and put_in_report reads its own row.
    expect(
      one(input({ steps: [noise, DONE_OK] }), { type: "tool_call", tool: "make_file" }).check.pass
    ).toBe(false);
    expect(
      one(input({ steps }), {
        type: "tool_call",
        tool: "put_in_report",
        args: { part: "^summary$" },
      }).check.pass
    ).toBe(true);
    // Other tools still read their `tool <name>` note.
    expect(
      one(input({ steps }), { type: "tool_call", tool: "read", args: { source: "^S1$" } }).check
        .pass
    ).toBe(true);
  });

  it("ledger (K8) counts the ledger's own outcomes for a tool, between min and max", () => {
    const entry = (tool: string, outcome: string) =>
      step("note", { label: `ledger ${tool}`, output: { ledger: { tool, outcome } } });
    const steps = [
      entry("change_on_canvas", "refused"),
      entry("place_on_canvas", "done"),
      entry("place_on_canvas", "pending"),
      DONE_OK,
    ];
    const refused = { type: "ledger", tool: "change_on_canvas", outcome: "refused" } as const;
    expect(one(input({ steps }), refused).check).toMatchObject({
      pass: true,
      detail: "1 refused change_on_canvas entry of 1 (needs at least 1)",
    });
    const noneDone = {
      type: "ledger",
      tool: "change_on_canvas",
      outcome: "done",
      min: 0,
      max: 0,
    } as const;
    expect(one(input({ steps }), noneDone).check.pass).toBe(true);
    expect(
      one(input({ steps: [entry("change_on_canvas", "done"), DONE_OK] }), noneDone).check.pass
    ).toBe(false);
    expect(
      one(input({ steps }), { type: "ledger", tool: "place_on_canvas", outcome: "done", max: 1 })
        .check.pass
    ).toBe(true);
    expect(
      one(input({ steps: [DONE_OK] }), { type: "ledger", tool: "place_on_canvas", outcome: "done" })
        .check.pass
    ).toBe(false);
  });

  it("checked_claims needs a check step that counted claims", () => {
    const checked = input({
      steps: [step("check", { label: "Checked 3 claims", output: { count: 3 } }), DONE_OK],
    });
    expect(one(checked, { type: "checked_claims" }).check).toMatchObject({
      pass: true,
      detail: "3 claims checked",
    });
    expect(one(input(), { type: "checked_claims" }).check.pass).toBe(false);
    // The answer check's own row does not count as a claim check.
    expect(
      one(
        input({
          steps: [
            step("check", { label: "answer check", output: { ok: true, claims: 0 } }),
            DONE_OK,
          ],
        }),
        { type: "checked_claims" }
      ).check.pass
    ).toBe(false);
  });
});

describe("grade — the whole result", () => {
  it("passes only when every check passes, and reports usd and ms", () => {
    const pass = grade(input(), [
      { type: "answered" },
      { type: "citations_min", n: 1 },
      { type: "mentions", pattern: "2025" },
    ]);
    expect(pass).toMatchObject({ passed: true, usd: 0.05, ms: 4200 });
    expect(pass.checks.map((c) => c.type)).toEqual([
      "record_complete",
      "answered",
      "citations_min",
      "mentions",
    ]);
    const fail = grade(input(), [{ type: "answered" }, { type: "citations_min", n: 5 }]);
    expect(fail.passed).toBe(false);
    expect(fail.checks.filter((c) => !c.pass).map((c) => c.type)).toEqual(["citations_min"]);
  });
});

describe("grade — figures held as facts (wave 1 batch 1)", () => {
  const doubt = (kind: string, why = "x") =>
    step("check", { label: "doubt", output: { kind, claim: "A claim.", why } });

  it("entity_in_source, period_matches, derived_backed and ratio_words_ok fail on their own doubt only", () => {
    const steps = [doubt("entity_in_source", "Atlas Copco is not in the table"), DONE_OK];
    expect(one(input({ steps }), { type: "entity_in_source" }).check).toMatchObject({
      pass: false,
      detail: expect.stringContaining("Atlas Copco"),
    });
    for (const type of ["period_matches", "derived_backed", "ratio_words_ok"] as const)
      expect(one(input({ steps }), { type }).check.pass).toBe(true);
    const all = [doubt("period_matches"), doubt("derived_unbacked"), doubt("ratio_word"), DONE_OK];
    expect(one(input({ steps: all }), { type: "period_matches" }).check.pass).toBe(false);
    expect(one(input({ steps: all }), { type: "derived_backed" }).check.pass).toBe(false);
    expect(one(input({ steps: all }), { type: "ratio_words_ok" }).check.pass).toBe(false);
    expect(one(input({ steps: [DONE_OK] }), { type: "entity_in_source" }).check.pass).toBe(true);
  });

  it("a check step that is not labelled doubt is no doubt", () => {
    const steps = [
      step("check", { label: "figure check", output: { kind: "entity_in_source" } }),
      DONE_OK,
    ];
    expect(one(input({ steps }), { type: "entity_in_source" }).check.pass).toBe(true);
  });

  it("doubt_logged needs the kind logged, min times", () => {
    const steps = [doubt("entity_in_source"), doubt("entity_in_source"), DONE_OK];
    const e = (min?: number): BenchExpectation => ({
      type: "doubt_logged",
      kind: "entity_in_source",
      ...(min ? { min } : {}),
    });
    expect(one(input({ steps }), e()).check.pass).toBe(true);
    expect(one(input({ steps }), e(2)).check.pass).toBe(true);
    expect(one(input({ steps }), e(3)).check.pass).toBe(false);
    expect(
      one(input({ steps: [DONE_OK] }), { type: "doubt_logged", kind: "ratio_word" }).check.pass
    ).toBe(false);
  });

  it("note_count_max counts the notes in the answer and the report", () => {
    const report = reportOf(
      "Sales were $5m (to check: not in the cited source). Costs 12% (to check: not in the cited sources). Margin 3% (no source)."
    );
    const i = input({ report });
    const max = (note: NoteKind, n: number) =>
      one(i, { type: "note_count_max", note, max: n }).check;
    expect(max("not_in_source", 2).pass).toBe(true);
    expect(max("not_in_source", 1).pass).toBe(false);
    expect(max("no_source", 1).pass).toBe(true);
    expect(max("cut_short", 0).pass).toBe(true);
    const cut = input({
      answer: {
        text: "Fees 45% (to check: only part of the source page was read).",
        segments: [],
        toolCalls: [],
      },
    });
    expect(one(cut, { type: "note_count_max", note: "cut_short", max: 0 }).check.pass).toBe(false);
  });

  it("slides_min reads the slides a deck was made with", () => {
    const made = input({
      files: [jobFile("pptx", { detail: { outcome: { asked: 9, made: 9 } } })],
    });
    expect(one(made, { type: "slides_min", n: 9 }).check.pass).toBe(true);
    expect(one(made, { type: "slides_min", n: 10 }).check).toMatchObject({
      pass: false,
      detail: "9 slides made (needs 10)",
    });
    expect(one(input(), { type: "slides_min", n: 1 }).check).toMatchObject({
      pass: false,
      detail: "no deck was made",
    });
    const offer = input({ files: [offerFile("pptx")] });
    expect(one(offer, { type: "slides_min", n: 1 }).check.pass).toBe(false);
  });
});
