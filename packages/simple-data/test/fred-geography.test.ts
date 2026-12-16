import { describe, expect, it } from "vitest";
import { buildValidatedGeoMap, resolveGeography } from "../src/fred/geography.js";
import type { FredTagRow } from "../src/fred/types.js";

function tag(name: string, groupId = "geo"): FredTagRow {
  return { name, group_id: groupId, popularity: 0, series_count: 0 };
}

describe("buildValidatedGeoMap", () => {
  it("keeps a table entry whose key is present in the live geo-tag list", () => {
    const { map, droppedEntries } = buildValidatedGeoMap([tag("india"), tag("usa")]);
    expect(map.get("india")).toBe("IND");
    expect(map.get("usa")).toBe("USA");
    expect(droppedEntries).not.toContain("india");
    expect(droppedEntries).not.toContain("usa");
  });

  it("drops a table entry that is NOT present in the live geo-tag list — never keeps a guess", () => {
    // A live vocabulary that is missing "india" entirely (simulates the
    // table having drifted from FRED's real tags).
    const { map, droppedEntries } = buildValidatedGeoMap([tag("usa")]);
    expect(map.has("india")).toBe(false);
    expect(droppedEntries).toContain("india");
  });

  it("is case-insensitive against the live tag list", () => {
    const { map } = buildValidatedGeoMap([tag("India")]);
    expect(map.get("india")).toBe("IND");
  });
});

describe("resolveGeography", () => {
  const liveGeoTags = [tag("india"), tag("usa"), tag("georgia"), tag("korea")];
  const { map } = buildValidatedGeoMap(liveGeoTags);

  it("binds the single mapped country tag on a series", () => {
    expect(resolveGeography([tag("india"), tag("nation", "geot")], map)).toBe("IND");
  });

  it("returns null when a series carries no mapped geography tag at all", () => {
    expect(resolveGeography([tag("employment", "gen")], map)).toBeNull();
  });

  it("returns null (not a guess) when a series carries two distinct mapped countries", () => {
    // The real shape the review flagged: a bilateral series like "US
    // Imports from India" carries both "india" and "usa".
    expect(resolveGeography([tag("india"), tag("usa")], map)).toBeNull();
  });

  it("does not double-count the same country from two different tags", () => {
    // Not a real FRED shape, but the resolver must dedupe by ISO3, not by
    // tag identity, so a future synonym tag can't silently look ambiguous.
    expect(resolveGeography([tag("india"), tag("india")], map)).toBe("IND");
  });

  it("never resolves georgia — the tag is shared with the US state, not a real country/state collision resolved by a distinct tag", () => {
    // Corrected by Gate 2 review (2026-08-21): an earlier version of this
    // table mapped georgia -> GEO on the false belief that FRED tags the US
    // state separately. It doesn't; tag_names=georgia returns both. Kept as
    // a live regression test on the correction, not just an absence.
    expect(resolveGeography([tag("georgia")], map)).toBeNull();
  });

  it("never resolves congo — the tag is a superset of both Republic of the Congo and DR Congo", () => {
    const congoMap = buildValidatedGeoMap([tag("dr congo"), tag("congo")]).map;
    expect(congoMap.has("congo")).toBe(false);
    expect(resolveGeography([tag("congo")], congoMap)).toBeNull();
  });

  it("resolves Puerto Rico, not USA and not a blank — the sovereign-containment fix (Gate 3 review, 2026-08-21)", () => {
    // Third and fourth class of geography error, on the SAME series (PRLF):
    // first, "puerto rico" being absent from the table meant only "usa"
    // registered as a match and the series silently got labelled USA
    // (fixed in the Gate 2 review round). Then, adding "puerto rico" turned
    // that wrong answer into no binding at all — the plain ambiguity rule
    // can't distinguish "territory + its own sovereign" from a genuinely
    // bilateral series ("US Imports from India" carries "india" + "usa"
    // and correctly resolves to neither). PRLF's own tags, live: ["puerto
    // rico", "usa"], geot: ["nation"] — this is the pair the sovereign map
    // exists for.
    const prMap = buildValidatedGeoMap([tag("usa"), tag("puerto rico")]).map;
    expect(prMap.get("puerto rico")).toBe("PRI");
    expect(resolveGeography([tag("puerto rico"), tag("usa"), tag("nation", "geot")], prMap)).toBe(
      "PRI"
    );
  });

  it("resolves Hong Kong and Macao to themselves, not China, when paired with their sovereign's tag", () => {
    const hkMap = buildValidatedGeoMap([tag("china"), tag("hong kong"), tag("macao")]).map;
    expect(resolveGeography([tag("hong kong"), tag("china")], hkMap)).toBe("HKG");
    expect(resolveGeography([tag("macao"), tag("china")], hkMap)).toBe("MAC");
  });

  it("resolves Guam and American Samoa on their own (no co-occurring usa tag in these fixtures)", () => {
    const map2 = buildValidatedGeoMap([tag("guam"), tag("american samoa")]).map;
    expect(resolveGeography([tag("guam")], map2)).toBe("GUM");
    expect(resolveGeography([tag("american samoa")], map2)).toBe("ASM");
  });

  it("still returns null for a genuinely bilateral pair, even though the sovereign map now exists", () => {
    // The exception introduced for Puerto Rico/Hong Kong must not leak into
    // ordinary two-country ambiguity: india+usa is not a listed
    // territory/sovereign pair, so it stays unresolved.
    expect(resolveGeography([tag("india"), tag("usa")], map)).toBeNull();
  });
});
