/**
 * T12 (error analysis 28 Nov): simpledoc filing changed content. These reproduce the design cases on the filing code
 * as it stood (each failed before the fix) and pin what holds now. No database, no network, no model call: the
 * planner and the writer are scripted (helpers.ts), the simpledoc is a real Y.Doc behind the filing port.
 *
 *  - F1 (staging r6, 28 Nov): "I left out 1 table row: its figure had no source." The 2024 row was sourced [1] in the
 *    answer's sentence, but not in the sentence directly above the table, so the figure check left the row out.
 *  - C8 (live r5, 28 Nov): the filed table lost a row the answer had (the writer dropped it; nothing put it back).
 *  - E1/E3 (18 Nov): a row counted "already there" against text of the part that was not that row.
 *  - E2/E25/E57 (18-26 Nov): a line of citations under the answer's table became a junk row of the filed table.
 *  - F8/F27 (28 Nov): a new part titled "New part".
 */
import { describe, expect, it } from "vitest";
import { markdownToDoc, type SimpleDocJSON } from "@simplesurface/simpledoc";
import { runFiling } from "../engine.js";
import { checkFigures } from "../figure-check.js";
import {
  dropRepeatedUnits,
  restoreAnswerRows,
  separateTableCitations,
} from "../../update/guards.js";
import { partTitleNotDocTitle } from "../../update/engine.js";
import { buildMaterial, type SessionSourceRow, type ThreadMessage } from "../../update/material.js";
import { DOC, ledgerOf, model, yReport } from "./helpers.js";

const MCS = "https://mcscertified.com/the-2025-low-carbon-landscape/";
const SOURCES: SessionSourceRow[] = [
  {
    sourceId: "s1",
    url: MCS,
    title: "MCS: the 2025 low-carbon landscape",
    bodyText:
      "MCS certified 58,176 heat pump installations in 2024. In 2025 there were over 60,000 certified heat pump installations, the most ever for a single year.",
    readStatus: "full",
  },
];

const REPORT = [
  "# Heat pumps in the UK",
  "",
  "An overview of the UK heat pump market.",
  "",
  "## 1 · Market size",
  "",
  "The market grew fast from a low base.",
  "",
  "## Sources",
  "",
].join("\n");

/** One answer of the chat, its text as written (citations as the chat stores them: cite segments). */
function thread(answer: { text: string; cite?: boolean }[]): ThreadMessage[] {
  return [
    {
      sequenceNum: 1,
      role: "user",
      segments: [
        { type: "text", text: "How many heat pumps did MCS certify? Add that to the simpledoc." },
      ],
      toolCalls: [],
    },
    {
      sequenceNum: 2,
      role: "assistant",
      segments: answer.map((p) =>
        p.cite ? { type: "cite", sourceIds: ["s1"] } : { type: "text", text: p.text }
      ),
      toolCalls: [],
    },
  ];
}

async function file(messages: ThreadMessage[], writes: (user: string) => string) {
  const r = yReport(REPORT);
  const loaded = await r.port.load(DOC);
  if (!loaded.ok) throw new Error("load");
  const { stored } = await runFiling({
    filingId: "fil-t12",
    threadId: "t",
    documentId: DOC,
    docTitle: "Heat pumps in the UK",
    doc: { json: loaded.json, map: loaded.map, analystEdited: [] },
    material: buildMaterial({ messages, sources: SOURCES, documentId: DOC }),
    answerAt: null,
    force: true,
    offerOffPlan: false,
    createdReport: false,
    call: model({
      planner: {
        changes: [
          {
            kind: "append_to_section",
            targetSid: r.sid("1 · Market size"),
            label: "Add the MCS installation counts",
            what: "the MCS installation counts",
            uses: ["A1"],
          },
        ],
        offPlan: null,
        next: [],
      },
      writer: (user) => ({ markdown: writes(user), conflicts: [] }),
    }),
    port: r.port,
  });
  return { r, stored };
}

