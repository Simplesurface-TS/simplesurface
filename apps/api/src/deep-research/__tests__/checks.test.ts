// Deep research's Check targets. The headline test replays a recorded section (services/research-loop/fixtures,
// section-c: India electric two-wheelers) through the PORTED number check: the old engine's markdown-link citations
// rewritten to Moe's passage ids, the pages put in an evidence store as gather would, and the grade must come out
// exactly as the old engine's grader pins it (free-form/__tests__/fixtures.test.ts: 68 numbers, 66 found, 2 to check).
import { afterEach, describe, expect, it } from "vitest";
import { cutNotFound } from "../../free-form/not-found.js";
import {
  EMPTY_SNAPSHOT,
  withContentScope,
  __clearDeriveMemoForTests,
} from "../../moe-content/store.js";
import {
  addPassage,
  calcSource,
  newEvidence,
  webSource,
  type EvidenceStore,
} from "../../moe-next/evidence.js";
import { DEEP_CHECKS } from "../checks/index.js";
import { loadRecorded, oldGrade } from "../evals/replay.js";
import { checkTarget, type CheckContext } from "../../workflows/catalogue/checks.js";
import { NOOP_TURN_RECORD } from "../../moe-next/trace.js";
import { numberGrade } from "../checks/number-grade.js";
import { evidenceFromCited, idResolver, pagesFromEvidence } from "../checks/evidence-pages.js";

afterEach(() => __clearDeriveMemoForTests());

describe("number_grade: the old engine's grade, on Moe's evidence", () => {
  // Skipped in the public repository: it replays recorded third-party pages that are not redistributed.
  it.skip("replays section-c exactly as the old engine grades it (68 numbers, 66 found, 2 to check)", () => {
    const rec = loadRecorded("section-c");
    const { ev, markdown: md } = rec;
    expect(md).not.toMatch(/\]\(https?:/);
    expect(md).toMatch(/\[S\d+(?:, S\d+)*\]/);
    // The old path: links, the loop's sources, pages by URL.
    const before = oldGrade(rec);

    // The new path: passage ids, the store's pages.
    const now = numberGrade(cutNotFound(md).markdown, ev);
    expect(now.summary).toEqual(before);
    expect(now.summary).toMatchObject({ numbers: 68, found: 66, checkThis: 2 });
    expect(now.graded.filter((g) => g.state === "check_this").map((g) => g.written)).toEqual([
      "14.16%",
      "16.10%",
    ]);
    expect(now.graded.find((g) => g.state === "found")?.label).toBe("Confirmed");
    expect(now.graded.find((g) => g.state === "check_this")?.label).toBe("To check");
  });

  it("keeps lakh and crore: 11.5 lakh is found on a page that writes 11,50,790", () => {
    const ev = newEvidence();
    const s = webSource(ev, { url: "https://example.in/e2w", title: "E2W sales" });
    ev.setPage(s.id, "Electric two-wheeler sales in FY2025 were 11,50,790 units, up 21%.", {
      state: "full",
      how: "search",
    });
    const r = numberGrade(
      `Electric two-wheeler sales reached 11.5 lakh units in FY2025 [${s.id}].`,
      ev
    );
    expect(r.summary).toMatchObject({ numbers: 1, found: 1 });
    expect(["equivalent", "rounded"]).toContain(r.graded[0]!.match);
  });

  it("finds a worked-out figure on the calculation it cites", () => {
    const ev = newEvidence();
    const c = calcSource(ev, {
      expression: "(640 / 180) ^ (1 / 3) - 1",
      result: "0.5262",
      label: "CAGR",
      percent: "52.62%",
    });
    const r = numberGrade(`Sales grew at a CAGR of 52.62% over three years [${c.id}].`, ev);
    expect(r.summary).toMatchObject({ numbers: 1, found: 1 });
  });

  it("flags a number with no citation, and its thresholds, words and counted doubts are bench content", () => {
    const ev = newEvidence();
    const md = "Sales were 4,200 units in 2024.";
    expect(numberGrade(md, ev).graded[0]).toMatchObject({
      state: "check_this",
      codes: ["no_citation"],
      doubts: ["No source is cited for this number."],
    });
    const scope = (drafts: [string, unknown][]) => ({
      snap: EMPTY_SNAPSHOT,
      drafts: new Map(drafts),
      draftOf: "test",
    });
    const reworded = withContentScope(
      scope([
        ["copy:check.number_grade.DOUBTS", { no_citation: "Nothing cites this." }],
        ["copy:check.number_grade.STATES", { found: "OK", check_this: "Look again" }],
      ]),
      () => numberGrade(md, ev).graded[0]
    );
    expect(reworded).toMatchObject({ doubts: ["Nothing cites this."], label: "Look again" });
    const notCounted = withContentScope(
      scope([["rule:check.number_grade.COUNTED", "not_on_page"]]),
      () => numberGrade(md, ev)
    );
    expect(notCounted.graded[0]).toMatchObject({ state: "found", codes: ["no_citation"] });
  });

  it("gate mode holds a section under its found bar; flag mode is the workflow's, never the check's", () => {
    const ev = newEvidence();
    const s = webSource(ev, { url: "https://example.com/a", title: "A" });
    ev.setPage(s.id, "Revenue was $12 million in 2024.", { state: "full", how: "search" });
    const md = `Revenue was $12 million in 2024 [${s.id}]. Margins were 31% [${s.id}].`;
    expect(numberGrade(md, ev)).toMatchObject({ summary: { numbers: 2, found: 1 }, holds: true });
    const lower = withContentScope(
      {
        snap: EMPTY_SNAPSHOT,
        drafts: new Map([["setting:check.number_grade.gate_found_pct", 50]]),
        draftOf: "t",
      },
      () => numberGrade(md, ev)
    );
    expect(lower.holds).toBe(false);
  });
});

