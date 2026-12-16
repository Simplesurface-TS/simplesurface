/**
 * The chat kit (packages/shared/skills/chat): the voice's role and its two skills parse, stay short, and the format
 * skill is the one text Moe's ANSWER FORMAT and the voice's answer moment both read.
 */
import { describe, expect, it } from "vitest";
import { skillsRoot } from "../../document-agents/skills.js";
import {
  CHAT_KIT,
  characterBrief,
  characterSlices,
  commsMoments,
  readChatKit,
} from "../chat-kit.js";
import { MOE, systemPrompt } from "../agent.js";
import { voiceBrief } from "../voice.js";

const words = (s: string) => s.split(/\s+/).filter(Boolean).length;

/** The voice's one brief before the kit (14 Oct): every call's prompt is shorter now. */
const OLD_BRIEF_WORDS = 494;

describe("the chat kit", () => {
  it("loads from the document kits' root, and both skills parse without problems", () => {
    const kit = readChatKit(skillsRoot()!);
    expect(kit.role.name).toBe("chat");
    expect(kit.role.metadata).toMatchObject({ model: "voice", tools: "none" });
    expect(kit.comms.problems).toEqual([]);
    expect(kit.format.problems).toEqual([]);
    expect(kit.role.problems).toEqual([]);
    expect(kit.character).toBe(CHAT_KIT.character);
  });

  it("the character brief is one file, cut into slices: Moe gets all of it, the voice who Moe is and sounds like, makers the character without asking first", () => {
    const full = characterBrief("full");
    expect(full).toContain("## What stays hard");
    expect(full).toContain("**The reader's decision.**");
    const voice = characterBrief("voice");
    expect(voice).toContain("## How you sound");
    expect(voice).toContain("## Weak and good");
    expect(voice).not.toContain("## What stays hard");
    expect(voice).not.toContain("## What you care about");
    const makers = characterBrief("makers");
    expect(makers).toContain("**True numbers, with sources.**");
    expect(makers).toContain("## Uncertainty and disagreement");
    expect(makers).not.toContain("**The reader's decision.**");
    expect(makers).not.toContain("## What stays hard");
    // Every slice is cut from the file: no sentence of a slice that is not in it.
    for (const slice of [voice, makers])
      for (const line of slice.split("\n").filter(Boolean)) expect(full).toContain(line);
    // The brief says what it says: no word list, no deck-to-slides swap.
    expect(full).not.toMatch(/hallucination|defensible|AI-powered|verified,/i);
  });

  it("a character file without one of its sections throws at load", () => {
    expect(() => characterSlices("# Moe\n\nYou are Moe.\n\n## How you sound\n\nPlain.")).toThrow(
      /no section for/
    );
  });

  // The after-answer check and its sceptic's paragraph went on 12 Nov: comms holds the four line moments, as before it.
  it("stays short: the role under 150 words, comms at most 410 (four moments), format under 140", () => {
    expect(words(CHAT_KIT.role.body)).toBeLessThan(150);
    expect(words(CHAT_KIT.comms.body)).toBeLessThanOrEqual(410);
    expect(words(CHAT_KIT.format.body)).toBeLessThanOrEqual(140);
    for (const m of ["start", "round", "sofar", "outcome", "answer"] as const)
      expect(words(voiceBrief(m))).toBeLessThan(OLD_BRIEF_WORDS + words(characterBrief("voice")));
  });

  it("comms holds the four moments; the format skill is Moe's ANSWER FORMAT", () => {
    for (const moment of ["start:", "round:", "sofar:", "outcome:"])
      expect(CHAT_KIT.comms.body).toContain(moment);
    expect(Object.keys(CHAT_KIT.moments).sort()).toEqual(["outcome", "round", "sofar", "start"]);
    // 12 Nov: no after-answer check; a stored skill that still holds its paragraph has it left out.
    expect(CHAT_KIT.comms.body).not.toMatch(/^check:/m);
    // The chips under an answer are Moe's own (chips.ts): no voice moment writes them.
    expect(CHAT_KIT.comms.body).not.toMatch(/^(suggest|replies):/m);
    const prompt = systemPrompt(MOE, "2026-10-14");
    expect(prompt.slice(prompt.indexOf("ANSWER FORMAT"))).toContain(CHAT_KIT.format.body);
    expect(CHAT_KIT.format.body).not.toMatch(/hallucination|defensible|deck/i);
  });

  it("a missing kit throws before any model call", () => {
    expect(() => readChatKit("/no/such/root")).toThrow(/No AGENT.md/);
  });
});

describe("a stored comms skill from before 22 Oct", () => {
  it("leaves the retired suggest and replies paragraphs out, never adding them to the moment before", () => {
    const body = [
      "check: c",
      "start: s",
      "round: r",
      "sofar: f",
      "outcome: o",
      "suggest: two research questions",
      "replies: three replies",
    ].join("\n\n");
    const moments = commsMoments(body);
    expect(moments.outcome).toBe("outcome: o");
    expect(Object.values(moments).join("\n")).not.toMatch(/research questions|three replies/);
  });
});
