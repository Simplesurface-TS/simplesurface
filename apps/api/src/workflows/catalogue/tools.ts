/**
 * THE HELPER TOOL ALLOW-LIST, enforced (one of the three things code enforces). A helper is offered a tool only when it
 * is in the shared HELPER_TOOLS list AND its implementation is in `OFFERABLE` here. Nothing else ever reaches a helper:
 * not place_on_canvas, make_file or put_in_report (runAgentTurn is never given their callbacks either), and never a
 * workflow, so a workflow cannot call itself or another.
 *
 * Lane L3: when `gather` exists in moe-next/tools.ts (ToolName, its spec, runToolCall), add it to OFFERABLE.
 */
import { HELPER_TOOLS, type HelperTool } from "@simplesurface/shared";
import type { ToolName } from "../../moe-next/tools.js";

const OFFERABLE: ReadonlySet<HelperTool & ToolName> = new Set<HelperTool & ToolName>([
  "search",
  "read",
  "calculate",
  "gather",
]);

/** The tools a helper actually gets: asked for, on the allow-list, and implemented. */
export function helperTools(asked: readonly string[]): ToolName[] {
  return [...new Set(asked)].filter(
    (t): t is HelperTool & ToolName =>
      (HELPER_TOOLS as readonly string[]).includes(t) && OFFERABLE.has(t as HelperTool & ToolName)
  );
}

/** Asked-for tools the helper will not get (named in the step's trace row, so the draft run shows it). */
export function refusedTools(asked: readonly string[]): string[] {
  const ok = new Set<string>(helperTools(asked));
  return [...new Set(asked)].filter((t) => !ok.has(t));
}
