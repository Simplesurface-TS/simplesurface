/**
 * The activity lines the bench used to match by their words (shared nodes.ts nodeOfNote), now content with stable line
 * ids. Composed through the sites' own line builders; the fixtures hold today's words exactly as the code wrote them
 * inline before the switch (run.ts, tools.ts, routes/moe/put-in-report.ts at 3e66350c).
 */
import { runLines } from "../../../moe-next/run.js";
import { toolLines } from "../../../moe-next/tools.js";
import { putStepLines, thisResult } from "../../../routes/moe/put-in-report.js";
import { json, type AreaHarness } from "./harness.js";

export const harness: AreaHarness = {
  area: "lines",
  compose: async () => ({
    "run-lines.txt": json({
      fileReading1: runLines.fileReading(1),
      fileReading3: runLines.fileReading(3),
      fileUnread: runLines.fileUnread("Q3 report.pdf"),
      imageReading1: runLines.imageReading(1),
      imageReading2: runLines.imageReading(2),
      imageUnread: runLines.imageUnread(2),
      researchBudget: runLines.researchBudget(),
      reportBudget: runLines.reportBudget(),
      keptDraft: runLines.keptDraft(),
      hostSlow: runLines.hostSlow(),
    }),
    "tool-lines.txt": json({
      failed: Object.fromEntries(
        [
          "search",
          "read",
          "calculate",
          "place_on_canvas",
          "change_on_canvas",
          "make_file",
          "put_in_report",
          "edit_simpledoc",
          "edit_file",
          "edit_simplesheet",
          "rename_file",
          "read_help",
          "no_such_tool",
        ].map((t) => [t, toolLines.failed(t)])
      ),
      read: toolLines.read("Q3 report.pdf"),
      unread: toolLines.unread("Q3 report.pdf"),
      placed: toolLines.landed({ placed: ["table"], changed: [] }),
      placedMany: toolLines.landed({ placed: ["table", "chart", "image"], changed: [] }),
      changed: toolLines.landed({ placed: [], changed: ["note"] }),
      both: toolLines.landed({ placed: ["table"], changed: ["note", "text"] }),
      nothing: toolLines.landed({ placed: [], changed: [] }),
      offered: toolLines.offered(),
    }),
    "put-in-report.txt": json({ steps: putStepLines(), thisResult: thisResult() }),
  }),
  readAtSite: {
    "prompt:tools.UNKNOWN": {
      file: "moe-next/tools.ts",
      reads: ['defineText("prompt:tools.UNKNOWN"', "unknownToolLine(name)"],
    },
    "prompt:tools.SEARCH_DOWN": {
      file: "moe-next/tools.ts",
      reads: ['defineText("prompt:tools.SEARCH_DOWN"', "searchDownPrompt()"],
    },
    // G3: a search refused, run without a filter, or not available on our account (tools-search-kinds.test.ts).
    "prompt:tools.SEARCH_LINES": {
      file: "moe-next/tools.ts",
      reads: ['defineTable("prompt:tools.SEARCH_LINES"', "searchPrompts()"],
    },
    "copy:tools.SEARCH_LINES": {
      file: "moe-next/tools.ts",
      reads: ['defineTable("copy:tools.SEARCH_LINES"', "searchLines()"],
    },
    // What Moe hears when a tool threw (H1): read in runTool's catch, which no fixture reaches.
    "prompt:tools.FAILED_RETRY": {
      file: "moe-next/tools.ts",
      reads: ['"prompt:tools.FAILED_RETRY"', "fill(failedRetry(), words)"],
    },
    "prompt:tools.FAILED_CHECK_FIRST": {
      file: "moe-next/tools.ts",
      reads: ['"prompt:tools.FAILED_CHECK_FIRST"', "failedMakeFile() : failedCheckFirst(), words)"],
    },
    "prompt:tools.FAILED_MAKE_FILE": {
      file: "moe-next/tools.ts",
      reads: ['"prompt:tools.FAILED_MAKE_FILE"', 'name === "make_file" ? failedMakeFile()'],
    },
  },
};
