/**
 * R2b, "Add that to the simpledoc.", staging 12–13 Nov: every run wrote into the client briefing what the part already
 * said. after3 (thread eef4f119): the writer, shown "Key numbers" as a list of three bullets, wrote those three back
 * word for word before its two new ones, and the filing's repeat check (whole blocks only) let the five-bullet list
 * through. baseline (0cc7bc20) and after2 (4e3ef7d1) added a second and a third table to "Market size and growth"
 * holding a row the part's table already had, and opened with "The material adds…" / "The material sharpens…".
 * The writer cases are the stored filing.write calls (add-that-record.ts). No database, no network, no model call.
 */
import { describe, expect, it } from "vitest";
import { dropRepeatedUnits } from "../../update/guards.js";
import { TASK, WRITER_SYSTEM } from "../../update/prompts.js";
import { runFiling, undoPlan } from "../engine.js";
import { putLine } from "../../put-in-report.js";
import { buildMaterial, type ThreadMessage } from "../../update/material.js";
import { SOURCES } from "../../update/__tests__/fixtures.js";
import { DOC, model, yReport } from "./helpers.js";
import { AFTER3, BASELINE } from "./add-that-record.js";

describe("what a part already says is not written into it again", () => {
  it("after3: the three bullets Key numbers had go; its two new ones stay, in order", () => {
    const out = dropRepeatedUnits(AFTER3.written, AFTER3.current);
    expect(out.repeated).toHaveLength(3);
    const bullets = out.markdown.split("\n").filter((l) => l.startsWith("- "));
    expect(bullets).toHaveLength(2);
    expect(bullets[0]).toMatch(/^- \*\*Gap to the 2028 target:\*\*/);
    expect(bullets[1]).toMatch(/^- \*\*Possible revised ambition:\*\*/);
    expect(out.markdown).not.toContain("a record at the time");
  });

  it("baseline: the part's DESNZ row goes from the new table; the rows the part lacks stay under their header", () => {
    const out = dropRepeatedUnits(BASELINE.written, BASELINE.current);
    expect(out.repeated).toEqual([
      expect.stringMatching(/^\| DESNZ retrofit installations \| 48,677 \| 51,886 \| \+7% \|/),
    ]);
    expect(out.markdown).toContain(
      "| Measure | 2024 | 2025 | Change | Source | Additional source |"
    );
    expect(out.markdown).toContain("| MCS-certified installations | 58,176 | over 61,000 |");
    expect(out.markdown).toContain("| HPA factory-gate sales | 98,468 | 125,037 |");
    expect(out.markdown).not.toContain("| DESNZ retrofit installations |");
  });

  it("citations and bold aside: the same words cited by another number are the same line", () => {
    const part = "- **2024:** 58,176 MCS-certified, a record at the time [19].";
    const added =
      "- **2024:** 58,176 MCS-certified, a record at the time [[1]](https://x.example/a).\n- New point about 2025 installs [2].";
    const out = dropRepeatedUnits(added, part);
    expect(out.repeated).toHaveLength(1);
    expect(out.markdown).toBe("- New point about 2025 installs [2].");
  });

  it("a table every row of which the part has goes whole, header and rule too", () => {
    const part = "| Measure | 2024 |\n| --- | --- |\n| DESNZ retrofit installations | 48,677 [4] |";
    const added =
      "Intro to a repeated table.\n\n| Measure | 2024 |\n| --- | --- |\n| DESNZ retrofit installations | 48,677 [3] |";
    const out = dropRepeatedUnits(added, part);
    expect(out.markdown).toBe("Intro to a repeated table.");
  });

  it("only word-for-word: a sentence in other words, a sentence of one paragraph shared with new ones, a short line", () => {
    const part = "MCS recorded over 60,000 installations in 2025 [2]. Yes.";
    const added = [
      "MCS counted more than 60,000 installations in 2025 [2].",
      "MCS recorded over 60,000 installations in 2025 [2]. That is a record for a single year [2].",
      "Yes.",
    ].join("\n\n");
    const out = dropRepeatedUnits(added, part);
    expect(out.repeated).toEqual(["MCS recorded over 60,000 installations in 2025 [2]."]);
    expect(out.markdown).toBe(
      [
        "MCS counted more than 60,000 installations in 2025 [2].",
        "That is a record for a single year [2].",
        "Yes.",
      ].join("\n\n")
    );
  });

  it("nothing repeated: the text is returned as written", () => {
    const added = "A new line about something else entirely [1].\n\n\n- an item";
    expect(dropRepeatedUnits(added, "Some other part text, quite different.")).toEqual({
      markdown: added,
      repeated: [],
    });
  });
});

