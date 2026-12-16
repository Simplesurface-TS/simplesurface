/**
 * simpleslides pass 2 (16 Nov), the outline stage's Bench content (skill:chat/CHARACTER.md): the analyst's slide count
 * includes the cover, a decision-maker's deck is built toward the decision, and the research asks for the latest data
 * with its date. Code counts a deck as its rows plus the cover (document-agents/pptx.ts deckCount), so "10 slides" made
 * 11 while the brief said "five slides" means five rows. Which slice reads it: Moe's own turn only ("full").
 */
import { describe, expect, it } from "vitest";
import { characterBrief } from "../chat-kit.js";
import { deckCount } from "../../document-agents/pptx.js";

describe("pass 2: the outline stage's words", () => {
  const full = characterBrief("full");

  it("item 2: the analyst's number includes the cover (16 Nov: '10 slides' came out as 11, '10–12' as 13)", () => {
    expect(full).toContain('"ten slides" means the cover and nine rows');
    expect(full).not.toContain('"five slides" means five rows');
    // Nine rows make the ten slides asked for.
    expect(deckCount(Array.from({ length: 9 }))).toBe(10);
  });

  it("item 6: a deck for someone who decides is built toward the decision, with what to approve, hold and gate", () => {
    expect(full).toContain("build the rows the way a board paper is built, toward that decision");
    expect(full).toContain(
      "what to approve now, what to hold, and the conditions or gates that would release what is held"
    );
  });

  it("item 6: slide material is researched from the latest data, each figure with its as-of date", () => {
    expect(full).toContain("Research it from the latest data the sources publish");
    // Review M4: the date the source states, else its publication year; never one Moe makes up.
    expect(full).toContain(
      'give each figure the as-of date its source states ("H1 2026", "at end-2025")'
    );
    expect(full).toContain("where the source states none, its publication year");
    expect(full).toContain("never a date the source does not give");
    expect(full).not.toContain("say what date each figure is as of");
  });

  it("item 6, review M4: a decision deck's options carry only the costs the sources give, and no empty rows", () => {
    expect(full).toContain("the options with the costs the sources give");
    expect(full).toContain(
      "never a cost you cannot cite, and no row the sources would leave empty"
    );
    expect(full).not.toContain("the options and what they cost");
  });

  it("the makers' slice (files, reviews, the slide planner) does not carry these paragraphs", () => {
    const makers = characterBrief("makers");
    expect(makers).not.toContain("board paper");
    expect(makers).not.toContain("the cover and nine rows");
  });
});
