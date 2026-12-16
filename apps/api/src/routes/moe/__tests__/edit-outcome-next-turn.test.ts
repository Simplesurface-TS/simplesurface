/**
 * Moe's next turn after an edit: the history (its "[Moe did: …]" line, H2) carries what the editor did, not what Moe
 * said it was changing.
 */
import { describe, expect, it } from "vitest";
import { earlierHistory } from "../../../moe-next/history-did.js";

const text = (t: string) => [{ type: "text" as const, text: t }];
const editRow = (outcome: unknown) => ({
  role: "assistant" as const,
  segments: [],
  toolCalls: [
    {
      name: "edit_file",
      input: { documentId: "d", name: "Q3 plan.docx", changes: 1 },
      output: { outcome },
    },
  ],
});
const turn = (outcome: unknown) => [
  { role: "user" as const, segments: text("shorten the intro in Q3 plan.docx") },
  editRow(outcome),
  { role: "assistant" as const, segments: text("I am shortening the intro now.") },
];
const refused = { status: "refused", count: 0, reasons: ["changed"] };

describe("history after an edit", () => {
  it("a refused edit reads as not changed, on the answer that said it was changing it", () => {
    const h = earlierHistory(turn(refused));
    expect(h).toHaveLength(2);
    expect(h[1]!.text).toContain("I am shortening the intro now.");
    expect(h[1]!.text).toMatch(
      /\[Moe did: the editor's report: the edit to Q3 plan\.docx failed, so nothing in it changed: a paragraph no longer read as Moe gave it/
    );
  });

  it("a failed edit reads as not changed; an applied one says what changed; no report is not confirmed", () => {
    const failed = { status: "failed", count: 0, reasons: ["not_opened"] };
    expect(earlierHistory(turn(failed))[1]!.text).toMatch(
      /the edit to Q3 plan\.docx failed, so nothing in it changed: the file did not open in the editor/
    );
    const applied = { status: "applied", count: 2, rewritten: 2, off: 1 };
    expect(earlierHistory(turn(applied))[1]!.text).toMatch(
      /the editor changed 2 paragraphs of Q3 plan\.docx \(1 did not read back/
    );
    expect(earlierHistory(turn(null))[1]!.text).toMatch(/not confirmed/);
  });

  it("an edit saved behind its answer joins that answer, never the next turn's", () => {
    const h = earlierHistory([
      { role: "user", segments: text("shorten it") },
      { role: "assistant", segments: text("Changing it.") },
      editRow(refused),
      { role: "user", segments: text("thanks") },
      { role: "assistant", segments: text("You are welcome.") },
    ]);
    expect(h[1]!.text).toMatch(/failed, so nothing in it changed/);
    expect(h[3]!.text).toBe("[Answer 2]\nYou are welcome.");
  });
});
