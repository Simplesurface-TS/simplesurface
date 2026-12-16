// 2026-09-25: a stored page is cut and bound once (inputs.ts), not once per stage per target.
import { describe, expect, it } from "vitest";
import { inputsOfPage } from "../inputs.js";
import { cutPage } from "../cut.js";
import { assembleCandidates } from "../bind.js";
import { loadRegistry } from "../plan.js";
import type { Source } from "../types.js";

const registry = loadRegistry();
function mkSource(id: string): Source {
  return {
    id,
    url: `https://example.com/${id}`,
    title: "Test page",
    host: "example.com",
    tier: 3,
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
    fetchedAt: "2026-09-25T00:00:00Z",
  };
}
const TEXT =
  "Global containerboard demand reached 188.3 million tonnes in 2022.\n\nEurope accounted for 21% of it in 2023.";

describe("inputs.ts: inputsOfPage", () => {
  it("returns exactly what cut + bind would -- the same passages and candidates, in order", () => {
    const source = mkSource("S1");
    const expected = cutPage("S1", TEXT).map((passage) => ({
      passage,
      source,
      candidates: assembleCandidates(passage, "dot-decimal", registry, { title: "Test page" }),
    }));
    expect(inputsOfPage(source, TEXT, registry)).toEqual(expected);
  });
  it("a second call for the same stored page returns the memoised inputs (no re-cut, no re-bind)", () => {
    const source = mkSource("S2");
    const first = inputsOfPage(source, TEXT, registry);
    expect(inputsOfPage(source, TEXT, registry)).toBe(first);
  });
  it("a different Source object (another run's page) or different text is derived afresh", () => {
    const a = mkSource("S3");
    const first = inputsOfPage(a, TEXT, registry);
    expect(inputsOfPage(mkSource("S3"), TEXT, registry)).not.toBe(first);
    const other = inputsOfPage(a, "Nothing numeric here.", registry);
    expect(other).not.toBe(first);
    expect(other.every((i) => i.candidates.length === 0)).toBe(true);
  });
});
