// Source trust groups (CEO ruling 2026-09-25): the global list, the per-topic additions and the
// lookup by registrable domain.
import { describe, expect, it } from "vitest";
import {
  GROUP_ORDER,
  GROUP_WORDS,
  globalSources,
  groupForHost,
  groupForUrl,
  groupRank,
  type SourceEntry,
} from "../sources.js";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadRegistry, loadRegistryById, REGISTRY_PATH } from "../plan.js";

const sectionA = loadRegistryById("section-a");
const sectionB = loadRegistryById("section-b");

describe("groupForHost: the global list", () => {
  it("files the four publishers of the 2026-09-25 run's 13 values as the CEO named them", () => {
    expect(groupForHost("www.kenresearch.com")).toBe("seller");
    expect(groupForHost("www.industryresearch.biz")).toBe("seller");
    expect(groupForHost("www.statista.com")).toBe("trusted");
    expect(groupForHost("www.focus-economics.com")).toBe("trusted");
  });

  it("covers every subdomain of a listed domain, on whole labels only", () => {
    expect(groupForHost("kenresearch.com")).toBe("seller");
    expect(groupForHost("data.worldbank.org")).toBe("trusted");
    expect(groupForHost("comtrade.un.org")).toBe("official");
    expect(groupForHost("www.census.gov")).toBe("official"); // the .gov suffix entry
    expect(groupForHost("energy.ec.europa.eu")).toBe("official");
    expect(groupForHost("notkenresearch.com")).toBe("unknown");
    expect(groupForHost("fun.org")).toBe("unknown"); // not un.org
    expect(groupForHost("fortune.com")).toBe("unknown"); // news, not fortunebusinessinsights.com
  });

  it("reads a host as written: any case, a port or a trailing dot", () => {
    expect(groupForHost("WWW.Statista.COM")).toBe("trusted");
    expect(groupForHost("www.statista.com:443")).toBe("trusted");
    expect(groupForHost("www.statista.com.")).toBe("trusted");
  });

  it("files a shared cloud host only by its full name", () => {
    expect(groupForHost("iea.blob.core.windows.net")).toBe("trusted");
    expect(groupForHost("giecdn.blob.core.windows.net")).toBe("official");
    expect(groupForHost("someone.blob.core.windows.net")).toBe("unknown");
  });

  it("leaves news, trade press and anything unlisted as unknown", () => {
    for (const host of [
      "www.letsrecycle.com",
      "finvaulta.com",
      "www.tradingpedia.com",
      "www.scribd.com",
      "dry.probe0.invalid",
      "",
    ]) {
      expect(groupForHost(host)).toBe("unknown");
    }
  });

  it("groupForUrl reads the host out of a full URL, and an unparseable one is unknown", () => {
    expect(
      groupForUrl(
        "https://www.statista.com/statistics/1090439/global-containerboard-demand/?__sso_cookie_checker=failed"
      )
    ).toBe("trusted");
    expect(
      groupForUrl("https://www.kenresearch.com/industry-reports/global-packaging-paper-market")
    ).toBe("seller");
    expect(groupForUrl("not a url")).toBe("unknown");
  });
});

describe("the global list itself (data/sources.json)", () => {
  it("names every report seller, trusted analyst and price reporting agency the CEO listed", () => {
    const byDomain = new Map(globalSources().map((e) => [e.domain, e.group]));
    const sellers = [
      "kenresearch.com",
      "mordorintelligence.com",
      "imarcgroup.com",
      "grandviewresearch.com",
      "fortunebusinessinsights.com",
      "marketsandmarkets.com",
      "alliedmarketresearch.com",
      "researchandmarkets.com",
      "industryresearch.biz",
      "marketresearchfuture.com",
      "precedenceresearch.com",
      "expertmarketresearch.com",
      "verifiedmarketresearch.com",
      "cognitivemarketresearch.com",
      "businessresearchinsights.com",
      "360iresearch.com",
      "technavio.com",
      "coherentmarketinsights.com",
      "straitsresearch.com",
    ];
    for (const d of sellers) expect(byDomain.get(d), d).toBe("seller");
    for (const d of [
      "mckinsey.com",
      "eiu.com",
      "statista.com",
      "iea.org",
      "oecd.org",
      "imf.org",
      "worldbank.org",
      "focus-economics.com",
    ]) {
      expect(byDomain.get(d), d).toBe("trusted");
    }
    for (const d of ["fastmarkets.com", "argusmedia.com", "icis.com", "euwid-paper.com"])
      expect(byDomain.get(d), d).toBe("official");
  });

  it("gives every entry a group, a note and a bare lowercase domain, each listed once", () => {
    const list = globalSources();
    expect(list.length).toBeGreaterThan(100);
    expect(new Set(list.map((e) => e.domain)).size).toBe(list.length);
    for (const e of list) {
      expect(GROUP_ORDER).toContain(e.group);
      expect(e.note.length).toBeGreaterThan(5);
      expect(e.domain).toMatch(/^[a-z0-9.-]+$/);
    }
  });
});

