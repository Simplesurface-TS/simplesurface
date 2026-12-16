// Step 9+ tests (PROBE-0-BRIEF-2026-09-24.md §11, §12 step 9). audit.ts never re-runs the
// pipeline -- like score.test.ts, this builds a small fake run folder by hand: one real saved
// page (pages/S1.txt) put together so cutPage()/assembleCandidates() (the same pure functions
// the real run used) land known candidates in known places, plus a hand-written results.json
// using REAL field ids from section-a.plan.json (buildAuditItems() always loads the real plan --
// a field id it does not recognize would not exist to test against).
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildAuditItems,
  computeAuditMerge,
  describeDims,
  describeField,
  writeAuditPack,
  type CheckerLine,
} from "../audit.js";
import { loadPlan, loadRegistry } from "../plan.js";
import type { FieldResult, Source } from "../types.js";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "probe0-audit-"));
  mkdirSync(join(dir, "pages"), { recursive: true });
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function write(path: string, data: unknown): void {
  writeFileSync(join(dir, path), typeof data === "string" ? data : JSON.stringify(data, null, 2));
}
function writeJsonl(path: string, lines: unknown[]): void {
  writeFileSync(
    join(dir, path),
    lines.map((l) => JSON.stringify(l)).join("\n") + (lines.length ? "\n" : "")
  );
}

// The one saved page every test in this file shares. Its own passage/candidate layout was
// pinned by actually running cutPage()/assembleCandidates() against this exact text (not
// guessed): S1-p1 = the first three sentences (one window, <600 chars); S1-p2 = the table's one
// data row ("184.2" lives ONLY in the header cells, never in any passage's own .text -- proving
// the "on a saved page but not cut" case, §11); S1-p3 = the last two sentences ("2031" is a bare
// year, numbers.ts's own skip rule, so it never becomes a candidate at all).
const PAGE_TEXT = `Global containerboard demand reached 42.1 Mt in 2021, according to the report. Fibre made up 24.5% of production cost in 2025. In Europe, containerboard demand reached 44.4 Mt in 2025.

| Region | Share of 184.2 total volume (kt) |
| --- | --- |
| Europe | 42.1 |

Europe's demand reached 55.6 Mt in 2025. Analysts expect growth through 2031.
`;
// Pinned by the same run: assembleCandidates(S1-p1, ...)[2].id.
const CANDIDATE_44_4 = "S1-p1#n3";

const SOURCE: Source = {
  id: "S1",
  url: "https://example.gov/report",
  title: "Containerboard Market Report 2025",
  host: "example.gov",
  tier: 1,
  format: "html",
  exaPublished: null,
  textDate: null,
  pageDate: "2026-01-15",
  pageDateFrom: "text",
  chars: PAGE_TEXT.length,
  readInFull: true,
  convention: "dot-decimal",
  contentSha256: "",
  via: "lap1",
  readMs: 500,
  fetchedAt: "2026-09-24T00:00:00.000Z",
};

function setUpPages(): void {
  writeFileSync(join(dir, "pages", "S1.txt"), PAGE_TEXT);
  write("pages/index.json", [SOURCE]);
}

