/**
 * W19 — an analyst stop before an answer must not leave the partial prose in the next turn's history.
 * sayEndedCost persists proseKeptWhenTurnEnds (the summary is stored beside it, not instead of the history text).
 */
import { describe, expect, it } from "vitest";
import { historyFromMessages, proseKeptWhenTurnEnds } from "../harness-turn.js";

const COMPARISON = "Atlas Copco versus Siemens Energy: the stopped comparison of 2026 order books.";

describe("a stopped turn's prose and the next turn's history", () => {
  it("drops the partial comparison, so the next turn's history does not include it", () => {
    const kept = proseKeptWhenTurnEnds({
      analystStopped: true,
      prose: [{ type: "text" as const, text: COMPARISON }],
    });
    const history = historyFromMessages([
      {
        role: "user",
        segments: [{ type: "text", text: "Compare Atlas Copco and Siemens Energy." }],
      },
      { role: "assistant", segments: kept },
    ]);
    expect(history.map((m) => m.text).join("\n")).not.toContain("stopped comparison");
    expect(history.filter((m) => m.role === "assistant")).toEqual([]);
  });

  it("keeps an answer that was already given when the turn failed", () => {
    const kept = proseKeptWhenTurnEnds({
      analystStopped: false,
      prose: [{ type: "text" as const, text: "The share was 18%." }],
    });
    const history = historyFromMessages([
      { role: "user", segments: [{ type: "text", text: "What was the share?" }] },
      { role: "assistant", segments: kept },
    ]);
    expect(history.at(-1)).toEqual({ role: "assistant", text: "[Answer 1]\nThe share was 18%." });
  });
});
