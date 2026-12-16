// H6: the warn-only claim mismatch on Check a run's "What Moe did".
import { describe, expect, it } from "vitest";
import type { LedgerEntry } from "@simplesurface/shared";
import { claimMismatches } from "../claim-mismatch.js";

const e = (seq: number, x: Partial<LedgerEntry> & Pick<LedgerEntry, "tool" | "outcome">) =>
  ({
    seq,
    what: x.tool,
    ids: {},
    landed: x.outcome === "done",
    pass: "first",
    ...x,
  }) as LedgerEntry;

describe("claimMismatches", () => {
  it("warns on the refused row when the prose says it was placed", () => {
    const entries = [e(1, { tool: "place_on_canvas", outcome: "refused", kind: "table" })];
    expect(claimMismatches("Done. I've placed the table on the canvas.", entries)).toEqual([
      { seq: 1, kind: "claims_done", quote: "I've placed the table on the canvas." },
    ]);
  });

  it("warns on no row when the prose claims something the ledger never held", () => {
    expect(claimMismatches("I drew a picture of the lighthouse.", [])).toEqual([
      { seq: null, kind: "claims_done", quote: "I drew a picture of the lighthouse." },
    ]);
  });

  it("warns the other way when the prose denies what the ledger holds as done", () => {
    const entries = [e(2, { tool: "generate_image", outcome: "done", ids: { image: "i1" } })];
    expect(claimMismatches("I couldn't draw the picture this time.", entries)).toEqual([
      { seq: 2, kind: "denies_done", quote: "I couldn't draw the picture this time." },
    ]);
  });

  it("is quiet when prose and ledger agree, and on sentences about nothing the ledger holds", () => {
    const entries = [
      e(1, { tool: "place_on_canvas", outcome: "done", kind: "note" }),
      e(2, { tool: "put_in_report", outcome: "done", ids: { filing: "f1" } }),
    ];
    expect(
      claimMismatches(
        "I placed a note on the canvas. I added the table to part 3 of the simpledoc. I searched three sources.",
        entries
      )
    ).toEqual([]);
  });

  it("counts pictures placed on the canvas as pictures on the canvas", () => {
    const entries = [e(1, { tool: "place_on_canvas", outcome: "done", kind: "image" })];
    expect(claimMismatches("I've put both pictures on the canvas.", entries)).toEqual([]);
  });
});