const fieldA: FieldResult = {
  fieldId: "market.demand:demand:2021",
  final: "confirmed",
  filledAt: "lap1",
  acceptedOnRetry: false,
  attemptsUsed: 0,
  value: 42.1,
  unit: "Mt",
  sourceValueText: "42.1",
  passageId: "S1-p1",
  url: SOURCE.url,
  dims: {
    period: "ok",
    region: "ok",
    entity: "n/a",
    measure: "ok",
    sign: "n/a",
    unit: "ok",
    currency: "n/a",
  },
};
const fieldB: FieldResult = {
  // amber: region absent (no region word in the sentence) -- §11's own example phrase.
  fieldId: "market.cost_structure:fibre:europe",
  final: "amber",
  filledAt: "lap1",
  acceptedOnRetry: false,
  attemptsUsed: 0,
  value: 24.5,
  unit: "%",
  sourceValueText: "24.5",
  passageId: "S1-p1",
  url: SOURCE.url,
  dims: {
    period: "ok",
    region: "absent",
    entity: "n/a",
    measure: "ok",
    sign: "n/a",
    unit: "ok",
    currency: "n/a",
  },
};
const fieldC: FieldResult = {
  // gap whose nearest candidate IS the real 44.4 candidate -- the "picked but rejected" M15 case.
  fieldId: "market.trade:eu_asia:volume",
  final: "gap",
  filledAt: null,
  acceptedOnRetry: false,
  attemptsUsed: 2,
  nearest: { candidateId: CANDIDATE_44_4, reason: "region ambiguous in context" },
};
const fieldD: FieldResult = {
  // gap with no nearest at all (never any candidate offered, run.ts's own permanent-gap case).
  fieldId: "market.trade:na_latam:volume",
  final: "gap",
  filledAt: null,
  acceptedOnRetry: false,
  attemptsUsed: 0,
};
const fieldE: FieldResult = {
  fieldId: "market.cost_structure:energy:europe",
  final: "confirmed",
  filledAt: "repick",
  acceptedOnRetry: true,
  attemptsUsed: 1,
  value: 42.1,
  unit: "%",
  sourceValueText: "42.1",
  passageId: "S1-p1",
  url: SOURCE.url,
  dims: {
    period: "ok",
    region: "ok",
    entity: "n/a",
    measure: "ok",
    sign: "n/a",
    unit: "ok",
    currency: "n/a",
  },
};
const fieldF: FieldResult = {
  // confirmed at lap1, first pass -- the checker will call this one "not_in_passage".
  fieldId: "market.cost_structure:labour:europe",
  final: "confirmed",
  filledAt: "lap1",
  acceptedOnRetry: false,
  attemptsUsed: 0,
  value: 42.1,
  unit: "%",
  sourceValueText: "42.1",
  passageId: "S1-p1",
  url: SOURCE.url,
  dims: {
    period: "ok",
    region: "ok",
    entity: "n/a",
    measure: "ok",
    sign: "n/a",
    unit: "ok",
    currency: "n/a",
  },
};
const fieldG: FieldResult = {
  fieldId: "market.energy:gas:Q2 2025",
  final: "confirmed",
  filledAt: "lap1",
  acceptedOnRetry: false,
  attemptsUsed: 0,
  value: 55.6,
  unit: "EUR/MWh",
  currency: "EUR",
  sourceValueText: "55.6",
  passageId: "S1-p3",
  url: SOURCE.url,
  dims: {
    period: "ok",
    region: "ok",
    entity: "n/a",
    measure: "ok",
    sign: "n/a",
    unit: "ok",
    currency: "ok",
  },
};
const fieldH: FieldResult = {
  fieldId: "market.energy:occ:Q2 2025",
  final: "confirmed",
  filledAt: "lap1",
  acceptedOnRetry: false,
  attemptsUsed: 0,
  value: 55.6,
  unit: "EUR/t",
  currency: "EUR",
  sourceValueText: "55.6",
  passageId: "S1-p3",
  url: SOURCE.url,
  dims: {
    period: "ok",
    region: "ok",
    entity: "n/a",
    measure: "ok",
    sign: "n/a",
    unit: "ok",
    currency: "ok",
  },
};
const fieldI: FieldResult = {
  // confirmed straight off the table row (S1-p2, "| Europe | 42.1 |") -- §11 defect (CEO
  // 2026-09-24): items.jsonl must carry the row's own caption and header row, or a reader can't
  // tell which column or unit "42.1" sits in.
  fieldId: "market.energy:occ:Q1 2026",
  final: "confirmed",
  filledAt: "lap1",
  acceptedOnRetry: false,
  attemptsUsed: 0,
  value: 42.1,
  unit: "EUR/t",
  currency: "EUR",
  sourceValueText: "42.1",
  passageId: "S1-p2",
  url: SOURCE.url,
  dims: {
    period: "ok",
    region: "ok",
    entity: "n/a",
    measure: "ok",
    sign: "n/a",
    unit: "ok",
    currency: "ok",
  },
};
const fieldJ: FieldResult = {
  // gap whose nearest candidate is that SAME table row -- the gap card's own nearest-passage
  // display has the identical defect and the identical fix (§11).
  fieldId: "market.trade:eu_africa:volume",
  final: "gap",
  filledAt: null,
  acceptedOnRetry: false,
  attemptsUsed: 1,
  nearest: { candidateId: "S1-p2#n1", reason: "region ambiguous in context" },
};
const ALL_FIELDS = [fieldA, fieldB, fieldC, fieldD, fieldE, fieldF, fieldG, fieldH, fieldI, fieldJ];

