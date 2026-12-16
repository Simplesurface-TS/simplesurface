/**
 * The 19 Oct fix round, filing side: a figure with no source is left out and the filed line says so; two changes to
 * one part become one; each clash is asked in turn, never dropped; a change that did not go in is said; and answers
 * beyond what one filing reads stay unfiled. Real Y.Doc behind a fake port, scripted model: no paid call.
 */
import { describe, expect, it } from "vitest";
import { buildMaterial, MAX_ANSWERS, type ThreadMessage } from "../../update/material.js";
import { SOURCES } from "../../update/__tests__/fixtures.js";
import { answerQuestion, filingNotes, runFiling, undoPlan } from "../engine.js";
import { DOC, model, yReport, type Script } from "./helpers.js";

const SRC = "1. [IEA Global EV Outlook](https://www.iea.org/r) — https://www.iea.org/r";

const report = (market: string, players = "To come") =>
  [
    "# EV Market Report",
    "",
    "Electric cars are a fast-growing share of new-car sales.",
    "",
    "## 1 · Market size",
    "",
    market,
    "",
    "## 2 · Players",
    "",
    players,
    "",
    "## Sources",
    "",
    SRC,
    "",
  ].join("\n");

const THREAD: ThreadMessage[] = [
  {
    sequenceNum: 1,
    role: "user",
    segments: [{ type: "text", text: "How big is the EV market, and who sells most?" }],
    toolCalls: [],
  },
  {
    sequenceNum: 2,
    role: "assistant",
    segments: [
      { type: "text", text: "The global EV market reached $18.2B in 2025" },
      { type: "cite", sourceIds: ["s1"] },
      { type: "text", text: ".\n\nBYD sold 4.3 million cars in 2025" },
      { type: "cite", sourceIds: ["s2"] },
      { type: "text", text: "." },
    ],
    toolCalls: [],
  },
];

async function file(
  r: ReturnType<typeof yReport>,
  planner: Record<string, unknown>,
  extra: Partial<Parameters<typeof runFiling>[0]> & { writer?: Script["writer"] } = {}
) {
  const loaded = await r.port.load(DOC);
  if (!loaded.ok) throw new Error("load");
  const call = model({ planner, writer: extra.writer });
  const out = await runFiling({
    filingId: "fil-1",
    threadId: "t",
    documentId: DOC,
    docTitle: "EV Market Report",
    doc: { json: loaded.json, map: loaded.map, analystEdited: [] },
    material: buildMaterial({ messages: THREAD, sources: SOURCES, documentId: DOC }),
    answerAt: null,
    force: false,
    offerOffPlan: true,
    createdReport: false,
    call,
    port: r.port,
    ...extra,
  });
  return { ...out, call };
}