describe("evidence pages", () => {
  it("files web pages by URL, a search-only source by its passages, a calculation at calc:<id>", () => {
    const ev: EvidenceStore = newEvidence();
    const a = webSource(ev, { url: "https://a.example/x", title: "A" });
    ev.setPage(a.id, "Whole page text.", { state: "full", how: "search" });
    const b = webSource(ev, { url: "https://b.example/y", title: "B" });
    addPassage(ev, b, "Only a search passage.", { how: "search" });
    const c = calcSource(ev, { expression: "2 + 2", result: "4", label: "four" });
    const pages = pagesFromEvidence(ev);
    expect(pages.get("https://a.example/x")?.text).toBe("Whole page text.");
    expect(pages.get("https://b.example/y")?.text).toBe("Only a search passage.");
    expect(pages.get(`calc:${c.id}`)?.text).toContain("2 + 2 = 4");
    const ids = idResolver(ev);
    expect(ids(`${a.id}.1`)?.url).toBe("https://a.example/x");
    expect(ids("S99")).toBeUndefined();
  });
});

const ctxOf = (evidence: EvidenceStore, params: CheckContext["params"] = {}): CheckContext => ({
  evidence,
  params,
  tier: "casual",
  signal: new AbortController().signal,
  meterCall: () => {},
  spend: () => {},
  record: NOOP_TURN_RECORD,
});

