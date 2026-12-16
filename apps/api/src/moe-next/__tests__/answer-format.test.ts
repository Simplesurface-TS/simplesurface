/**
 * Moe's ANSWER FORMAT (LEAD-CONTRACT.md §8.2): the layout skill of the chat kit, loaded into the platform rules. Taste
 * (answer first, one conclusion, one hedge, length, tables) is the character brief; what stays is the layout that keeps
 * a table readable and the citation tags and figures intact.
 */
import { describe, expect, it } from "vitest";
import { MOE, systemPrompt } from "../agent.js";
import { CHAT_KIT } from "../chat-kit.js";

describe("the answer format", () => {
  const prompt = systemPrompt(MOE, "2026-10-08");
  const format = prompt.slice(prompt.indexOf("ANSWER FORMAT"));

  it("asks for a layout that reads, and keeps citation tags and figures as written", () => {
    expect(format).toContain(CHAT_KIT.format.body);
    expect(format).toContain("a blank line before each heading, list and table");
    expect(format).toContain("Citation tags such as [S3.1] or [C2] stay where they are");
  });

  it("keeps the rule it had about the final message, and has dropped the style rules", () => {
    expect(format).toContain("Write the final answer as its own message with no tool calls");
    for (const gone of [
      "250 words",
      "one to three sentences",
      "Bottom line",
      "Hedge once",
      "sources or references list",
    ])
      expect(format).not.toContain(gone);
  });
});
