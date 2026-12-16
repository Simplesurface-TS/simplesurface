// Step 9 test (PROBE-0-BRIEF-2026-09-24.md §7 "Dry wire", §12 step 9). The dry model handler
// (dry/wire.ts) that run.ts's real pipeline calls through -- pointer.ts's actual prompt/reply
// code, not a re-implementation of it.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { installDryWire, uninstallDryWire } from "../dry/wire.js";
import { runLap1Pointer } from "../pointer.js";
import { runChaseBatch } from "../chase.js";
import { PageStore } from "../pages.js";
import { assembleCandidates } from "../bind.js";
import { cutPage } from "../cut.js";
import { Ledger } from "../ledger.js";
import { loadPlan, loadRegistry } from "../plan.js";
import type { Source } from "../types.js";
import type { RankedPassage } from "../rank.js";

const plan = loadPlan();
const registry = loadRegistry();
const corpusPath = join(dirname(fileURLToPath(import.meta.url)), "..", "dry", "corpus.json");
const corpus = JSON.parse(readFileSync(corpusPath, "utf8")) as {
  pages: {
    id: string;
    url: string;
    title: string;
    host: string;
    format: string;
    publishedDate: string;
    text: string;
  }[];
};

function sourceFor(pageId: string, tier: 1 | 2 | 3 | 4 = 2): Source {
  const page = corpus.pages.find((p) => p.id === pageId)!;
  return {
    id: page.id,
    url: page.url,
    title: page.title,
    host: page.host,
    tier,
    format: page.format as "html" | "pdf",
    exaPublished: page.publishedDate,
    textDate: null,
    pageDate: page.publishedDate,
    pageDateFrom: "exa",
    chars: page.text.length,
    readInFull: true,
    convention: "dot-decimal",
    contentSha256: "",
    via: "lap1",
    readMs: 0,
    fetchedAt: new Date().toISOString(),
  };
}
function rankedFor(pageId: string): RankedPassage[] {
  const source = sourceFor(pageId);
  const page = corpus.pages.find((p) => p.id === pageId)!;
  return cutPage(source.id, page.text).map((passage) => ({
    passage,
    source,
    candidates: assembleCandidates(passage, source.convention, registry),
    score: 0,
  }));
}

describe("probe0 dry model: the pointer through the real dry wire", () => {
  afterEach(() => uninstallDryWire());

  it("picks the correct candidate for an ordinary (non-seeded) field", async () => {
    installDryWire();
    const target = plan.targets.find((t) => t.id === "T9")!;
    const field = plan.fields.find((f) => f.id === "market.energy:gas:Q3 2025")!;
    const ranked = rankedFor("S5.1");
    const { picks } = await runLap1Pointer(target, [field], ranked, new Ledger({ capUsd: 1.0 }));
    expect(picks[0]!.valid).toBe(true);
    expect(picks[0]!.candidateId).not.toBeNull();
  });

  it("a seeded distractor field is wrong at lap1, correct at any other stage", async () => {
    installDryWire();
    const target = plan.targets.find((t) => t.id === "T2")!; // europe cost structure
    const field = plan.fields.find((f) => f.id === "market.cost_structure:energy:europe")!;
    const ranked = rankedFor("S1.3");

    const lap1 = await runLap1Pointer(target, [field], ranked, new Ledger({ capUsd: 1.0 }), {
      stage: "lap1",
    });
    expect(lap1.picks[0]!.candidateId).not.toBeNull();
    expect(lap1.picks[0]!.note).toBe("dry: seeded distractor");

    const repick = await runLap1Pointer(target, [field], ranked, new Ledger({ capUsd: 1.0 }), {
      stage: "lap2a",
    });
    expect(repick.picks[0]!.note).toBe("dry: correct");
  });

  it("a seeded lap2a-resolved null field is null at lap1, correct at lap2a", async () => {
    installDryWire();
    const target = plan.targets.find((t) => t.id === "T1")!;
    const field = plan.fields.find((f) => f.id === "market.demand:demand:2025")!;
    const ranked = [...rankedFor("S1.1"), ...rankedFor("S1.2")];

    const lap1 = await runLap1Pointer(target, [field], ranked, new Ledger({ capUsd: 1.0 }), {
      stage: "lap1",
    });
    expect(lap1.picks[0]!.candidateId).toBeNull();
    expect(lap1.picks[0]!.note).toBe("dry: seeded null");

    const lap2a = await runLap1Pointer(target, [field], ranked, new Ledger({ capUsd: 1.0 }), {
      stage: "lap2a",
    });
    expect(lap2a.picks[0]!.candidateId).not.toBeNull();
    expect(lap2a.picks[0]!.note).toBe("dry: correct");
  });

  it("the permanent-gap field is null at every stage", async () => {
    installDryWire();
    const target = plan.targets.find((t) => t.id === "T7")!;
    const field = plan.fields.find((f) => f.id === "market.trade:na_latam:volume")!;
    const ranked = rankedFor("S2.5");

    for (const stage of ["lap1", "lap2a"] as const) {
      const r = await runLap1Pointer(target, [field], ranked, new Ledger({ capUsd: 1.0 }), {
        stage,
      });
      expect(r.picks[0]!.candidateId).toBeNull();
    }
  });
});

describe("probe0 dry model: the chase's scripted search -> read -> point, through the real dry wire", () => {
  afterEach(() => uninstallDryWire());

  it("fills the seeded chase-only field (market.energy:gas:Q1 2026)", async () => {
    installDryWire();
    const field = plan.fields.find((f) => f.id === "market.energy:gas:Q1 2026")!;
    const ledger = new Ledger({ capUsd: 1.0 });
    const result = await runChaseBatch({
      exhibitId: "market.energy",
      gaps: [{ field, attemptsLeft: 2, nearMisses: [] }],
      queriesAlreadyRun: ["TTF natural gas price quarterly average 2025 2026"],
      runResultUrls: [],
      knownUrls: [],
      pageStore: new PageStore(),
      registry,
      ledger,
      affinity: "chase-batch-test",
    });
    expect(result.stopReason).toBe("all-done");
    expect(result.fills).toHaveLength(1);
    expect(result.fills[0]!.fieldId).toBe(field.id);
  });

  it("gives up (no fill) on a batch the dry script has no field for", async () => {
    installDryWire();
    const field = plan.fields.find((f) => f.id === "market.trade:na_latam:volume")!;
    const ledger = new Ledger({ capUsd: 1.0 });
    const result = await runChaseBatch({
      exhibitId: "market.trade",
      gaps: [{ field, attemptsLeft: 2, nearMisses: [] }],
      queriesAlreadyRun: [],
      runResultUrls: [],
      knownUrls: [],
      pageStore: new PageStore(),
      registry,
      ledger,
      affinity: "chase-batch-test-2",
    });
    expect(result.stopReason).toBe("no-tool-call");
    expect(result.fills).toEqual([]);
  });
});
