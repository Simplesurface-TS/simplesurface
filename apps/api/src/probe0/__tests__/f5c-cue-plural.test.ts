// F5c (2026-09-25): a concept cue word must tolerate a simple plural or singular form, generically
// (no per-word list) -- the registry's gas cue "gas price" did not match a source sentence's "gas
// prices", leaving the measure dimension wrongly absent.
import { describe, expect, it } from "vitest";
import { loadPlan, loadRegistry } from "../plan.js";
import { findConceptTokens } from "../bind.js";
import { cutPage } from "../cut.js";
import { assembleCandidates } from "../bind.js";
import { checkCandidate } from "../check.js";
import type { Source } from "../types.js";

const plan = loadPlan();
const registry = loadRegistry();
const source: Source = {
  id: "S1",
  url: "https://example.com/p",
  title: "Test page",
  host: "example.com",
  tier: 4,
  format: "html",
  exaPublished: null,
  textDate: null,
  pageDate: null,
  pageDateFrom: "none",
  chars: 0,
  readInFull: true,
  convention: "dot-decimal",
  contentSha256: "",
  via: "lap1",
  readMs: 0,
  fetchedAt: "2026-09-24T00:00:00Z",
};
function pick(text: string, raw: string, fieldId: string) {
  for (const p of cutPage("S1", text)) {
    const c = assembleCandidates(p, "dot-decimal", registry, { title: source.title }).find(
      (x) => x.raw === raw
    );
    if (c)
      return checkCandidate(
        plan.fields.find((f) => f.id === fieldId)!,
        c,
        c.bind,
        p,
        source,
        registry,
        p.text
      );
  }
  throw new Error(`no candidate "${raw}"`);
}

describe("F5c: findConceptTokens matches a simple plural or singular form", () => {
  it("a singular registry word matches the plural form in text", () => {
    expect(findConceptTokens("gas prices rose sharply", ["gas price"])).toEqual(["gas price"]);
  });
  it("a plural registry word matches the singular form in text", () => {
    expect(findConceptTokens("the sale was strong", ["sales"])).toEqual(["sales"]);
  });
  it("still matches the exact form written in the registry", () => {
    expect(findConceptTokens("gas price held steady", ["gas price"])).toEqual(["gas price"]);
    expect(findConceptTokens("chemicals costs rose", ["chemicals"])).toEqual(["chemicals"]);
  });
  it("does not match an unrelated word that merely starts the same", () => {
    expect(findConceptTokens("gas pricey deals", ["gas price"])).toEqual([]);
  });
});

describe("F5c: 'gas prices' (plural) binds the field's 'gas price' cue end to end", () => {
  it("a sentence using only the plural form no longer leaves measure wrongly absent", () => {
    const r = pick(
      "European gas prices stood at 41.2 EUR/MWh in Q2 2025.",
      "41.2",
      "market.energy:gas:Q2 2025"
    );
    expect(r.dims.measure.state).toBe("ok");
  });
});
