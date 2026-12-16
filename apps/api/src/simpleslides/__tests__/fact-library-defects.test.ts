/**
 * fact-library (latency pass, 10 Dec): the defects the bake-off saw in every arm, reproduced from the stored decks
 * (inbox/latency-pass/fixtures) and held. No database, no browser, no model.
 *
 * N  Nottingham slide 2: "31.05 percentage points" (93.15 − 62.1, from the table above it) cited [9], a mark closing the
 *    clause after its comma, and [9]'s stored title is a page's bullet list of three other trusts.
 * C  Heat pumps slide 3: the plan's exhibit note ("the cited sources do not substantiate the government's stated aim")
 *    reached the slide as "needs confirmation before it can anchor a demand forecast".
 * V  The cover's meta rows read "Fora board…Made on…": no space between a <dt> and its <dd>.
 * M  The example the writer copies is indented, so its reply is too.
 */
import { describe, expect, it } from "vitest";
import "../../moe-content/all-sites.js";
import { readFacts } from "../../slide-maker/facts.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { assemblePage, dropSetOf, isJunkName, sourceName, sourcesOf } from "../assemble.js";
import { coverPage } from "../frame.js";
import { compactHtml } from "../make.js";
import { PROCESS_NOTE } from "../hints.js";
import { deckCheck, kitCheckOf, writerCheck } from "../writer-check.js";
import { planPrompt } from "../words.js";

/** P1 of the Nottingham deck's kit (e6b27c05), as stored: a cited table, a line of its marks, then the worked figure. */
const NUH_P1 = [
  "## What changed since 2019",
  "",
  "| NUH measure | Period | Within 18 weeks (%) | Source |",
  "| --- | --- | ---: | --- |",
  "| Incomplete RTT pathways | 2018/19 year-end provider report | 93.15 | [8] |",
  "| Incomplete RTT pathways | August 2026 | 62.1 | [3] |",
  " [3, 8]",
  "",
  "That is a **31.05 percentage-point deterioration**, but the comparison crosses a change in service coverage [9].",
  "",
  "Its former provider reported **11,072 incomplete pathways in June 2019**; those pathways were excluded from NUH’s August and September returns and included in October after validation [9].",
].join("\n");

const NUH_CITATIONS = [
  { n: 3, title: "NHS England public data gateway" },
  { n: 8, title: "Performance of the NHS provider sector for the year ended 31 March 2019" },
  {
    n: 9,
    title:
      "• Mid Essex Hospital Services NHS Trust (RQ8) • North West Anglia NHS Foundation Trust (RGN) • Royal Free London NHS Foundation Trust (RAL)",
    url: "https://www.england.nhs.uk/statistics/wp-content/uploads/sites/2/2019/12/RTT-Statistical-Press-Notice-PDF-332K-Oct19-56432.pdf",
  },
];