describe("the Check targets, as L2's runner calls them", () => {
  it("are registered in the catalogue by id", () => {
    for (const id of ["notfound_cut", "citation", "number_grade"] as const)
      expect(checkTarget(id)).toBe(DEEP_CHECKS[id]);
  });

  it("notfound_cut cuts the writer's list off a section and joins it to the section's own not_found", async () => {
    const v = await DEEP_CHECKS.notfound_cut.run(
      {
        key: "size",
        value: {
          id: "size",
          markdown:
            "## Size\n\nSales were 10 units [S1.1].\n\n| Maker | Share |\n| --- | --- |\n| Ather | Not given |\n\n### Not found\n\n- FY2026 forecast\n",
          not_found: ["Exports by state"],
        },
      },
      ctxOf(newEvidence())
    );
    const value = v.value as { markdown: string; not_found: string[]; id: string };
    expect(value.id).toBe("size");
    expect(value.markdown).not.toMatch(/Not found|Ather/);
    expect(value.not_found).toEqual(["Exports by state", "FY2026 forecast", "Ather"]);
    expect(v.flags[0]).toMatchObject({
      check: "notfound_cut",
      ok: true,
      text: "3 figures not found",
      counts: { not_found: 3 },
    });
  });

  it("notfound_cut keeps a cited sentence that also says something was not found", async () => {
    const v = await DEEP_CHECKS.notfound_cut.run(
      { key: "a", value: "The sources do not give exports, but sales were 10 units [S1.1]." },
      ctxOf(newEvidence())
    );
    expect(v.value).toContain("sales were 10 units");
  });

  it("citation drops unknown ids, flags a cited figure its passage lacks, and gates on its bar", async () => {
    const ev = newEvidence();
    const s = webSource(ev, { url: "https://a.example/x", title: "A" });
    const p = addPassage(ev, s, "Sales were 1,200 units in 2024.", { how: "search" });
    const md = `Sales were 1,200 units in 2024 [${p.id}]. Exports were 300 units [${p.id}]. Margins were 9% [S42.1].`;
    const v = await DEEP_CHECKS.citation.run({ key: "a", value: { markdown: md } }, ctxOf(ev));
    expect(v.flags[0]).toMatchObject({
      check: "citation",
      ok: false,
      text: "1 of 3 cited figures are in their passages",
      counts: { figure_claims: 3, backed: 1, unbacked: 2 },
    });
    expect((v.flags[0]!.data as { dropped: string[] }).dropped).toEqual(["S42.1"]);
    // The dead id is gone from the item itself (L2 replaces the item with a returned value), so it never reaches the document.
    expect((v.value as { markdown: string }).markdown).not.toContain("S42.1");
    expect((v.value as { markdown: string }).markdown).toContain(`[${p.id}]`);
    const asNote = await DEEP_CHECKS.citation.run({ key: "n", value: { text: md } }, ctxOf(ev));
    expect((asNote.value as { text: string }).text).not.toContain("S42.1");
    const lenient = await DEEP_CHECKS.citation.run(
      { key: "a", value: { markdown: md } },
      ctxOf(ev, { gate_backed_pct: 30 })
    );
    expect(lenient.flags[0]!.ok).toBe(true);
  });

  it("number_grade counts numbers, found, to check and sources, and its params set the gate's bar", async () => {
    const ev = newEvidence();
    const s = webSource(ev, { url: "https://a.example/x", title: "A" });
    const p = addPassage(ev, s, "Revenue was $12 million in 2024.", { how: "search" });
    ev.setPage(s.id, "Revenue was $12 million in 2024.", { state: "full", how: "search" });
    const value = {
      markdown: `Revenue was $12 million in 2024 [${p.id}]. Margins were 31% [${p.id}].`,
    };
    const v = await DEEP_CHECKS.number_grade.run({ key: "a", value }, ctxOf(ev));
    expect(v.flags[0]).toMatchObject({
      ok: false,
      text: "2 numbers: 1 confirmed, 1 to check",
      counts: { numbers: 2, found: 1, check_this: 1, sources: 1 },
    });
    const lenient = await DEEP_CHECKS.number_grade.run(
      { key: "a", value },
      ctxOf(ev, { gate_found_pct: 50 })
    );
    expect(lenient.flags[0]!.ok).toBe(true);
  });

  it("after a restart, reads the item's saved passages when the run's store no longer holds its ids", async () => {
    const value = { markdown: "Revenue was $12 million in 2024 [S7.2]. Growth was 12% [C3]." };
    const cited = {
      "S7.2": { url: "https://a.example/x", title: "A", text: "Revenue was $12 million in 2024." },
      // A calculation keeps its label beside its line, as the store writes it (calcLine + label).
      C3: { text: "Growth rate: 12 / 100 = 0.12 (12%)" },
    };
    const v = await DEEP_CHECKS.number_grade.run({ key: "a", value, cited }, ctxOf(newEvidence()));
    expect(v.flags[0]!.counts).toMatchObject({ numbers: 2, found: 2 });
    const ev = evidenceFromCited(cited);
    expect(ev.passages.map((x) => x.id)).toEqual(["S7.2", "C3.1"]);
  });

  it("a value with no text fails plainly", async () => {
    const v = await DEEP_CHECKS.number_grade.run(
      { key: "a", value: { items: [] } },
      ctxOf(newEvidence())
    );
    expect(v.flags[0]).toMatchObject({
      ok: false,
      text: "This item has no section text to check.",
    });
  });
});
