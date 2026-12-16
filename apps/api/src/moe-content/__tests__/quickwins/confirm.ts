/**
 * H4: every action confirmed, and Stop means stop. Every output the H4 keys reach: what Moe hears when the page did
 * not make a block (each reason) or has not confirmed it, the strip's "not made" lines, what Moe hears when its call
 * did not run because the turn was stopped (through the real tool round), and a stopped turn's receipt with and
 * without anything landed. The confirm wait and the out-of-time line are read at their sites.
 */
import type { LedgerEntry } from "@simplesurface/shared";
import { pageSaidText } from "../../../moe-next/canvas.js";
import { newEvidence } from "../../../moe-next/evidence.js";
import { stoppedReceipt } from "../../../moe-next/receipt.js";
import { runTool, toolLines, type ToolCtx } from "../../../moe-next/tools.js";
import { TurnStopped } from "../../../moe-next/turn-guard.js";
import { json, type AreaHarness } from "./harness.js";

const PLACED = 'Placed a table block "Peers" on the canvas as B3.';

const entry = (e: Partial<LedgerEntry> & Pick<LedgerEntry, "tool" | "outcome">, i: number) =>
  ({
    what: e.tool,
    ids: {},
    landed: e.outcome === "done",
    seq: i + 1,
    pass: "first",
    ...e,
  }) as LedgerEntry;

async function stoppedCall(): Promise<unknown> {
  const ctx: ToolCtx = {
    ev: newEvidence(),
    spend: () => undefined,
    budget: { searches: 1, reads: 1 },
    used: { searches: 0, reads: 0 },
    activity: () => undefined,
    guard: async () => {
      throw new TurnStopped();
    },
  };
  return runTool("edit_simpledoc", JSON.stringify({ ops: [] }), ctx);
}

export const harness: AreaHarness = {
  area: "confirm",
  compose: async () => ({
    "page-said.json": json({
      gone: pageSaidText(PLACED, { confirm: "b1", said: "skipped", why: "gone" }),
      changed: pageSaidText(PLACED, { confirm: "b1", said: "skipped", why: "changed" }),
      refused: pageSaidText(PLACED, { confirm: "b1", said: "skipped", why: "refused" }),
      pending: pageSaidText(PLACED, { confirm: "b1", said: null }),
      applied: pageSaidText(PLACED, { confirm: "b1", said: "applied" }),
    }),
    "canvas-skipped.json": json({
      placed: toolLines.skipped("place_on_canvas", "table"),
      changed: toolLines.skipped("change_on_canvas", "note"),
    }),
    "stopped-call.json": json(await stoppedCall()),
    "stopped-receipt.json": json({
      landed: stoppedReceipt(
        [
          entry({ tool: "place_on_canvas", outcome: "done", kind: "table", onCanvas: true }, 0),
          entry({ tool: "edit_simpledoc", outcome: "done" }, 1),
          entry({ tool: "weekly_digest", outcome: "done", what: "Weekly digest" }, 2),
          entry({ tool: "change_on_canvas", outcome: "pending", kind: "note" }, 3),
          entry({ tool: "put_in_report", outcome: "refused", reason: "stopped" }, 4),
        ].map((e, i) => ({ ...e, seq: i + 1 }))
      ),
      none: stoppedReceipt([entry({ tool: "edit_simpledoc", outcome: "refused" }, 0)]),
    }),
  }),
  readAtSite: {
    // Read where a placement or change waits for the page (canvas-confirm.test drives it).
    "setting:canvas.confirm_wait_ms": {
      file: "routes/moe/canvas-placement.ts",
      reads: ["opts.confirm.wait(confirm, confirmWaitMs())"],
    },
    // Under an answer kept when the turn's deadline stopped it (run-deadline-draft.test drives it).
    "copy:run.OUT_OF_TIME_LINE": {
      file: "moe-next/run.ts",
      reads: ["outOfTime: () => outOfTimeLine()", "*${runLines.outOfTime()}*"],
    },
  },
};