describe("a figure with no source is left out, and the filed line says so", () => {
  it("a sentence whose figure is in none of the material goes, the rest is filed, and the line says what went", async () => {
    const r = yReport(report("The global EV market was worth $16.1B in 2023 [1]."));
    const { stored } = await file(
      r,
      {
        changes: [
          {
            kind: "append_to_section",
            targetSid: r.sid("1 · Market size"),
            label: "2025 size",
            uses: ["A1"],
          },
        ],
      },
      {
        writer: () => ({
          markdown: "The global EV market reached $18.2B in 2025 [1]. Prices fell 12% in a year.",
          conflicts: [],
        }),
      }
    );
    expect(r.md()).toContain("$18.2B in 2025");
    expect(r.md()).not.toContain("12%");
    // No note inside the report text.
    expect(r.md()).not.toMatch(/\(no source\)|\(to check/);
    expect(stored.filing.notes).toEqual([
      "I left out 1 sentence: its figure had no source. What went: “Prices fell 12% in a year”.",
    ]);
  });

  it("only the clause goes when the sentence still reads without the figure", async () => {
    const r = yReport(report("The global EV market was worth $16.1B in 2023 [1]."));
    const { stored } = await file(
      r,
      {
        changes: [
          {
            kind: "append_to_section",
            targetSid: r.sid("1 · Market size"),
            label: "2025 size",
            uses: ["A1"],
          },
        ],
      },
      {
        writer: () => ({
          markdown:
            "The global EV market reached $18.2B in 2025, with prices down 12% on the year [1].",
          conflicts: [],
        }),
      }
    );
    expect(r.md()).toContain("The global EV market reached $18.2B in 2025");
    expect(r.md()).not.toContain("12%");
    expect(stored.filing.notes).toEqual([
      "I left out 1 phrase: its figure had no source. What went: “with prices down 12% on the year”.",
    ]);
  });

  it("says nothing when nothing was left out", async () => {
    const r = yReport(report("The global EV market was worth $16.1B in 2023 [1]."));
    const { stored } = await file(
      r,
      {
        changes: [
          {
            kind: "append_to_section",
            targetSid: r.sid("1 · Market size"),
            label: "2025 size",
            uses: ["A1"],
          },
        ],
      },
      {
        writer: () => ({
          markdown: "The global EV market reached $18.2B in 2025 [1].",
          conflicts: [],
        }),
      }
    );
    expect(stored.filing.notes).toBeUndefined();
  });
});

describe("two changes to one part are one change", () => {
  it("the second is not dropped: one writer call, one entry, the material of both", async () => {
    const r = yReport(report("The global EV market was worth $16.1B in 2023 [1]."));
    const sid = r.sid("1 · Market size");
    const { stored, call } = await file(
      r,
      {
        changes: [
          { kind: "append_to_section", targetSid: sid, label: "size", uses: ["A1.1"] },
          { kind: "append_to_section", targetSid: sid, label: "BYD", uses: ["A1.2"] },
        ],
      },
      {
        writer: () => ({
          markdown: "The global EV market reached $18.2B in 2025 [1].",
          conflicts: [],
        }),
      }
    );
    expect(stored.filing.entries).toHaveLength(1);
    // One writer call for the one change, and it holds both answers' parts.
    const writers = call.calls.filter((c) => String(c.messages[1]?.content).includes("CHANGE:"));
    expect(writers).toHaveLength(1);
    const prompt = String(writers[0]!.messages[1]?.content);
    expect(prompt).toContain("CHANGE: size");
    expect(r.md()).toContain("$18.2B in 2025");
  });
});

describe("each clash is asked, one at a time", () => {
  const players = "BYD sold 4.0 million cars in 2025 [1].";
  const CONFLICTED = report("The global EV market was worth $16.1B in 2025 [1].", players);
  const planner = (r: ReturnType<typeof yReport>) => ({
    changes: [
      {
        kind: "append_to_section",
        targetSid: r.sid("1 · Market size"),
        label: "size",
        uses: ["A1"],
      },
      { kind: "append_to_section", targetSid: r.sid("2 · Players"), label: "BYD", uses: ["A1"] },
    ],
  });
  const writer = (user: string) =>
    user.includes("CHANGE: BYD")
      ? {
          markdown: "BYD sold 4.3 million cars in 2025 [2].",
          conflicts: [{ existing: "4.0 million", incoming: "4.3 million" }],
        }
      : {
          markdown: "The global EV market reached $18.2B in 2025 [1].",
          conflicts: [{ existing: "$16.1B", incoming: "$18.2B" }],
        };

  it("the second clash waits in the queue, its sentences held out of the write", async () => {
    const r = yReport(CONFLICTED);
    const { stored } = await file(r, planner(r), { writer });
    expect(stored.filing.question).toMatchObject({ existing: { value: "$16.1B" }, answer: null });
    expect(stored.internals.queued).toHaveLength(1);
    expect(stored.internals.queued![0]).toMatchObject({ existing: { value: "4.0 million" } });
    expect(r.md()).not.toContain("$18.2B");
    expect(r.md()).not.toContain("4.3 million");
  });

  it("answering the first asks the second; answering that writes it; nothing is lost", async () => {
    const r = yReport(CONFLICTED);
    const { stored } = await file(r, planner(r), { writer });
    const first = await answerQuestion({ stored, choice: "incoming", port: r.port });
    if (!first.ok) throw new Error(first.error);
    expect(r.md()).toContain("worth $18.2B");
    expect(r.md()).not.toContain("$16.1B");
    // Now the second clash is the question under the answer.
    expect(first.stored.filing.question).toMatchObject({
      existing: { value: "4.0 million" },
      incoming: { value: "4.3 million" },
      answer: null,
    });
    expect(first.stored.internals.queued).toEqual([]);
    expect(first.stored.filing.question!.text).toContain("Which should the simpledoc use?");

    const second = await answerQuestion({ stored: first.stored, choice: "both", port: r.port });
    if (!second.ok) throw new Error(second.error);
    expect(r.md()).toContain("4.0 million");
    expect(r.md()).toContain("4.3 million");
    expect(second.stored.filing.question!.answer).toBe("both");
  });

  it("'existing' on the first still asks the second", async () => {
    const r = yReport(CONFLICTED);
    const { stored } = await file(r, planner(r), { writer });
    const first = await answerQuestion({ stored, choice: "existing", port: r.port });
    if (!first.ok) throw new Error(first.error);
    expect(first.stored.filing.question).toMatchObject({
      existing: { value: "4.0 million" },
      answer: null,
    });
  });

  it("undo takes back every figure answered, not only the last", async () => {
    const r = yReport(CONFLICTED);
    const before = r.md();
    const { stored } = await file(r, planner(r), { writer });
    const first = await answerQuestion({ stored, choice: "incoming", port: r.port });
    if (!first.ok) throw new Error(first.error);
    const second = await answerQuestion({ stored: first.stored, choice: "incoming", port: r.port });
    if (!second.ok) throw new Error(second.error);
    expect(r.md()).toContain("$18.2B");
    expect(r.md()).toContain("4.3 million");
    expect(second.stored.internals.figureChanges).toHaveLength(1);
    const undone = await r.port.undoFiling(DOC, undoPlan(second.stored));
    expect(undone.ok).toBe(true);
    expect(r.md()).not.toContain("$18.2B");
    expect(r.md()).not.toContain("4.3 million");
    expect(r.md()).toContain("$16.1B");
    expect(r.md()).toContain("4.0 million");
    expect(before).toContain("$16.1B");
  });
});

describe("what the filed line says beside it", () => {
  it("names a change that did not go in, and answers that did not fit", () => {
    expect(
      filingNotes({
        leftOut: [],
        replaced: [],
        failed: ["that part changed while Moe was writing"],
        answersRead: 3,
        leftBehind: 0,
      })
    ).toEqual(["I didn't add 1 change: that part changed while Moe was writing."]);
    expect(
      filingNotes({ leftOut: [], replaced: [], failed: [], answersRead: 8, leftBehind: 4 })
    ).toEqual([
      "I added the first 8 of your 12 answers. Use Add everything again for the other 4.",
    ]);
    expect(
      filingNotes({
        leftOut: [],
        replaced: [],
        failed: [],
        answersRead: 8,
        leftBehind: 6,
        nothingAdded: true,
      })
    ).toEqual([]);
    expect(
      filingNotes({
        leftOut: [{ level: "cell", text: "x" }],
        replaced: [{ from: "$2.5m", to: "$2.5m+" }],
        failed: ["a", "b"],
        answersRead: 1,
        leftBehind: 0,
      })
    ).toEqual([
      "I left out 1 table cell: its figure had no source. What went: “x”.",
      "I used the source's own figure, $2.5m+, in place of $2.5m.",
      "I didn't add 2 changes: a; b.",
    ]);
  });

  it("never uses the words an analyst should not read", () => {
    const all = filingNotes({
      leftOut: [{ level: "sentence", text: "x" }],
      replaced: [{ from: "a", to: "b" }],
      failed: ["that part is no longer in the simpledoc"],
      answersRead: 8,
      leftBehind: 2,
    }).join(" ");
    expect(all).not.toMatch(
      /\b(typed|facts?|support|checks?|dropped|traced|verified|tied|untraced|pipeline|tool)\b/i
    );
  });
});

describe("more answers than one filing reads", () => {
  const many = (n: number): ThreadMessage[] =>
    Array.from({ length: n }, (_, i) => [
      {
        sequenceNum: 2 * i + 1,
        role: "user" as const,
        segments: [{ type: "text" as const, text: `Question ${i + 1}?` }],
        toolCalls: [],
      },
      {
        sequenceNum: 2 * i + 2,
        role: "assistant" as const,
        segments: [{ type: "text" as const, text: `Answer number ${i + 1} about the EV market.` }],
        toolCalls: [],
      },
    ]).flat();

  it("reads the oldest eight, stops the watermark after them, and counts what is left", () => {
    const m = buildMaterial({ messages: many(12), sources: SOURCES, documentId: DOC });
    expect(MAX_ANSWERS).toBe(8);
    expect(m.answers).toHaveLength(8);
    expect(m.answers[0]!.markdown).toContain("Answer number 1 ");
    expect(m.answers[7]!.markdown).toContain("Answer number 8 ");
    // Up to the eighth answer (sequence 16): the ninth to twelfth are still unfiled for the next one.
    expect(m.throughSeq).toBe(16);
    expect(m.leftBehind).toBe(4);
    // The next filing starts after it and takes the rest.
    const rest = buildMaterial({
      messages: many(12),
      sources: SOURCES,
      documentId: DOC,
      sinceSeq: m.throughSeq,
    });
    expect(rest.answers).toHaveLength(4);
    expect(rest.leftBehind).toBeUndefined();
  });
});
