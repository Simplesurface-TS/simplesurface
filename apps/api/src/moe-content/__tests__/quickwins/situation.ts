/**
 * H3: the words around Moe's situational record. MOE_REACH filled for two turns (every tool offered; the canvas closed
 * and drawing off), the briefing's pictures block, the round line's phrases, the search-down line and how Moe reads a
 * passage of an earlier answer, all through their sites. The run's own lines are read where run.ts builds the turn's
 * messages (research and loop fixtures drive them; the reach test reads the getter calls in the source).
 */
import { MOE, moeReach } from "../../../moe-next/agent.js";
import { formatBriefing, type BriefingInput } from "../../../moe-next/briefing.js";
import { newEvidence } from "../../../moe-next/evidence.js";
import { placeOnCanvas } from "../../../moe-next/canvas.js";
import { reachOf, renderReach } from "../../../moe-next/situation.js";
import { withSearchDownLine } from "../../../moe-next/search-down.js";
import { roundLine, runTool, type Activity, type ToolCtx } from "../../../moe-next/tools.js";
import { questionWithQuotes } from "../../../routes/moe/harness-turn.js";
import { json, type AreaHarness } from "./harness.js";

const BRIEFING: BriefingInput = {
  files: [],
  report: null,
  lastAddedTo: null,
  lastFiledAt: null,
  attention: null,
  canvas: { open: true, blockCount: 1, titles: [] },
  images: [
    { id: "img-1111", alt: "A lighthouse at dusk", onCanvas: true, turn: 1 },
    { id: "img-2222", alt: "A market stall", onCanvas: false, turn: 2 },
  ],
  thread: { exploring: false, answers: 2, nudges: [], questionPending: null },
};

export const harness: AreaHarness = {
  area: "situation",
  compose: async () => ({
    "reach-all.txt": renderReach(moeReach(), reachOf({ tools: MOE.tools, has: () => true })),
    // The canvas tools are offered whatever the canvas's state (H3 follow-up); drawing switched off is named absent.
    "reach-drawing-off.txt": renderReach(
      moeReach(),
      reachOf({ tools: MOE.tools, has: () => true, imageOn: false })
    ),
    "reach-no-editor.txt": renderReach(
      moeReach(),
      reachOf({ tools: MOE.tools, has: (t) => t !== "edit_file" && t !== "generate_image" })
    ),
    // Every reason a tool can be named absent, by its words (prompt:reach.ABSENT): no_canvas and budget are unused today.
    "reach-absent-reasons.txt": renderReach(moeReach(), {
      offered: [],
      absent: [
        { tool: "generate_image", why: "setting_off" },
        { tool: "place_on_canvas", why: "no_canvas" },
        { tool: "edit_file", why: "no_editor" },
        { tool: "generate_image", why: "budget" },
      ],
      cannot: [],
    }),
    "briefing-images.txt": formatBriefing(BRIEFING),
    "round-lines.txt": json(
      [
        [{ name: "search", args: { query: "a" } }],
        [
          { name: "search", args: { query: "a" } },
          { name: "search", args: { query: "b" } },
        ],
        [{ name: "read", args: { source: "" } }],
        [{ name: "calculate", args: { label: "growth" } }],
        // One call a round: the line is cut at 240 characters.
        ...[
          { name: "place_on_canvas", args: { kind: "table" } },
          { name: "place_on_canvas", args: { kind: "note" } },
          { name: "place_on_canvas", args: { kind: "text" } },
          { name: "change_on_canvas", args: {} },
          { name: "make_file", args: {} },
          { name: "put_in_report", args: {} },
          { name: "edit_simpledoc", args: {} },
          { name: "generate_image", args: {} },
          { name: "edit_file", args: {} },
          { name: "edit_simplesheet", args: {} },
          { name: "rename_file", args: {} },
          { name: "read_help", args: { page: "the-canvas" } },
        ].map((c) => [c]),
      ].map((calls) => roundLine(calls, newEvidence()))
    ),
    // A call to a tool the turn did not offer: what Moe hears, the strip's line and the refused entry.
    "not-offered.txt": json(
      await Promise.all(
        ["change_on_canvas", "gather"].map(async (name) => {
          const lines: string[] = [];
          const ctx = {
            ev: newEvidence(),
            offered: new Set(["search"]),
            activity: (a: Omit<Activity, "at">) => lines.push(a.text),
          } as unknown as ToolCtx;
          const r = await runTool(name, "{}", ctx);
          return { name, text: r.text, lines, entry: r.entry };
        })
      )
    ),
    // A block placed while the canvas is closed: it lands, and Moe hears it shows when the canvas is opened.
    "placed-closed.txt": (
      await placeOnCanvas(
        { kind: "note", text: "Two makers lead." },
        newEvidence(),
        async () => ({ ok: true, blockId: "b1", ref: "B1" }),
        true
      )
    ).text,
    "search-down.txt": withSearchDownLine("The market was about $4 billion.", true),
    "answer-passages.txt": [
      questionWithQuotes("Why?", [{ text: "Sales rose." }]),
      questionWithQuotes("Compare these.", [{ text: "Sales rose." }, { text: "Costs fell." }]),
      // Comments on the passages (the box at the highlight), one passage without, and no message beyond them.
      questionWithQuotes("", [
        { text: "Sales rose.", comment: "By how much?" },
        { text: "Costs fell." },
      ]),
    ].join("\n\n"),
  }),
  readAtSite: {
    // simplesheets phase 0: read only for a workbook whose formulas lack results the engine could not compute.
    "prompt:readers.XLSX_NOTES": {
      file: "moe-next/readers/data.ts",
      reads: ["const notes = xlsxNotes();"],
    },
    "prompt:run.BUDGET_LINE": { file: "moe-next/run.ts", reads: ["fill(budgetLine(), {"] },
    // 3.5.3: read only when the sizing step gave angles (run-angles.test.ts checks the words).
    "prompt:run.ANGLES_LINE": { file: "moe-next/run.ts", reads: ["fill(anglesLine(), {"] },
    "prompt:run.NO_MORE_TOOLS": { file: "moe-next/run.ts", reads: ["noMoreTools()"] },
    "prompt:run.FILE_UNREADABLE": { file: "moe-next/run.ts", reads: ["fill(fileUnreadable(), {"] },
    "prompt:run.IMAGE_UNREADABLE": {
      file: "moe-next/run.ts",
      reads: ["fill(imageUnreadable(), { n: String(r.n) })"],
    },
    "copy:run.BOUNDARY_NOTE": {
      file: "moe-next/run.ts",
      reads: ['text: boundaryNote(), line: "budget.boundary"'],
    },
  },
};
