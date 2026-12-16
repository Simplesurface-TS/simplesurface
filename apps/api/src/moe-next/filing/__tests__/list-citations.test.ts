/**
 * #97 — a citation the chat gives once for a whole list (one chip after the block, harness-turn.ts) belongs to every
 * line of that list. Replayed on the local thread of 12 Oct: answer A's lists came out with "(no source)" on each line
 * and a lone line of citations.
 */
import { describe, expect, it } from "vitest";
import { buildMaterial, type SessionSourceRow, type ThreadMessage } from "../../update/material.js";
import { foldListCitations } from "../../update/guards.js";
import { DOC } from "./helpers.js";

const cite = (...sourceIds: string[]) => ({ type: "cite", sourceIds, label: "grounded" });

/** Answer A as stored (parts 1–5; the rest of the list adds nothing here). */
const ANSWER: ThreadMessage = {
  sequenceNum: 2,
  role: "assistant",
  segments: [
    {
      type: "text",
      text: "Here's a market assessment structure, grounded in what I found.\n\n**1. Executive summary**\nKey numbers, the definitional split (narrow AI-native vs. broad AI-influenced), and the strategic read.\n\n**2. Market definition and scope**\nDefine the two service lines: (a) AI-enabled procurement delivery and (b) AI vendor-sourcing advisory",
    },
    cite("s55", "s8"),
    {
      type: "text",
      text: ".\n\n**3. Market size and growth**\n- AI in procurement: ~$3.3B (2025) → $39.2B (2035), ~28% CAGR; other estimates 18.6–42.9% CAGR.\n- Adjacent procurement outsourcing: $6.4B (2023) → $16.1B (2032), ~11% CAGR.\n- AI procurement agents: $662M (2025) → $5.97B (2032), ~35% CAGR.\n",
    },
    cite("s19", "s21", "s20", "s25", "s2"),
    {
      type: "text",
      text: "\n\n**4. Competitive landscape**\n- Leaders (ISG 2025): Accenture, Deloitte, Genpact, GEP, IBM, Infosys, TCS, WNS.\n- Platform-led players: GEP Quantum, Deloitte PAIaaS, WNS Digital Suite.\n- Boutique vendor-neutral AI-sourcing advisors (Olyra, AIQ, Volorai).\n",
    },
    cite("s11", "s13", "s53", "s12", "s55", "s56", "s57"),
    {
      type: "text",
      text: "\n\n**5. Technology landscape and adoption**\nAdoption surveys: 92% of CPOs assessing GenAI",
    },
    cite("s14"),
    { type: "text", text: "; 94% use GenAI weekly but only 4% at scale" },
    cite("s18"),
    { type: "text", text: "; 60%+ piloting AI, up from 25% in 2022" },
    cite("s2"),
    { type: "text", text: "." },
  ],
  toolCalls: [],
};

const IDS = ["s55", "s8", "s19", "s21", "s20", "s25", "s2", "s11", "s13", "s53", "s12"];
const SOURCES: SessionSourceRow[] = [...IDS, "s56", "s57", "s14", "s18"].map((id) => ({
  sourceId: id,
  url: `https://example.com/${id}`,
  title: `Source ${id}`,
  excerpt: null,
  bodyText: null,
}));

const material = () =>
  buildMaterial({ messages: [ANSWER], sources: SOURCES, documentId: DOC, onlySeqs: new Set([2]) });

describe("a citation given once for a whole list", () => {
  it("goes on every line of the list in the answer's text, never on a line of its own", () => {
    const md = material().answers[0]!.markdown;
    const lines = md.split("\n").filter((l) => l.startsWith("- "));
    const sizes = lines.filter((l) => l.includes("CAGR"));
    expect(sizes).toHaveLength(3);
    for (const l of sizes) expect(l).toMatch(/CAGR \[\d+(, \d+){4}\]\.$/);
    const players = lines.filter((l) => !l.includes("CAGR"));
    expect(players).toHaveLength(3);
    for (const l of players) expect(l).toMatch(/[\w)] \[\d+(, \d+){6}\]\.$/);
    expect(md).not.toMatch(/^\s*\[\d/m);
  });
});

describe("foldListCitations (what the writer returns)", () => {
  it("puts a paragraph or item of citations only on each item above it", () => {
    expect(foldListCitations("- a $1B\n- b $2B\n\n[3], [5]\n\nNext.").markdown).toBe(
      "- a $1B [3], [5]\n- b $2B [3], [5]\n\nNext."
    );
    expect(foldListCitations("- a\n- b [2]\n- [3]").markdown).toBe("- a [3]\n- b [2]");
    expect(foldListCitations("Prose [1].\n\n[2]").folded).toBe(0);
  });
});