describe("describeField / describeDims (§11 plain words)", () => {
  it("reads a level field in plain words", () => {
    const field = loadPlan().fields.find((f) => f.id === fieldA.fieldId)!;
    expect(describeField(field, loadRegistry())).toBe("Global containerboard demand, 2021, Mt");
  });
  it("reads a trade lane field with the lane spelled out", () => {
    const field = loadPlan().fields.find((f) => f.id === fieldC.fieldId)!;
    expect(describeField(field, loadRegistry())).toContain("Europe to Asia");
  });
  it("§11's own example phrasing: an absent dimension reads 'not stated in the sentence'", () => {
    const field = loadPlan().fields.find((f) => f.id === fieldB.fieldId)!;
    expect(describeDims(fieldB.dims, field)).toContain("region not stated in the sentence");
    expect(describeDims(fieldA.dims, field)).not.toContain("region not stated in the sentence");
  });
  it("never mentions a dimension the field marks n/a", () => {
    const field = loadPlan().fields.find((f) => f.id === fieldA.fieldId)!;
    const out = describeDims(fieldA.dims, field);
    expect(out.some((s) => s.includes("currency"))).toBe(false);
    expect(out.some((s) => s.includes("trade direction"))).toBe(false);
  });

  it("drops the accepted-currency list from a price field's label, keeping the unit (§11 defect, CEO 2026-09-24)", () => {
    const field = loadPlan().fields.find((f) => f.id === fieldI.fieldId)!;
    const label = describeField(field, loadRegistry());
    expect(label).toContain("EUR/t");
    expect(label).not.toContain("EUR or USD");
    expect(label).not.toContain("(EUR");
  });

  it("names the measure check in plain words, not 'the type of number' (§11 defect, CEO 2026-09-24)", () => {
    const field = loadPlan().fields.find((f) => f.id === fieldA.fieldId)!;
    const out = describeDims(fieldA.dims, field);
    expect(out).toContain("right kind of number (level, share, growth or price) matches");
    expect(out.some((s) => s.includes("the type of number"))).toBe(false);
  });
});

describe("buildAuditItems (§11 items.jsonl)", () => {
  beforeEach(() => {
    setUpPages();
    write("results.json", { fields: ALL_FIELDS });
  });

  it("has one item per plan field (45), not just the ones with a result", () => {
    const items = buildAuditItems(dir);
    expect(items).toHaveLength(loadPlan().fields.length);
    expect(items).toHaveLength(45);
  });

  it("a field never given a result reads not_researched, not thrown", () => {
    const items = buildAuditItems(dir);
    const untouched = items.find((i) => i.fieldId === "market.demand:demand:2027");
    expect(untouched?.final).toBe("not_researched");
  });

  it("a confirmed item carries its value, the source passage and page link", () => {
    const items = buildAuditItems(dir);
    const item = items.find((i) => i.fieldId === fieldA.fieldId)!;
    expect(item.sourceValueText).toBe("42.1");
    expect(item.value).toBe(42.1);
    expect(item.unit).toBe("Mt");
    expect(item.passageText).toContain("42.1 Mt in 2021");
    expect(item.pageTitle).toBe(SOURCE.title);
    expect(item.pageDate).toBe(SOURCE.pageDate);
    expect(item.url).toBe(SOURCE.url);
    expect(item.pageFile).toBe("S1.txt");
    expect(item.dimsPlain).toContain("year matches");
  });

  it("an amber item's own dimsPlain names the absent dimension in plain words", () => {
    const items = buildAuditItems(dir);
    const item = items.find((i) => i.fieldId === fieldB.fieldId)!;
    expect(item.dimsPlain).toContain("region not stated in the sentence");
  });

  it("a gap with a real nearest candidate re-derives its passage from the saved page", () => {
    const items = buildAuditItems(dir);
    const item = items.find((i) => i.fieldId === fieldC.fieldId)!;
    expect(item.final).toBe("gap");
    expect(item.nearestReason).toBe("region ambiguous in context");
    expect(item.nearestHighlight).toBe("44.4");
    expect(item.nearestPassageText).toContain("44.4 Mt in 2025");
    expect(item.nearestPageFile).toBe("S1.txt");
    expect(item.savedPageFiles).toEqual(["S1.txt"]);
  });

  it("a gap with no nearest candidate at all still lists the saved pages, with no passage", () => {
    const items = buildAuditItems(dir);
    const item = items.find((i) => i.fieldId === fieldD.fieldId)!;
    expect(item.final).toBe("gap");
    expect(item.nearestPassageText).toBeUndefined();
    expect(item.savedPageFiles).toEqual(["S1.txt"]);
  });

  it("carries an accepted value's source group: from its URL for a run written before groups existed", () => {
    const items = buildAuditItems(dir);
    const item = items.find((i) => i.fieldId === fieldA.fieldId)!;
    expect(item.sourceGroup).toBe("official"); // example.gov: the .gov entry
    expect(item.needsMethod).toBeUndefined();
    expect(items.find((i) => i.fieldId === fieldC.fieldId)!.sourceGroup).toBeUndefined(); // a gap has none
  });

  it("takes results.json's own group when it has one, and marks a seller's value as needing a method", () => {
    write("results.json", {
      fields: ALL_FIELDS.map((f) =>
        f === fieldA ? { ...f, sourceGroup: "seller", needsMethod: true } : f
      ),
    });
    const item = buildAuditItems(dir).find((i) => i.fieldId === fieldA.fieldId)!;
    expect(item.sourceGroup).toBe("seller");
    expect(item.needsMethod).toBe(true);
    writeAuditPack(dir);
    expect(readFileSync(join(dir, "audit", "review.html"), "utf8")).toContain(
      "Report seller: estimate, needs a check"
    );
  });

  it("never carries the pick's note, alsoSeen, the model or the stage (§11)", () => {
    const items = buildAuditItems(dir);
    const json = JSON.stringify(items);
    for (const banned of ['"note"', '"alsoSeen"', '"model"', '"stage"']) {
      expect(json).not.toContain(banned);
    }
  });

  it("a confirmed table-row item carries the row's own caption and headers (§11 defect, CEO 2026-09-24)", () => {
    const items = buildAuditItems(dir);
    const item = items.find((i) => i.fieldId === fieldI.fieldId)!;
    expect(item.passageText).toBe("| Europe | 42.1 |");
    expect(item.headers).toEqual(["Region", "Share of 184.2 total volume (kt)"]);
    expect(item.caption).toContain("Global containerboard demand");
  });

  it("a prose item carries no caption or headers", () => {
    const items = buildAuditItems(dir);
    const item = items.find((i) => i.fieldId === fieldA.fieldId)!;
    expect(item.caption).toBeUndefined();
    expect(item.headers).toBeUndefined();
  });

  it("a gap's nearest table-row candidate also carries its caption and headers", () => {
    const items = buildAuditItems(dir);
    const item = items.find((i) => i.fieldId === fieldJ.fieldId)!;
    expect(item.nearestPassageText).toBe("| Europe | 42.1 |");
    expect(item.nearestHeaders).toEqual(["Region", "Share of 184.2 total volume (kt)"]);
    expect(item.nearestCaption).toContain("Global containerboard demand");
  });
});

