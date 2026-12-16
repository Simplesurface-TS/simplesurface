/**
 * Source quality tiering (redesign PR-9) — the pure domain classifier + the
 * cached registry loader (mock db). The end-to-end enforcement (cite drops
 * soft-denied ids) is DB-backed in registry-tools/__tests__/cite-soft-deny.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  classifyDomainTier,
  hostInDomainSet,
  hostnameOf,
  loadSoftDenyDomains,
  loadLowQualityDomains,
  __resetSoftDenyCache,
} from "../source-quality.js";
import type { Database } from "../../db/index.js";

const DENY = new Set(["grandviewresearch.com", "mordorintelligence.com"]);
const LOWQ = new Set(["facebook.com", "pinterest.com"]);

describe("classifyDomainTier", () => {
  it("soft-denies an exact domain match", () => {
    expect(classifyDomainTier("https://grandviewresearch.com/report/x", DENY)).toBe("soft_deny");
  });
  it("soft-denies a subdomain (suffix match) + strips www", () => {
    expect(classifyDomainTier("https://www.grandviewresearch.com/x", DENY)).toBe("soft_deny");
    expect(classifyDomainTier("https://blog.mordorintelligence.com/y", DENY)).toBe("soft_deny");
  });
  it("does NOT soft-deny a lookalike that merely contains the domain", () => {
    // notgrandviewresearch.com must not match grandviewresearch.com.
    expect(classifyDomainTier("https://notgrandviewresearch.com/x", DENY)).toBe("standard");
  });
  it("keeps a primary source standard", () => {
    expect(classifyDomainTier("https://sec.gov/filing", DENY)).toBe("standard");
    expect(classifyDomainTier("https://reservebank.gov.in/stats", DENY)).toBe("standard");
  });
  it("fail-opens (standard) on a malformed URL or empty deny set", () => {
    expect(classifyDomainTier("not a url", DENY)).toBe("standard");
    expect(classifyDomainTier("https://grandviewresearch.com", new Set())).toBe("standard");
  });

  it("classifies a low-quality domain when the optional set is supplied", () => {
    expect(classifyDomainTier("https://www.facebook.com/groups/x", DENY, LOWQ)).toBe("low_quality");
    expect(classifyDomainTier("https://pinterest.com/pin/1", DENY, LOWQ)).toBe("low_quality");
  });
  it("low_quality wins over soft_deny if a domain is in both (stricter first)", () => {
    const both = new Set(["grandviewresearch.com"]);
    expect(classifyDomainTier("https://grandviewresearch.com/x", DENY, both)).toBe("low_quality");
  });
  it("omitting the low-quality set preserves the old 2-arg behaviour exactly", () => {
    // existing callers pass only softDenyDomains — never classify low_quality.
    expect(classifyDomainTier("https://facebook.com/x", DENY)).toBe("standard");
    expect(classifyDomainTier("https://grandviewresearch.com/x", DENY)).toBe("soft_deny");
  });
});

describe("hostInDomainSet", () => {
  it("suffix-matches host + subdomains, strips www, rejects lookalikes", () => {
    expect(hostInDomainSet("https://www.facebook.com/x", LOWQ)).toBe(true);
    expect(hostInDomainSet("https://m.facebook.com/x", LOWQ)).toBe(true);
    expect(hostInDomainSet("https://notfacebook.com/x", LOWQ)).toBe(false);
    expect(hostInDomainSet("garbage", LOWQ)).toBe(false);
  });
});

describe("hostnameOf", () => {
  it("lowercases + strips www; null on malformed", () => {
    expect(hostnameOf("https://WWW.Example.COM/x")).toBe("example.com");
    expect(hostnameOf("garbage")).toBeNull();
  });
});

describe("loadSoftDenyDomains (cached)", () => {
  afterEach(() => {
    __resetSoftDenyCache();
    vi.restoreAllMocks();
  });

  function mockDb(rows: Array<{ domain: string }>, onQuery: () => void): Database {
    return {
      select: () => ({
        from: () => ({
          where: () => {
            onQuery();
            return Promise.resolve(rows);
          },
        }),
      }),
    } as unknown as Database;
  }

  it("loads + caches within the TTL (one query), reloads after it", async () => {
    let queries = 0;
    const db = mockDb([{ domain: "grandviewresearch.com" }], () => (queries += 1));
    const a = await loadSoftDenyDomains(db, { now: 1000 });
    expect(a.has("grandviewresearch.com")).toBe(true);
    await loadSoftDenyDomains(db, { now: 1000 + 60_000 }); // within TTL
    expect(queries).toBe(1);
    await loadSoftDenyDomains(db, { now: 1000 + 6 * 60_000 }); // past TTL
    expect(queries).toBe(2);
  });

  it("fail-soft: a DB error yields an empty set (never mis-tiers)", async () => {
    __resetSoftDenyCache();
    const db = {
      select: () => ({
        from: () => ({
          where: () => Promise.reject(new Error("db down")),
        }),
      }),
    } as unknown as Database;
    const out = await loadSoftDenyDomains(db, { now: 2000 });
    expect(out.size).toBe(0);
  });

  it("loadLowQualityDomains loads + caches on its own key (separate from soft-deny)", async () => {
    let queries = 0;
    const db = mockDb([{ domain: "facebook.com" }], () => (queries += 1));
    const a = await loadLowQualityDomains(db, { now: 5000 });
    expect(a.has("facebook.com")).toBe(true);
    await loadLowQualityDomains(db, { now: 5000 + 60_000 }); // within TTL → cached
    expect(queries).toBe(1);
  });
});
