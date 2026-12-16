/**
 * R4, staging 12–13 Nov: "Build a simple model of Compressor Technique revenue 2024–2029 at 6% growth as an Excel
 * file." Moe's answer cited the report for its base revenue and named the analyst's 6% in the same sentence; the
 * checker called it supported (run a066a444, moe_run_steps seq 21) and the claim check's figure rule turned it partial
 * for "6%", which no page states: it is the analyst's. The claims below are the answers' cited sentences, verbatim
 * (four runs); the passage is the one the checker read for a066a444 (seq 21, [F1.8], PDF page 22), verbatim. Scripted
 * checker: it calls every claim supported, as the record's did. No database, no network, no model call.
 */
import { describe, expect, it, vi } from "vitest";
import type { CallOpts } from "../llm.js";
import { judge } from "../check.js";
import { extractClaims } from "../cite.js";
import { addPassage, fileSource, newEvidence } from "../evidence.js";

vi.mock("../llm.js", () => ({
  chatJSON: vi.fn(async (o: CallOpts) => {
    const n = (String(o.messages[1]?.content).match(/### Claim \d+/g) ?? []).length;
    return {
      data: { results: Array.from({ length: n }, (_, i) => ({ i, verdict: "supported" })) },
      calls: [],
    };
  }),
}));

const ASK =
  "Build a simple model of Compressor Technique revenue 2024–2029 at 6% growth as an Excel file.";

/** The passage the checker read for a066a444's claim ([F1.8], page 22 of the annual report), as stored. */
const F1_8 =
  "Page 22: ressors remained\nessentially unchanged, with a slightly better\ndevelopment for small and mediumsized com\npressors than larger industrial compressors. The\ndemand for gas and process compressors was\nsolid, but the order intake did not fully reach the\nprevious year’s high level. Order volumes\ndecreased in all regions except Africa/Middle\nEast, where orders increased significantly.\nMarket presence and organizational\ndevelopment\nThe business area continued to invest in innova\ntion during the year with increased investments\nin research and development. Several new inno\nvative products were introduced to the market.\nThe product portfolio was expanded, particularly\nfor applications related to compression of gases.\nBy maintaining a focus on connected products\nSales bridge Orders received Revenues\n2023, MSEK 79 492 75 552\nStructural change, % +1 +1\nCurrency, % –2 –2\nOrganic*, % +2 +5\nTotal, % +1 +4\n2024, MSEK 79 976 78 259\n* Volume, price and mix\nRevenues, MSEK\n2023: 75 552 78 259\nOperating profit margin\n2023: 24.5% 25.2%\nReturn on capital employed\n2023: 85% 85%\nand data analytics, the business area enhanced\nits ability to assist customers with serv";

/** Each run's cited sentence, as the answer wrote it (the mark is the passage's id here). */
const CLAIMS = {
  a066a444:
    "The Excel offer uses **2024 revenue of MSEK 78,259** as the base, with your **6% annual growth** assumption applied through 2029",
  "5831a1ee":
    "The Excel offer uses **2024 revenue of MSEK 78,259** as the baseline, with your **6% annual growth assumption** applied through 2029 using editable inputs and linked formulas",
  d26beb8d:
    "The Excel model will use **2024 actual revenue of MSEK 78,259**, with your **6% annual growth** compounded through 2029",
  "5ae986cd":
    "It will use **2024 actual revenue of MSEK 78,259** from Atlas Copco’s annual report, with formula-driven annual growth of **6%** through 2029",
};

function report() {
  const ev = newEvidence();
  const src = fileSource(ev, "fd488bfd", "annual-report-2024.pdf", "document://fd488bfd");
  const p = addPassage(ev, src, F1_8, { keepLines: true });
  return { ev, id: p.id };
}

const claimOf = (text: string, said?: readonly string[]) => {
  const { ev, id } = report();
  const [c] = extractClaims(`${text}[${id}].`, ev, said);
  return { c: c!, ev };
};

describe("R4: the analyst's own growth rate is theirs, not missing from the report", () => {
  it("before: with no word of the analyst's, 6% is missing from the passage and the supported claim turns partial", async () => {
    const { c, ev } = claimOf(CLAIMS.a066a444);
    expect(c.missingNumbers).toEqual(["6%"]);
    await judge([c], ev, "checker" as never, () => {});
    expect(c.verdict).toBe("partial");
    expect(c.reason).toBe("6% not in the cited passage");
  });

  it("a066a444: with the ask read, the base figure is checked and the checker's supported stands", async () => {
    const { c, ev } = claimOf(CLAIMS.a066a444, [ASK]);
    expect(c.missingNumbers).toEqual([]);
    await judge([c], ev, "checker" as never, () => {});
    expect(c.verdict).toBe("supported");
  });

  for (const run of ["5831a1ee", "d26beb8d"] as const)
    it(`${run}: "your 6%" is the analyst's`, () => {
      expect(claimOf(CLAIMS[run], [ASK]).c.missingNumbers).toEqual([]);
    });

  it("5ae986cd: a sentence that never says the 6% is theirs or a projection keeps it to its passage (the one rule)", () => {
    // "formula-driven annual growth of 6%" reads like a reported rate: the filing's rule asks the text to say whose it is.
    expect(claimOf(CLAIMS["5ae986cd"], [ASK]).c.missingNumbers).toEqual(["6%"]);
  });

  it("the base figure is still checked: a revenue the report does not state stays missing", () => {
    const wrong = CLAIMS.a066a444.replace("78,259", "78,529");
    expect(claimOf(wrong, [ASK]).c.missingNumbers).toEqual(["78,529"]);
  });
});

describe("no figure of Moe's gets through as the analyst's", () => {
  it("a rate the analyst never wrote is missing, however the sentence names it", () => {
    const seven = CLAIMS.a066a444.replace("6%", "7%");
    expect(claimOf(seven, [ASK]).c.missingNumbers).toEqual(["7%"]);
  });

  it("a 6% only Moe wrote (an earlier answer, a passage quoted back) is not the analyst's: only their words count", () => {
    const said = [
      "Build a simple model of Compressor Technique revenue 2024–2029 as an Excel file.",
    ];
    expect(claimOf(CLAIMS.a066a444, said).c.missingNumbers).toEqual(["6%"]);
  });

  it("the analyst's 6% stated as the report's fact is checked against the report", () => {
    const said = ["Did Compressor Technique revenue grow 6% in 2024?"];
    const { c } = claimOf("Compressor Technique revenue grew 6% in 2024", said);
    expect(c.missingNumbers).toEqual(["6%"]);
  });
});

describe("an uncited sentence", () => {
  it("baseline 4448399b: the analyst's rate, named as theirs, wants no citation", () => {
    const ev = newEvidence();
    const text =
      "It will project 2025–2029 using your **6% annual growth** assumption, with an editable growth input and working Excel formulas.";
    expect(extractClaims(text, ev, [ASK])[0]!.uncitedNumbers).toEqual([]);
    expect(extractClaims(text, ev)[0]!.uncitedNumbers).toEqual(["6%"]);
  });
});