describe("writeAuditPack (§11)", () => {
  beforeEach(() => {
    setUpPages();
    write("results.json", { fields: ALL_FIELDS });
  });

  it("writes items.jsonl, checker-brief.txt and review.html", () => {
    writeAuditPack(dir);
    expect(existsSync(join(dir, "audit", "items.jsonl"))).toBe(true);
    expect(existsSync(join(dir, "audit", "checker-brief.txt"))).toBe(true);
    expect(existsSync(join(dir, "audit", "review.html"))).toBe(true);
  });

  it("items.jsonl has exactly 45 valid JSON lines, one per plan field", () => {
    writeAuditPack(dir);
    const text = readFileSync(join(dir, "audit", "items.jsonl"), "utf8").trim();
    const lines = text.split("\n");
    expect(lines).toHaveLength(45);
    for (const line of lines) expect(() => JSON.parse(line)).not.toThrow();
  });

  it("checker-brief.txt names all three verdicts and the audit.jsonl file", () => {
    writeAuditPack(dir);
    const text = readFileSync(join(dir, "audit", "checker-brief.txt"), "utf8");
    expect(text).toContain("right");
    expect(text).toContain("wrong");
    expect(text).toContain("not_in_passage");
    expect(text).toContain("audit/audit.jsonl");
  });
});

