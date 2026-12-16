import { describe, expect, it } from "vitest";
import { runTool, type ToolCtx } from "../tools.js";
import { newEvidence } from "../evidence.js";

function ctx(makeFile: ToolCtx["makeFile"]): ToolCtx & { notes: string[] } {
  const notes: string[] = [];
  return {
    ev: newEvidence(),
    spend: () => {},
    budget: { searches: 0, reads: 0 },
    used: { searches: 0, reads: 0 },
    activity: (a) => notes.push(a.text),
    makeFile,
    notes,
  };
}

describe("make_file tool — the strip's step", () => {
  it("says 'Offered a file' only when an offer was shown", async () => {
    const shown = ctx(async () => ({
      text: "Offered slides.",
      segment: { type: "file_offer", offerId: "o1" },
    }));
    const offered = await runTool("make_file", JSON.stringify({ format: "pptx" }), shown);
    expect(offered.text).toBe("Offered slides.");
    // The turn ledger's entry (H1): an offer shown is done and real.
    expect(offered.entry).toMatchObject({
      tool: "make_file",
      outcome: "done",
      landed: true,
      kind: "pptx",
      ids: { offer: "o1" },
    });
    expect(shown.notes).toEqual(["Offered a file"]);

    // Refused (no report yet): Moe reads why, and the strip shows nothing (14 Oct: it showed "Offered a file" four
    // times on a run where nothing was offered).
    const refused = ctx(async () => ({
      text: "No offer: There's no report in this chat yet.",
      segment: null,
    }));
    const no = await runTool("make_file", JSON.stringify({ format: "pptx" }), refused);
    expect(no.text).toContain("No offer");
    expect(no.entry).toMatchObject({ outcome: "refused", landed: false });
    expect(refused.notes).toEqual([]);
  });
});