/** The table rows of the simpledoc as the editor reads them (markdown-it, as the simpledoc parses Markdown). */
function rowsOf(md: string): string[][] {
  type N = { type: string; text?: string; content?: N[] };
  const text = (n: N): string =>
    n.type === "text" ? (n.text ?? "") : (n.content ?? []).map(text).join("");
  const out: string[][] = [];
  const walk = (n: N) => {
    if (n.type === "tableRow") out.push((n.content ?? []).map((c) => text(c).trim()));
    (n.content ?? []).forEach(walk);
  };
  walk(markdownToDoc(md) as SimpleDocJSON as N);
  return out;
}

const TABLE = [
  "| Year | MCS-certified installations |",
  "| --- | --- |",
  "| 2024 | 58,176 |",
  "| 2025 | over 60,000 |",
].join("\n");

describe("T12 rows: filing never drops a row of the answer's table", () => {
  it("F1: a row sourced in the answer's sentence, though not directly above the table, goes in, and the line says check it", async () => {
    // The answer: a sourced sentence, then a sentence that cites nothing, then the table (no citation of its own).
    const answer = [
      { text: "MCS certified 58,176 installations in 2024 and over 60,000 in 2025, a record" },
      { text: "", cite: true },
      { text: ".\n\nThe table sets the two years side by side.\n\n" + TABLE },
    ];
    const { r, stored } = await file(thread(answer), (user) => {
      // A writer that writes the answer back as it is.
      const m = /MATERIAL A1\n([\s\S]*?)\n\nSOURCES/.exec(user);
      return m![1]!;
    });
    const rows = rowsOf(r.md());
    expect(rows.map((x) => x[0])).toEqual(["Year", "2024", "2025"]);
    expect(rows[1]![1]).toBe("58,176");
    // Never "I left out 1 table row: its figure had no source." for a row of the answer's table.
    expect(stored.filing.notes?.join(" ") ?? "").not.toMatch(/left out \d+ table row/);
    expect(stored.filing.notes?.join(" ")).toMatch(
      /I kept 2 table rows from the answer as written; the sources cited don't show their figures\. Check the table “Year · MCS-certified installations”\./
    );
  });

  it("C8: a row the writer dropped from the answer's table is put back where it was", async () => {
    const answer = [
      { text: "MCS certified heat pump installations by year" },
      { text: "", cite: true },
      { text: ":\n\n" + TABLE },
    ];
    const { r, stored } = await file(thread(answer), () =>
      // The writer dropped the 2024 row (and kept the caption's citation).
      [
        "MCS certified heat pump installations by year [1]:",
        "",
        TABLE.split("\n")
          .filter((l) => !l.includes("2024"))
          .join("\n"),
      ].join("\n")
    );
    const rows = rowsOf(r.md());
    expect(rows.map((x) => x[0])).toEqual(["Year", "2024", "2025"]);
    // Never silent: the filed line says code put the row back.
    expect(stored.filing.notes).toContain(
      "I put back 1 table row of the answer's tables that the rewrite had left out."
    );
  });

  it("restoreAnswerRows: a writer's extra source column keeps each cell under its own column", () => {
    const written = [
      "| Year | MCS-certified installations | Source |",
      "| --- | --- | --- |",
      "| 2025 | over 60,000 | [1] |",
    ].join("\n");
    const out = restoreAnswerRows(TABLE, written);
    expect(out.restored).toEqual(["| 2024 | 58,176 |"]);
    expect(out.markdown.split("\n")[2]).toBe("| 2024 | 58,176 |  |");
    expect(out.markdown.split("\n")[3]).toBe("| 2025 | over 60,000 | [1] |");
  });

  it("restoreAnswerRows: a row the part already has, and a table the change does not carry, are left alone", () => {
    const part = `Earlier.\n\n${TABLE}`;
    const appended = [
      "| Year | MCS-certified installations |",
      "| --- | --- |",
      "| 2025 | over 60,000 |",
    ].join("\n");
    expect(restoreAnswerRows(TABLE, appended, part).restored).toEqual([]);
    // The part has the 2024 row under another header (a source column added): still the part's, not written twice.
    const sourced =
      "| Year | MCS-certified installations | Source |\n| --- | --- | --- |\n| 2024 | 58,176 | [1] |";
    expect(restoreAnswerRows(TABLE, appended, sourced).restored).toEqual([]);
    expect(restoreAnswerRows(TABLE, "Only a sentence [1].").markdown).toBe("Only a sentence [1].");
  });

  it("E1/E3: a row is a repeat only of the same row in one of the part's tables, never of other text", () => {
    const part = "2025 over 60,000 installations\n\nSome other text of the part.";
    const added = [
      "| Year | Installations |",
      "| --- | --- |",
      "| 2025 | over 60,000 installations |",
    ].join("\n");
    expect(dropRepeatedUnits(added, part)).toEqual({ markdown: added, repeated: [] });
    // The same row in a table of the part is still a repeat (the part keeps it).
    const withTable = `${part}\n\n| Year | Installations |\n| --- | --- |\n| 2025 | over 60,000 installations |`;
    expect(dropRepeatedUnits(`${added}\n| 2026 | 70,000 |`, withTable).repeated).toEqual([
      "| 2025 | over 60,000 installations |",
    ]);
  });

  it("decks and edits keep their check as it was: off the filing, an unsourced row is still left out", () => {
    const md = `By year:\n\n${TABLE}`;
    const ledger = ledgerOf("Nothing about installations here.");
    const off = checkFigures(md, () => ledger);
    expect(off.markdown).not.toContain("58,176");
    const on = checkFigures(md, () => ledger, "", { filing: true });
    expect(on.markdown).toContain("58,176");
    expect(on.unchecked).toHaveLength(2);
    expect(on.leftOut).toEqual([]);
  });
});

