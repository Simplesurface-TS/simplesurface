/**
 * The chat side of the 19 Oct fix round, the pure parts: the storyline in the character brief and what a report has
 * spent.
 * No model call, no database.
 */
import { describe, expect, it } from "vitest";
import { CHAT_KIT, characterBrief } from "../chat-kit.js";
import { jobSpendUsd } from "../../routes/moe/report-spend.js";

describe("the storyline comes first (character brief)", () => {
  it("Moe's own brief asks the questions, shows the parts and their points, and waits for the analyst to agree", () => {
    const full = characterBrief("full");
    expect(full).toContain("show its storyline");
    expect(full).toContain("the parts, and the one point each makes");
    expect(full).toMatch(/write nothing into it until they agree/);
    // A deck: the outline card first, before any searching or writing (C4c: the reason, no tool named).
    expect(full).toMatch(
      /Offer the card first, one row per slide, before any searching, writing or question/
    );
    expect(full).not.toMatch(/make_file/);
    // It says why, in the brief's own voice.
    expect(full).toMatch(/spends their time and money on a guess/);
  });

  it("a step that writes a document does not carry the ask-first paragraph", () => {
    expect(characterBrief("makers")).not.toContain("storyline");
    expect(characterBrief("voice")).not.toContain("storyline");
    expect(CHAT_KIT.character).toContain("storyline");
  });
});

describe("what a report has spent", () => {
  it("counts a finished job at its spend and a running one at what it may still spend", () => {
    expect(jobSpendUsd({ status: "done", spentUsd: "0.42", detail: { signedCapUsd: 3 } })).toBe(
      0.42
    );
    expect(jobSpendUsd({ status: "failed", spentUsd: "0.1", detail: {} })).toBe(0.1);
    // The 40+ slide sign-off counts toward the report while the deck is made.
    expect(jobSpendUsd({ status: "running", spentUsd: "0.5", detail: { signedCapUsd: 3 } })).toBe(
      3
    );
    expect(jobSpendUsd({ status: "running", spentUsd: "0.5", detail: { capUsd: 1.5 } })).toBe(1.5);
    // Past the cap, the true spend.
    expect(jobSpendUsd({ status: "running", spentUsd: "4", detail: { capUsd: 1.5 } })).toBe(4);
    expect(jobSpendUsd({ status: "running", spentUsd: "0.2", detail: null })).toBe(0.2);
  });
});
