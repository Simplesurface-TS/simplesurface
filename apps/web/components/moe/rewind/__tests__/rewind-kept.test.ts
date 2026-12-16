import { describe, expect, it } from "vitest";
import type { Filing } from "@simplesurface/shared";
import type { FilingState } from "@/components/moe/filing/types";
import { keptLinesFor, rewindDescription } from "../rewind";

function filing(where: string, over: Partial<Filing> = {}): Filing {
  return {
    entries: [{ where }],
    undone: false,
    ...over,
  } as unknown as Filing;
}
const filed = (f: Filing, earlier?: Filing[]): { filing: FilingState } => ({
  filing: { kind: "filed", key: "k", filing: f, ...(earlier ? { earlier } : {}) },
});

describe("roll back names what stays (f-ch13)", () => {
  it("names the simpledoc change the rolled-back messages made", () => {
    const kept = keptLinesFor([{}, filed(filing("This week's news"))]);
    expect(kept).toEqual(["Added to This week's news"]);
    expect(rewindDescription(2, kept)).toContain("These stay: Added to This week's news.");
  });

  it("leaves out undone filings and counts the turn's earlier ones", () => {
    const kept = keptLinesFor([
      filed(filing("A"), [filing("B"), filing("C", { undone: true })]),
      filed(filing("D", { undone: true })),
    ]);
    expect(kept).toEqual(["Added to B", "Added to A"]);
  });

  it("keeps today's sentence when nothing stays", () => {
    expect(keptLinesFor([{}, { filing: { kind: "pending", key: "k" } }])).toEqual([]);
    expect(rewindDescription(1, [])).toContain(
      "Changes to the simpledoc and files Moe already made stay as they are."
    );
  });

  it("names three and counts the rest", () => {
    const text = rewindDescription(4, ["a", "b", "c", "d", "e"]);
    expect(text).toContain("These stay: a; b; c and 2 more.");
  });
});
