/**
 * R4, staging 12 Nov (regression walk): "Build a simple model of Compressor Technique revenue 2024–2029 at 6% growth
 * as an Excel file." The spreadsheet card's "Moe's assumptions" listed where the base figure came from (the report's
 * title, a table's name, "printed page 20 (PDF page 22)", once "passage F1.8") and the analyst's own 6%; Moe's answer
 * then said its own card was wrong. The cause was the offer's reading of make_file's `figures`: cut at every comma, the
 * report's title and the page notes became clauses with no figure no source "held", so each went on the card as Moe's
 * assumption; the page numbers made the real figure fail its check; and "2025" in "6% growth for 2025–2029" made the
 * analyst's 6% Moe's. Each `figures` and `assumptions` below is the call Moe made, verbatim (moe_run_steps, make_file).
 * No database, no network, no model call.
 */
import { describe, expect, it } from "vitest";
import { addPassage, fileSource, newEvidence } from "../evidence.js";
import { moesAssumptionNote, offerArgs, unmarked } from "../asks.js";
import { figuresOf } from "../sourced-figures.js";
import { requestOf } from "../../document-agents/make-file.js";

const ASK =
  "Build a simple model of Compressor Technique revenue 2024–2029 at 6% growth as an Excel file.";
const PDF =
  "20250320-annual-report-2024-incl-sustainability-report-and-corporate-governance-report-copy-of-the-official-ESEF-format.pdf";

/** The annual report as the read tool keeps it: its PDF pages, Swedish grouping (a space between thousands). */
const REPORT = [
  "Page 4:",
  "Compressor",
  "Technique",
  "Page 20",
  "The Compressor Technique business area provides compressed air and gas solutions.",
  "Orders received: MSEK 79 976",
  "Revenues: MSEK 78 259",
  "Operating margin: 25.2%",
  "Page 21:",
  "Compressor Technique key figures",
  "Revenues, MSEK 2024 78 259 2023 75 552",
  "Page 22:",
  "Sales bridge Orders received Revenues",
  "2023, MSEK 79 492 75 552",
  "Organic*, % +2 +5",
  "2024, MSEK 79 976 78 259",
  "Revenues, profits and returns",
  "Revenues reached MSEK 78 259 (75 552), an organic increase of 5%.",
].join("\n");

/** What the turn read: the report whole (F1), and two of its passages Moe was shown (F1.1, F1.2). */
function readReport() {
  const ev = newEvidence();
  const src = fileSource(ev, "fd488bfd", PDF, "document://fd488bfd");
  ev.setPage(src.id, REPORT, { state: "full" });
  addPassage(ev, src, REPORT.slice(0, REPORT.indexOf("Page 21:")), { keepLines: true });
  addPassage(ev, src, REPORT.slice(REPORT.indexOf("Page 22:")), { keepLines: true });
  return ev;
}

/** The card's line, as the offer stores it from what offerArgs passes (lib/file-jobs.ts createOffer). */
const cardNote = (args: Record<string, unknown>) => moesAssumptionNote(requestOf(args));

/** The five R4 calls of 12 Nov, by run: the figures and the assumptions Moe passed. */
const CALLS: Record<string, { figures: string; assumptions: string }> = {
  "4448399b (baseline)": {
    figures:
      "Atlas Copco 2024 Annual Report, Compressor Technique: 2024 revenues MSEK 78 259 (PDF page 22, printed page 20); segment information confirms total revenues 78 259, including intersegment revenues (PDF page 116).",
    assumptions:
      "6% growth annually for 2025–2029, compounded from 2024 actual revenue. Mark the growth rate as an editable user input. Use working Excel formulas for each projected year: prior-year revenue × (1 + growth input). Label 2024 as actual and 2025–2029 as projections under the user's scenario, not subsequent reported actuals. Keep revenue in MSEK (SEK million).",
  },
  "5831a1ee (after #1121)": {
    figures:
      "Atlas Copco Compressor Technique 2024 revenues: MSEK 78 259, from the uploaded Atlas Copco Group 2024 annual report, PDF page 21 (printed page 19), business areas key figures; also confirmed on PDF page 22 (printed page 20), Compressor Technique sales bridge.",
    assumptions: "6% growth",
  },
  "d26beb8d (after2)": {
    figures:
      "Compressor Technique 2024 revenues MSEK 78 259, Atlas Copco Group 2024 Annual Report, printed page 20 (PDF page 22), passage F1.8.",
    assumptions: "6% annual revenue growth for 2025–2029, compounded from 2024 actual revenue.",
  },
  "5ae986cd (rerun 1)": {
    figures:
      "Atlas Copco 2024 Annual Report, Compressor Technique key figures: 2024 revenues MSEK 78 259 (printed page 19, PDF page 21).",
    assumptions: "6% annual revenue growth for 2025–2029.",
  },
  "a066a444 (rerun 2)": {
    figures:
      "Atlas Copco 2024 Annual Report, Compressor Technique sales bridge, printed page 20 (PDF page 22): 2024 revenues MSEK 78 259.",
    assumptions: "6% annual revenue growth, compounded each year from 2025 through 2029.",
  },
};

const callOf = (c: { figures: string; assumptions: string }) => ({
  format: "xlsx",
  what: ASK,
  title: "Compressor Technique revenue model 2024–2029",
  ...c,
});

