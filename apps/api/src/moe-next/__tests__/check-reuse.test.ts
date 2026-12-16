/**
 * The rewrite round keeps a claim's verdict only for the same words read against the same citations (check.ts repair).
 * Under the coverage rule a sentence with a figure is checked against the mark after it (cite.ts coveringMark); when the
 * rewrite drops that mark, the sentence's old "supported" must not carry over (PR 1073 attack review; records-fb Brent
 * paragraph, research turn 41349496).
 */
import { describe, expect, it, vi } from "vitest";
import type { CallOpts } from "../llm.js";

const replies: unknown[] = [];
vi.mock("../llm.js", () => ({
  chatJSON: vi.fn(async (o: CallOpts) => ({
    data: replies.shift() ?? { results: [], replacements: [] },
    calls: [
      {
        message: { role: "assistant", content: "{}" },
        model: o.model,
        inTok: 1,
        outTok: 1,
        thinkTok: 0,
        usd: 0,
      },
    ],
  })),
}));

import { repair } from "../check.js";
import { extractClaims } from "../cite.js";
import { addPassage, newEvidence, webSource } from "../evidence.js";

describe("the rewrite round's verdicts", () => {
  it("a covered sentence whose mark the rewrite dropped is not carried over as supported", async () => {
    const ev = newEvidence();
    const s = webSource(ev, { url: "https://example.com/oil", title: "Reuters" });
    const p = addPassage(
      ev,
      s,
      "Brent crude futures rose 3.88% to settle at $98.29 a barrel, as investors refocused on supply."
    );
    const answer = `Brent settled at $98.29 a barrel. The election removed all supply risk [${p.id}].`;
    const claims = extractClaims(answer, ev);
    expect(claims.map((c) => c.cites)).toEqual([[p.id], [p.id]]);
    claims[0]!.verdict = "supported";
    claims[1]!.verdict = "unsupported";
    // The rewrite softens the failing sentence and drops its mark: the Brent sentence is no longer covered.
    replies.push({
      replacements: [{ i: claims[1]!.i, text: "The election did not remove supply risk." }],
    });
    const out = await repair(answer, claims, ev, "writer" as never, "checker" as never, () => {});
    const brent = out.claims.find((c) => c.text.startsWith("Brent"))!;
    expect(brent.cites).toEqual([]);
    expect(brent.verdict).not.toBe("supported");
  });

  it("an unchanged sentence with the same citations keeps its verdict", async () => {
    const ev = newEvidence();
    const s = webSource(ev, { url: "https://example.com/oil", title: "Reuters" });
    const p = addPassage(ev, s, "Brent crude futures rose 3.88% to settle at $98.29 a barrel.");
    const answer = `Brent settled at $98.29 a barrel [${p.id}]. Risk is gone [${p.id}].`;
    const claims = extractClaims(answer, ev);
    claims[0]!.verdict = "supported";
    claims[1]!.verdict = "unsupported";
    replies.push({
      replacements: [{ i: claims[1]!.i, text: `Risk remains [${p.id}].` }],
    });
    const out = await repair(answer, claims, ev, "writer" as never, "checker" as never, () => {});
    expect(out.claims.find((c) => c.text.startsWith("Brent"))!.verdict).toBe("supported");
  });
});