describe("per-topic additions (Registry.sourceGroups)", () => {
  it("maps section B's tier-2 domains -- LEEM, EFPIA, the Ordre des pharmaciens -- to official", () => {
    expect(groupForHost("www.leem.org", sectionB)).toBe("official");
    expect(groupForHost("www.efpia.eu", sectionB)).toBe("official");
    expect(groupForHost("www.ordre.pharmacien.fr", sectionB)).toBe("official");
    expect(groupForHost("ansm.sante.fr", sectionB)).toBe("official");
  });

  it("applies only to its own topic: section A has no additions, so LEEM is unknown there", () => {
    expect(sectionA.sourceGroups).toBeUndefined();
    expect(groupForHost("www.leem.org", sectionA)).toBe("unknown");
    expect(groupForHost("www.kenresearch.com", sectionA)).toBe("seller"); // the global list still applies
  });

  it("lets the most specific listed domain win", () => {
    const topic = {
      sourceGroups: [
        { domain: "example.com", group: "seller", note: "a seller" },
        { domain: "data.example.com", group: "official", note: "its statistics arm" },
      ] as SourceEntry[],
    };
    expect(groupForHost("www.example.com", topic)).toBe("seller");
    expect(groupForHost("data.example.com", topic)).toBe("official");
    expect(groupForHost("api.data.example.com", topic)).toBe("official");
  });

  it("refuses a topic entry that re-lists a global domain, a bad group, or no note", () => {
    const relist = {
      sourceGroups: [{ domain: "statista.com", group: "official", note: "no" }] as SourceEntry[],
    };
    expect(() => groupForHost("www.statista.com", relist)).toThrow(/already in data\/sources.json/);
    const badGroup = {
      sourceGroups: [{ domain: "x.org", group: "gold", note: "no" }] as unknown as SourceEntry[],
    };
    expect(() => groupForHost("x.org", badGroup)).toThrow(/not one of/);
    const noNote = {
      sourceGroups: [{ domain: "y.org", group: "official", note: " " }] as SourceEntry[],
    };
    expect(() => groupForHost("y.org", noNote)).toThrow(/note/);
    const withScheme = {
      sourceGroups: [{ domain: "https://z.org", group: "official", note: "no" }] as SourceEntry[],
    };
    expect(() => groupForHost("z.org", withScheme)).toThrow(/bare lowercase domain/);
  });
});

describe("loading a registry", () => {
  it("checks its sourceGroups up front, before any paid call", () => {
    const raw = JSON.parse(readFileSync(REGISTRY_PATH, "utf8")) as Record<string, unknown>;
    const path = join(mkdtempSync(join(tmpdir(), "probe0-sources-")), "bad.registry.json");
    writeFileSync(
      path,
      JSON.stringify({
        ...raw,
        sourceGroups: [{ domain: "kenresearch.com", group: "official", note: "re-listed" }],
      })
    );
    expect(() => loadRegistry(path)).toThrow(/already in data\/sources.json/);
  });
});

describe("group order and words", () => {
  it("ranks official, then trusted, then unknown, then seller", () => {
    expect(
      ["seller", "unknown", "official", "trusted"].sort(
        (a, b) => groupRank(a as never) - groupRank(b as never)
      )
    ).toEqual(["official", "trusted", "unknown", "seller"]);
  });

  it("has the review page's plain words for each group", () => {
    expect(GROUP_WORDS).toEqual({
      official: "Official source",
      trusted: "Trusted analyst",
      unknown: "Other source",
      seller: "Report seller: estimate, needs a check",
    });
  });
});