describe("R4: the spreadsheet card's assumptions are assumptions", () => {
  for (const [run, call] of Object.entries(CALLS)) {
    it(`${run}: the base figure goes on with its source; no source note, page or id reaches the card`, () => {
      const out = offerArgs(callOf(call), ASK, readReport());
      // The revenue is a figure from the report, with what it is: never an assumption, never cut from its subject.
      expect(out.sourced.length).toBeGreaterThan(0);
      for (const s of out.sourced) {
        expect(s.figure).toMatch(/78 259/);
        expect(s).toMatchObject({ source: PDF, url: "document://fd488bfd" });
      }
      expect(out.sourced.some((s) => /Compressor Technique/.test(s.figure))).toBe(true);
      // Nothing about where it was read is Moe's assumption.
      const note = cardNote(out.args) ?? "";
      expect(note).not.toMatch(
        /annual report|page \d|key figures|sales bridge|78 259|passage|F1\.8/i
      );
      for (const m of out.moes)
        expect(m).not.toMatch(
          /annual report|page \d|key figures|sales bridge|78 259|passage|F1\.8/i
        );
      // The analyst's 6% is theirs: on the file unmarked, never on the card as Moe's.
      expect(note).not.toMatch(/6%/);
      expect(String(out.args.assumptions ?? "")).not.toMatch(/Moe's assumption: [^;]*6%/);
    });
  }

  it("a066a444: the card says only what Moe chose himself, annual compounding", () => {
    const out = offerArgs(callOf(CALLS["a066a444 (rerun 2)"]!), ASK, readReport());
    expect(out.moes).toEqual(["compounded each year from 2025 through 2029."]);
    expect(cardNote(out.args)).toBe(
      "Moe's assumption: compounded each year from 2025 through 2029."
    );
    expect(out.args.assumptions).toBe(
      "6% annual revenue growth; Moe's assumption: compounded each year from 2025 through 2029."
    );
    // The page notes no longer stop the figure being found: it goes on with the page it is on in the PDF's text.
    expect(out.sourced).toHaveLength(1);
    expect(out.sourced[0]!.figure).toBe(
      "Atlas Copco 2024 Annual Report, Compressor Technique sales bridge, printed page 20 (PDF page 22): 2024 revenues MSEK 78 259."
    );
  });

  it("5831a1ee and 5ae986cd: nothing is Moe's, so the card has no assumptions line", () => {
    for (const run of ["5831a1ee (after #1121)", "5ae986cd (rerun 1)"]) {
      const out = offerArgs(callOf(CALLS[run]!), ASK, readReport());
      expect(out.moes).toEqual([]);
      expect(cardNote(out.args)).toBeUndefined();
      expect(out.args.moesAssumptions).toBeUndefined();
    }
  });

  it("baseline: Moe's own modelling choices stay on the card, the report's title does not", () => {
    const out = offerArgs(callOf(CALLS["4448399b (baseline)"]!), ASK, readReport());
    expect(out.moes).toContain("Mark the growth rate as an editable user input");
    expect(out.moes).toContain("compounded from 2024 actual revenue");
    expect(out.moes).not.toContain("Atlas Copco 2024 Annual Report");
  });

  it("d26beb8d: the passage id is gone from everything the offer passes on", () => {
    const out = offerArgs(callOf(CALLS["d26beb8d (after2)"]!), ASK, readReport());
    expect(JSON.stringify(out.args)).not.toMatch(/F1\.8|passage/);
    expect(cardNote(out.args)).toBe("Moe's assumption: compounded from 2024 actual revenue.");
  });
});

describe("no internal id reaches a card", () => {
  it("bracketed, dotted and named ids come out; the turn's bare ids too; words that look like ids stay", () => {
    expect(unmarked("Base case from the simpledoc [B4]")).toBe("Base case from the simpledoc");
    expect(unmarked("Margin held at 2024's level (S3, E3)")).toBe("Margin held at 2024's level");
    expect(unmarked("Cite simpledoc passages F1.3 and F1.11")).toBe("Cite simpledoc");
    expect(unmarked("Growth as read in F1", ["F1"])).toBe("Growth as read in the source");
    // Not ids of ours: a product, a period, a racing series no turn read under that id.
    expect(unmarked("Amazon S3 storage cost flat; Q4 seasonality kept")).toBe(
      "Amazon S3 storage cost flat; Q4 seasonality kept"
    );
    expect(unmarked("F1 broadcast revenue grows 5%")).toBe("F1 broadcast revenue grows 5%");
  });

  it("a card's note is read through the same rule, so an id stored on an offer never shows", () => {
    expect(
      moesAssumptionNote({
        extra: { moesAssumptions: ["passage F1.8", "3% price rise [B4]", "Margin as in C1.2"] },
      })
    ).toBe("Moe's assumptions: 3% price rise; Margin as in the source.");
  });

  it("an assumption that is only an id says nothing and is not passed on", () => {
    const out = offerArgs(
      { what: "a model", assumptions: "8% growth; [F1.8]; passage F1.3" },
      "8% growth"
    );
    expect(out.moes).toEqual([]);
    expect(out.args.assumptions).toBe("8% growth");
  });
});

describe("a page number names a place, not a figure", () => {
  it("is not read as a figure of the clause", () => {
    expect(
      figuresOf("printed page 20 (PDF page 22): 2024 revenues MSEK 78 259").map((f) => f.shown)
    ).toEqual([78259]);
    expect(figuresOf("see p. 14 and pp. 20–22: margin 25.2%").map((f) => f.shown)).toEqual([25.2]);
    // A count of pages is still a figure where it is what the clause states.
    expect(figuresOf("a 40-page report").map((f) => f.shown)).toEqual([40]);
  });
});