// §11: "audit-merge ... computes M9 by stage and model, M13 by dimension (with 'accepted on
// retry' values kept apart), M16, and the M15 funnel stage for each right number the checker
// names." One fake audit.jsonl exercises every branch of every one of those four:
//   M9  -- fieldA/fieldB "right" (lap1/flash); fieldE "wrong" (repick/pro): precision < 100%,
//          split by stage AND by model, over accepted (confirmed+amber) values only.
//   M13 -- fieldF/fieldG/fieldH "not_in_passage" (first pass, acceptedOnRetry=false); fieldE
//          "wrong" on "unit" (accepted on retry) -- the two buckets must stay apart, and amber
//          fieldB must NOT count (M13 is confirmed-only).
//   M16 -- the same 6 accepted lines' own right/delivered ratio.
//   M15 -- five different named "right numbers" land in five different buckets: fieldF's 44.4 Mt
//          candidate exists and ranks but was never picked for fieldF ("shown but not picked");
//          fieldC's own nearest candidate IS that same 44.4 candidate ("picked but rejected");
//          fieldD's "184.2" lives only in the table header, never in any passage's own text ("on
//          a saved page but not cut"); fieldG's "2031" is a bare year with no candidate at all
//          ("cut but not shown to the pointer"); fieldH's number does not exist on the saved
//          page at all (unresolved -- not one of the brief's own 4 buckets, kept apart).
const CHECKER_LINES: CheckerLine[] = [
  { fieldId: fieldA.fieldId, verdict: "right" },
  { fieldId: fieldB.fieldId, verdict: "right" },
  { fieldId: fieldE.fieldId, verdict: "wrong", wrongDims: ["unit"], rightNumber: "none" },
  {
    fieldId: fieldF.fieldId,
    verdict: "not_in_passage",
    rightNumber: { pageFile: "S1.txt", text: "44.4 Mt" },
  },
  {
    fieldId: fieldC.fieldId,
    verdict: "not_in_passage",
    rightNumber: { pageFile: "S1.txt", text: "44.4 Mt" },
  },
  {
    fieldId: fieldD.fieldId,
    verdict: "not_in_passage",
    rightNumber: { pageFile: "S1.txt", text: "184.2" },
  },
  {
    fieldId: fieldG.fieldId,
    verdict: "not_in_passage",
    rightNumber: { pageFile: "S1.txt", text: "2031" },
  },
  {
    fieldId: fieldH.fieldId,
    verdict: "not_in_passage",
    rightNumber: { pageFile: "S1.txt", text: "999.9 nonexistent" },
  },
];