describe("the writer is told what it adds to and who reads it", () => {
  it("an addition is only what the part lacks, and nothing when it lacks nothing", () => {
    expect(TASK.append_to_section).toMatch(/already says/);
    expect(TASK.append_to_section).toMatch(/return empty markdown/);
  });
  it("the material is the chat's, never the simpledoc's subject", () => {
    expect(WRITER_SYSTEM).toMatch(/readers never see it/);
    expect(WRITER_SYSTEM).toMatch(/never about the material/);
  });
});

/* ───────────── the filing, end to end: the line says what was left out ───────────── */

const KEY_NUMBERS = [
  "- Electric cars are a fast-growing share of new-car sales in every major market [1].",
  "- China sells more electric cars than the rest of the world together [1].",
  "- Battery prices kept falling through the year [1].",
].join("\n");

const REPORT = [
  "# EV Market Report",
  "",
  "An overview of the electric car market.",
  "",
  "## 1 · Key numbers",
  "",
  KEY_NUMBERS,
  "",
  "## Sources",
  "",
  "1. [IEA Global EV Outlook](https://www.iea.org/r) — https://www.iea.org/r",
  "",
].join("\n");

const THREAD: ThreadMessage[] = [
  {
    sequenceNum: 1,
    role: "user",
    segments: [{ type: "text", text: "How big is the EV market?" }],
    toolCalls: [],
  },
  {
    sequenceNum: 2,
    role: "assistant",
    segments: [
      { type: "text", text: "The global EV market reached $18.2B in 2025" },
      { type: "cite", sourceIds: ["s1"] },
      { type: "text", text: "." },
    ],
    toolCalls: [],
  },
];

async function addThat(writes: string) {
  const r = yReport(REPORT);
  const before = r.md();
  const loaded = await r.port.load(DOC);
  if (!loaded.ok) throw new Error("load");
  const { stored } = await runFiling({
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
    call: model({
      planner: {
        changes: [
          {
            kind: "append_to_section",
            targetSid: r.sid("1 · Key numbers"),
            label: "Add the 2025 market size",
            what: "the 2025 market size",
            uses: ["A1"],
          },
        ],
        offPlan: null,
        next: [],
      },
      // As after3's writer did: the part's list written back, then the new item.
      writer: () => ({ markdown: writes, conflicts: [] }),
    }),
    port: r.port,
    lead: { briefing: "WORKSPACE BRIEFING.", chat: "Q: How big is the EV market?", asked: [] },
  });
  return { r, stored, before };
}

describe("add that: the filing", () => {
  it("writes the new item once, keeps the part's three, and says how many lines it left out", async () => {
    const { r, stored } = await addThat(
      `${KEY_NUMBERS}\n- The global EV market reached $18.2B in 2025 [1].`
    );
    const md = r.md();
    for (const line of KEY_NUMBERS.split("\n")) {
      const words = line.replace(/^- /, "").replace(/ \[1\]\.$/, "");
      expect(md.split(words).length - 1).toBe(1);
    }
    expect(md).toContain("$18.2B in 2025");
    expect(stored.filing.entries).toHaveLength(1);
    expect(stored.filing.entries[0]).toMatchObject({
      kind: "added_to_part",
      where: "1 · Key numbers",
      repeated: 3,
    });
    expect(putLine(stored.filing)).toContain(
      "added to part 1 · Key numbers (3 lines the part already had left out)"
    );
    // Undo takes out exactly what went in.
    const undone = await r.port.undoFiling(DOC, undoPlan(stored));
    expect(undone).toMatchObject({ ok: true });
    expect(r.md()).not.toContain("$18.2B");
    expect(r.md()).toContain(KEY_NUMBERS.split("\n")[0]);
  });

  it("an addition that is all repeats writes nothing, and says there was nothing new", async () => {
    const { r, stored, before } = await addThat(KEY_NUMBERS);
    expect(stored.filing.entries).toEqual([]);
    expect(r.md()).toBe(before);
    expect(r.writes).toHaveLength(0);
    expect(putLine(stored.filing)).toMatch(/nothing new/i);
  });
});