describe("T12 junk citation row: a line of citations under a table stays a line of its own", () => {
  const under = `${TABLE}\n[1], [2]\n\nNext paragraph.`;

  it("as written, Markdown reads the line as one more row of the table (the junk row)", () => {
    expect(rowsOf(under).map((x) => x[0])).toEqual(["Year", "2024", "2025", "[1], [2]"]);
  });

  it("separated, the table has its own rows only, and the citations stay", () => {
    const fixed = separateTableCitations(under);
    expect(rowsOf(fixed).map((x) => x[0])).toEqual(["Year", "2024", "2025"]);
    expect(fixed).toContain("\n\n[1], [2]\n");
    // Anything else under a table is left as written.
    expect(separateTableCitations(`${TABLE}\n\nA sentence [1].`)).toBe(
      `${TABLE}\n\nA sentence [1].`
    );
  });

  it("end to end: the filed table carries no row of citations", async () => {
    const answer = [{ text: "MCS counts by year:\n\n" + TABLE + "\n" }, { text: "", cite: true }];
    const { r } = await file(thread(answer), () => `MCS counts by year:\n\n${TABLE}\n[1]`);
    const rows = rowsOf(r.md());
    expect(rows.map((x) => x[0])).toEqual(["Year", "2024", "2025"]);
  });
});

describe('T12 "New part": a new part is never titled by code\'s placeholder', () => {
  it("Add it as a part's what ('new part') is no title: the material's heading is, else Findings", () => {
    const c = {
      kind: "add_section" as const,
      title: "Heat pumps in the UK",
      what: "new part",
      label: "x",
    };
    expect(partTitleNotDocTitle(c, "Heat pumps in the UK")).toBe("Findings");
    expect(
      partTitleNotDocTitle(c, "Heat pumps in the UK", ["## Installer capacity\n\nText [1]."])
    ).toBe("Installer capacity");
    expect(partTitleNotDocTitle({ ...c, what: "installer capacity" }, "Heat pumps in the UK")).toBe(
      "Installer capacity"
    );
  });
});