describe("computeAuditMerge (§11 M9/M13/M16/M15)", () => {
  beforeEach(() => {
    setUpPages();
    write("results.json", { fields: ALL_FIELDS });
    mkdirSync(join(dir, "audit"), { recursive: true });
    writeJsonl("audit/audit.jsonl", CHECKER_LINES);
  });

  it("M9: precision over accepted values only, by stage and by model", () => {
    const m = computeAuditMerge(dir);
    expect(m.itemsAudited).toBe(8);
    // Accepted (confirmed/amber) lines: A, B, E, F, G, H = 6; right: A, B = 2.
    expect(m.m9.overall).toMatchObject({ right: 2, audited: 6, rate: 2 / 6 });
    expect(m.m9.byStage.lap1).toMatchObject({ right: 2, audited: 5 }); // A, B, F, G, H
    expect(m.m9.byStage.repick).toMatchObject({ right: 0, audited: 1 }); // E
    expect(m.m9.byModel["deepseek-v4-flash"]).toMatchObject({ right: 2, audited: 5 });
    expect(m.m9.byModel["deepseek-v4-pro"]).toMatchObject({ right: 0, audited: 1 });
  });

  it("M13: confirmed-only, wrong/not-in-passage by dimension, first pass vs accepted-on-retry apart", () => {
    const m = computeAuditMerge(dir);
    // First pass confirmed lines: A(right), F/G/H(not_in_passage) = 4 audited, 3 wrong-or-nip.
    expect(m.m13.firstPass.confirmedAudited).toBe(4);
    expect(m.m13.firstPass.wrongOrNotInPassage).toBe(3);
    expect(m.m13.firstPass.notInPassage).toBe(3);
    expect(m.m13.firstPass.byDimension.unit).toBe(0); // none of F/G/H named a dimension
    // Accepted-on-retry: only E (wrong, unit).
    expect(m.m13.acceptedOnRetry.confirmedAudited).toBe(1);
    expect(m.m13.acceptedOnRetry.wrongOrNotInPassage).toBe(1);
    expect(m.m13.acceptedOnRetry.byDimension.unit).toBe(1);
    expect(m.m13.acceptedOnRetry.byDimension.region).toBe(0);
  });

  it("M13 never counts an amber value (fieldB is amber, marked right, and excluded either way)", () => {
    const m = computeAuditMerge(dir);
    const totalConfirmedAudited =
      m.m13.firstPass.confirmedAudited + m.m13.acceptedOnRetry.confirmedAudited;
    expect(totalConfirmedAudited).toBe(5); // A, E, F, G, H -- not B
  });

  it("M16: right ÷ delivered over every audited accepted value", () => {
    const m = computeAuditMerge(dir);
    expect(m.m16).toMatchObject({ delivered: 6, right: 2, rate: 2 / 6 });
  });

  // What the run logged as shown (funnel.json calls[]): T2's lap-1 pointer saw S1-p1 while
  // serving fieldF (labour:europe). M15 judges "shown" from this alone -- never by re-ranking.
  const LOGGED_FUNNEL = {
    searches: [],
    reads: [],
    fields: [],
    stageCounts: { lap1Gaps: 0, twoAFills: 0, chaseFills: 0, gapsLeft: 0 },
    ledgerRefusalsByKind: {},
    calls: [
      {
        kind: "pointer",
        callId: "T2:lap1",
        passageIds: ["S1-p1"],
        picks: [{ fieldId: fieldF.fieldId, candidateId: null }],
        fieldIds: [fieldF.fieldId],
      },
    ],
  };

  it("M15: each named right number lands in the correct funnel-stage bucket", () => {
    write("funnel.json", LOGGED_FUNNEL);
    const m = computeAuditMerge(dir);
    expect(m.m15.counts).toEqual({
      onSavedPageNotCut: 1, // fieldD's 184.2 (table header only)
      cutNotShown: 1, // fieldG's 2031 (bare year, no candidate)
      shownNotPicked: 1, // fieldF's 44.4 (a real candidate, never picked for this field)
      pickedRejected: 1, // fieldC's own nearest candidate IS that same 44.4
      unresolved: 1, // fieldH's number does not exist on the saved page
    });
    const byField = new Map(m.m15.items.map((i) => [i.fieldId, i.bucket]));
    expect(byField.get(fieldF.fieldId)).toBe("shownNotPicked");
    expect(byField.get(fieldC.fieldId)).toBe("pickedRejected");
    expect(byField.get(fieldD.fieldId)).toBe("onSavedPageNotCut");
    expect(byField.get(fieldG.fieldId)).toBe("cutNotShown");
    expect(byField.get(fieldH.fieldId)).toBe("unresolved");
    expect(m.m15.shownFrom).toEqual(["pointer"]);
  });

  it("M15 'shown' comes only from logged calls: unlogged -> cutNotShown; a lap-2a or chase line counts", () => {
    write("funnel.json", { ...LOGGED_FUNNEL, calls: [] }); // nothing logged: no re-ranking fallback
    expect(
      new Map(computeAuditMerge(dir).m15.items.map((i) => [i.fieldId, i.bucket])).get(
        fieldF.fieldId
      )
    ).toBe("cutNotShown");
    for (const kind of ["lap2a", "chase"]) {
      write("funnel.json", {
        ...LOGGED_FUNNEL,
        calls: [
          {
            kind,
            callId: `x:${kind}`,
            passageIds: ["S1-p1"],
            picks: [],
            fieldIds: [fieldF.fieldId],
          },
        ],
      });
      const m = computeAuditMerge(dir);
      expect(new Map(m.m15.items.map((i) => [i.fieldId, i.bucket])).get(fieldF.fieldId)).toBe(
        "shownNotPicked"
      );
      expect(m.m15.shownFrom).toEqual([kind]);
    }
  });

  it("M15: a passage shown while serving a DIFFERENT field does not count as shown for this one", () => {
    write("funnel.json", {
      ...LOGGED_FUNNEL,
      calls: [
        {
          kind: "lap2a",
          callId: "T9:lap2a",
          passageIds: ["S1-p1"],
          picks: [],
          fieldIds: ["market.energy:gas:Q2 2025"],
        },
      ],
    });
    expect(
      new Map(computeAuditMerge(dir).m15.items.map((i) => [i.fieldId, i.bucket])).get(
        fieldF.fieldId
      )
    ).toBe("cutNotShown");
  });

  it('M15 skips a checker line whose rightNumber is "none" (fieldE)', () => {
    const m = computeAuditMerge(dir);
    const total = Object.values(m.m15.counts).reduce((a, b) => a + b, 0);
    expect(total).toBe(5); // 8 lines - A/B (no rightNumber at all) - E ("none")
  });

  it("works with no calls.jsonl and no funnel.json (both optional inputs)", () => {
    expect(existsSync(join(dir, "calls.jsonl"))).toBe(false);
    expect(existsSync(join(dir, "funnel.json"))).toBe(false);
    expect(() => computeAuditMerge(dir)).not.toThrow();
  });
});