describe("N: a worked figure cites its operands, not a mark after a clause break", () => {
  const facts = readFacts({
    title: "Outpatient waits at Nottingham University Hospitals",
    sources: [{ id: "P1", title: "What changed since 2019", text: NUH_P1, publisher: "" }],
    citations: NUH_CITATIONS,
    figureReader: 2,
    workedCites: true,
  });
  const byWritten = (w: string, from = facts) =>
    [...from.figures.values()].find((f) => f.written.startsWith(w))!;
  const read = (text: string, citations = NUH_CITATIONS, worked = true) =>
    readFacts({
      title: "t",
      sources: [{ id: "P1", title: "p", text, publisher: "" }],
      citations,
      figureReader: 2,
      ...(worked ? { workedCites: true as const } : {}),
    });

  it("31.05 (93.15 − 62.1, the table above it) cites [3] and [8], not [9]", () => {
    expect(byWritten("93.15").cites).toEqual([8]);
    expect(byWritten("62.1").cites).toEqual([3]);
    expect(byWritten("31.05").cites).toEqual([3, 8]);
  });

  it("a figure no operands work out keeps its sentence's mark (11,072 cites [9])", () => {
    expect(byWritten("11,072").cites).toEqual([9]);
  });

  it("a kit made before draws as it did: 31.05 keeps [9]", () => {
    expect(byWritten("31.05", read(NUH_P1, NUH_CITATIONS, false)).cites).toEqual([9]);
  });

  it("a sentence that opens on its source keeps that mark (According to … [4], the fall was 31.05 points)", () => {
    const text = NUH_P1.replace(
      "That is a **31.05 percentage-point deterioration**, but the comparison crosses a change in service coverage [9].",
      "According to the trust's board paper [4], the fall was 31.05 percentage points."
    );
    expect(byWritten("31.05", read(text)).cites).toEqual([4]);
  });

  it("an opening source needs no comma after it (NHS England [4] reports …)", () => {
    for (const line of [
      "The trust's board paper [4] puts the fall at 31.05 percentage points.",
      "NHS England [4] reports a 31.05-point fall.",
    ]) {
      const text = NUH_P1.replace(
        "That is a **31.05 percentage-point deterioration**, but the comparison crosses a change in service coverage [9].",
        line
      );
      expect(byWritten("31.05", read(text)).cites, line).toEqual([4]);
    }
  });

  it("a mark that closes an earlier clause is no opening source: 31.05 still cites its operands", () => {
    for (const line of [
      "Coverage changed after the merger [9]; that is a 31.05 percentage-point deterioration.",
      "Coverage changed after the merger [9] and that is a 31.05 percentage-point deterioration.",
      "The trust missed its target [9] - a 31.05 percentage-point deterioration.",
      "The trust missed its target [9] — a 31.05 percentage-point deterioration.",
      "Coverage changed after the merger [9] in 2023; that is a 31.05 percentage-point deterioration.",
      "Coverage changed after the merger [9] with a 31.05 percentage-point deterioration.",
      "Coverage changed after the merger [9] whilst the trust recorded a 31.05 percentage-point deterioration.",
    ]) {
      const text = NUH_P1.replace(
        "That is a **31.05 percentage-point deterioration**, but the comparison crosses a change in service coverage [9].",
        line
      );
      expect(byWritten("31.05", read(text)).cites, line).toEqual([3, 8]);
    }
  });

  it("an operand's own mark before the figure is no attribution: 31.05 still cites its operands", () => {
    const text = NUH_P1.replace(
      "That is a **31.05 percentage-point deterioration**, but the comparison crosses a change in service coverage [9].",
      "Within 18 weeks fell from 93.15% [8] to 62.1% [3] in 2026, a 31.05-point fall, though coverage changed [9]."
    );
    expect(byWritten("31.05", read(text)).cites).toEqual([3, 8]);
  });

  it("a per cent a table's pair would match by chance keeps its own mark (a share or a change is never carried)", () => {
    const text = [
      "| Region | Installs |",
      "| --- | ---: |",
      "| North | 1,240 [1] |",
      "| South | 1,380 [2] |",
      "| East | 910 [1] |",
      "| West | 1,020 [2] |",
      "| Wales | 480 [1] |",
      "",
      "Heat pump prices fell 12% in 2024, according to the Nesta survey [5].",
    ].join("\n");
    const cites = [1, 2, 5].map((n) => ({ n, title: `Source ${n}` }));
    expect(byWritten("12%", read(text, cites)).cites).toEqual([5]);
  });

  it("a citation whose title is a page's bullet list is named by its host, never as three other trusts", () => {
    expect(isJunkName(NUH_CITATIONS[2]!.title)).toBe(true);
    expect(sourceName(NUH_CITATIONS[2]!.title, "england.nhs.uk")).toBe("england.nhs.uk");
    const names = sourcesOf([byWritten("11,072").key], facts).map((s) => s.name);
    expect(names.join(" ")).not.toMatch(/Mid Essex|Royal Free/);
    // A title opening on a bullet, or with three, is a list; one or two bullets as separators are a title.
    expect(isJunkName("NHS England • Statistics")).toBe(false);
    expect(isJunkName("Heat pumps • Guidance • GOV.UK")).toBe(false);
    expect(isJunkName("Statistical Press Notice NHS referral to treatment")).toBe(false);
  });
});

describe("C: a process note is flagged for the fix round, never dropped (CTO, 10 Dec)", () => {
  const facts = readFacts({
    title: "UK heat pump installer training",
    sources: [
      {
        id: "R2",
        title: "Installations by year",
        text: "Installations reached 57,918 in 2024 [14].",
        publisher: "",
      },
    ],
    citations: [{ n: 14, title: "MCS" }],
  });
  const page = (check: boolean, drop?: ReadonlySet<string>) =>
    assemblePage(
      {
        label: "Installation growth",
        title: "Installations rose",
        html: "<p>The 2025 record followed {R2:n1} installations in 2024. The government's future annual ambition needs confirmation before it can anchor a demand forecast.</p>",
        charts: [],
      },
      {
        facts,
        palette: paletteOf("classic"),
        rowTitle: "Installations rose",
        sources: ["R2"],
        ...(check ? { check: deckCheck } : {}),
      },
      drop ? { drop } : {}
    );

  it("Make's check flags the note's sentence (soft: the fix round reads it); the last resort keeps it", () => {
    const built = page(true);
    expect(built.failures.filter((f) => !f.soft)).toEqual([]);
    const flagged = built.failures.filter((f) => f.soft === "check").map((f) => f.text);
    expect(flagged.join("\n")).toMatch(
      /reads as an internal working note: rewrite it as a finding or remove it/
    );
    const last = page(true, dropSetOf(built.failures));
    expect(last.body).toMatch(/needs confirmation/);
    expect(last.body).toMatch(/57,918/);
    expect(last.failures.some((f) => f.soft === "check")).toBe(true);
  });

  it("a page drawn with no check (a deck made before it) draws as it did", () => {
    const built = page(false);
    expect(built.body).toMatch(/needs confirmation/);
    expect(built.failures.filter((f) => !f.soft)).toEqual([]);
  });

  it("the plan prompt keeps notes out of a row's job and exhibit at the source; code strips nothing", () => {
    expect(planPrompt()).toMatch(/never a note to the writer about the evidence/);
  });

  it("an owner's gate is no process note; a working note is", () => {
    expect(PROCESS_NOTE().test("Confirm that slot reuse increases usable capacity")).toBe(false);
    expect(PROCESS_NOTE().test("The 2030 target is to be confirmed")).toBe(true);
    expect(PROCESS_NOTE().test("Figures not yet verified")).toBe(true);
    // A slide's own subject is never a note (review: regulation, fraud, medicine, engineering).
    for (const s of [
      "Hydrogen must be purified before use in fuel cells.",
      "All installers have to be verified by MCS before they can claim the grant.",
      "Every new account needs verification before its first payment.",
      "The diagnosis was not confirmed in 40% of suspected cases.",
      "The ASA found the claims were not substantiated.",
      "Unverified accounts made up 12% of fraud losses.",
      "Delivery date TBC",
      "Applicants' identities are still to be verified by the Home Office.",
      "The appointment is still to be confirmed by the Senate.",
      "Every transaction needs verification before it can be settled.",
      "Each patient needs confirmation before they can be discharged.",
      "The new drug's efficacy has not yet been confirmed in trials.",
      "Most cases remain to be confirmed by lab tests.",
      "Open sources do not substantiate claims of a cover-up.",
      "Unconfirmed estimates put the death toll at 200.",
    ])
      expect(PROCESS_NOTE().test(s), s).toBe(false);
  });

  it("a kit made now records the check; one made before has none, so its redraw is unchanged", () => {
    expect(kitCheckOf({ v: 1 })).toEqual({ check: { v: 1 } });
    expect(kitCheckOf(undefined)).toEqual({});
    expect(writerCheck(undefined, facts)).toBeUndefined();
    expect(writerCheck({ v: 1 }, facts)).toBe(deckCheck);
  });
});

describe("V: the cover's meta rows read as words", () => {
  it("a space stands between each label and its value, and between rows", () => {
    const html = coverPage({
      title: "UK heat pump installer training",
      subtitleHtml: null,
      kicker: "",
      date: "10 Dec 2026",
      source: "",
      meta: [
        { label: "For", value: "a board deciding whether to fund" },
        { label: "Made on", value: "10 Dec 2026" },
      ],
    });
    const text = html.replace(/<[^>]*>/g, "").replace(/\s+/g, " ");
    expect(text).toContain("For a board deciding whether to fund Made on 10 Dec 2026");
  });
});

describe("M: the example the writer copies is not indented", () => {
  it("takes out the indentation between block tags and keeps a space between inline parts", () => {
    const html =
      '<div class="ss-row">\n  <div class="ss-card">\n    <p><b>One</b>\n      <span class="ss-follow">two</span></p>\n  </div>\n</div>';
    expect(compactHtml(html)).toBe(
      '<div class="ss-row"><div class="ss-card"><p><b>One</b> <span class="ss-follow">two</span></p></div></div>'
    );
  });
});
