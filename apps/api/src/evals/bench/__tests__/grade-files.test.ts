// The file checks that read a job's stored record (no bytes): done, spend, Excel result, slides outcome, cards, offers.
import { describe, expect, it } from "vitest";
import type { BenchExpectation } from "@simplesurface/shared";
import type { FileOutcome } from "../../../file-maker/outcome.js";
import { grade, type GradeInput } from "../grade.js";
import { input, jobFile, offerFile, step } from "./fixtures.js";

const one = (i: GradeInput, e: BenchExpectation) => {
  const r = grade(i, [e]);
  return r.checks.find((c) => c.type === e.type)!;
};

/** The box's checked block: figures, tied, can't-tie, and (box 19 Oct) the totals the source states and the ones that do not add up. */
const checkedOf = (o: {
  figures?: number;
  tied?: number;
  stated?: number | undefined;
  broken?: number;
  cantTie?: { what: string; reason: string }[];
}): FileOutcome["checked"] =>
  ({
    figures: 24,
    tied: 3,
    stated: 3,
    broken: 0,
    cantTie: [],
    ...o,
  }) as unknown as FileOutcome["checked"];

const result = (over: Partial<FileOutcome> = {}): FileOutcome => ({
  outcome: "clean",
  untraced: [],
  problemsLeft: [],
  spentUsd: 0.31,
  rounds: [],
  stopNote: null,
  answers: [1],
  notes: [],
  checked: checkedOf({}),
  ...over,
});
const xlsx = (r: Partial<FileOutcome> | null, over = {}) =>
  input({ files: [jobFile("xlsx", { detail: { result: r ? result(r) : null }, ...over })] });

const outcome = (over: Record<string, unknown> = {}) => ({
  checkNotes: 0,
  asked: 8,
  made: 8,
  countNote: null,
  untraced: [],
  dropped: [],
  problems: [],
  ...over,
});
const slides = (o: Record<string, unknown> | null, over = {}) =>
  input({ files: [jobFile("pptx", { detail: o ? { outcome: o } : {}, ...over })] });

describe("grade — file_done and file_usd_max", () => {
  it("file_done passes a job of that format that finished done, and says why not otherwise", () => {
    expect(one(xlsx({}), { type: "file_done", format: "xlsx" })).toMatchObject({
      pass: true,
      detail: "xlsx job done, spent $0.3100",
    });
    expect(one(input(), { type: "file_done", format: "xlsx" })).toMatchObject({
      pass: false,
      detail: "no xlsx file this turn",
    });
    expect(
      one(input({ files: [offerFile("xlsx")] }), { type: "file_done", format: "xlsx" })
    ).toMatchObject({ pass: false, detail: "a xlsx file was offered, never started" });
    const failed = input({
      files: [
        offerFile("xlsx"),
        jobFile("xlsx", {
          jobStatus: "failed",
          detail: { endedNote: "The file box is not set up." },
        }),
      ],
    });
    expect(one(failed, { type: "file_done", format: "xlsx" })).toMatchObject({
      pass: false,
      detail: `no xlsx job finished done (failed: "The file box is not set up.")`,
    });
    // Another format's done job does not count.
    expect(
      one(input({ files: [jobFile("pptx")] }), { type: "file_done", format: "docx" }).pass
    ).toBe(false);
  });

  it("file_usd_max sums the turn's jobs against the limit", () => {
    expect(one(xlsx({}), { type: "file_usd_max", usd: 0.6 })).toMatchObject({
      pass: true,
      detail: "1 job spent $0.3100 against $0.6000",
    });
    expect(one(xlsx({}), { type: "file_usd_max", usd: 0.3 }).pass).toBe(false);
    const retried = input({
      files: [jobFile("xlsx", { jobStatus: "failed", spentUsd: 0.4 }), jobFile("xlsx")],
    });
    expect(one(retried, { type: "file_usd_max", usd: 0.6 })).toMatchObject({
      pass: false,
      detail: "2 jobs spent $0.7100 against $0.6000",
    });
    expect(one(input(), { type: "file_usd_max", usd: 0.6 }).pass).toBe(false);
  });
});

describe("grade — xlsx_clean and xlsx_ties_hold", () => {
  it("xlsx_clean needs outcome clean, nothing untraced and no problems left", () => {
    expect(one(xlsx({}), { type: "xlsx_clean" })).toMatchObject({
      pass: true,
      detail: "outcome clean, nothing untraced, no problems left",
    });
    const left = one(xlsx({ outcome: "problems-left", problemsLeft: ["A1 shows #NAME?"] }), {
      type: "xlsx_clean",
    });
    expect(left.pass).toBe(false);
    expect(left.detail).toBe(
      `outcome problems-left, nothing untraced, 1 problem left ("A1 shows #NAME?")`
    );
    const untraced = one(
      xlsx({ untraced: [{ where: "P&L!C12", label: "Revenue FY25", value: 120 }] }),
      { type: "xlsx_clean" }
    );
    expect(untraced.pass).toBe(false);
    expect(untraced.detail).toMatch(/1 untraced figure \("Revenue FY25"\)/);
    expect(one(xlsx(null), { type: "xlsx_clean" }).detail).toMatch(/no result/);
    expect(one(input(), { type: "xlsx_clean" }).detail).toBe("no xlsx file this turn");
  });

  it("xlsx_ties_hold passes a workbook whose totals tie and none is broken", () => {
    expect(one(xlsx({}), { type: "xlsx_ties_hold" })).toMatchObject({
      pass: true,
      detail: "none broken; 3 stated totals tied, 0 stated totals given without parts (24 figures)",
    });
    expect(one(xlsx({ checked: undefined }), { type: "xlsx_ties_hold" }).detail).toMatch(
      /records no ties/
    );
  });

  it("xlsx_ties_hold fails a broken total, however many others tie", () => {
    const broken = one(xlsx({ checked: checkedOf({ tied: 3, stated: 4, broken: 1 }) }), {
      type: "xlsx_ties_hold",
    });
    expect(broken.pass).toBe(false);
    expect(broken.detail).toMatch(/^1 total does not add up to its parts; 3 stated totals tied/);
  });

  it("xlsx_ties_hold treats a box that did not report broken totals as unknown, not clean", () => {
    // Old data: no `broken` on the checked block.
    const old = one(
      xlsx({ checked: { figures: 24, tied: 3, cantTie: [] } as FileOutcome["checked"] }),
      { type: "xlsx_ties_hold" }
    );
    expect(old).toMatchObject({ pass: false, detail: "box did not report broken totals" });
  });

  it("xlsx_ties_hold passes a workbook that declared no totals (189 figures, nothing to tie)", () => {
    const none = one(
      xlsx({ checked: checkedOf({ figures: 189, tied: 0, stated: 0, broken: 0 }) }),
      {
        type: "xlsx_ties_hold",
      }
    );
    expect(none.pass).toBe(true);
    expect(none.detail).toMatch(/the workbook states no total/);
    expect(none.detail).toMatch(/189 figures/);
  });

  it("xlsx_ties_hold passes 20 stated totals given without parts and none tied, and prints the count", () => {
    const cantTie = Array.from({ length: 20 }, (_, i) => ({
      what: `Total ${i + 1}`,
      reason: "exact components not supplied",
    }));
    const r = one(
      xlsx({ checked: checkedOf({ figures: 189, tied: 0, stated: 20, broken: 0, cantTie }) }),
      { type: "xlsx_ties_hold" }
    );
    expect(r.pass).toBe(true);
    expect(r.detail).toBe(
      "none broken, every stated total is given without its parts; 0 stated totals tied, 20 stated totals given without parts (189 figures)"
    );
  });

  it("xlsx_ties_hold fails stated totals that were neither tied nor listed", () => {
    const r = one(
      xlsx({
        checked: checkedOf({
          figures: 30,
          tied: 0,
          stated: 5,
          broken: 0,
          cantTie: [{ what: "Total A", reason: "parts not given" }],
        }),
      }),
      { type: "xlsx_ties_hold" }
    );
    expect(r.pass).toBe(false);
    expect(r.detail).toMatch(/^5 stated totals, none tied and only 1 listed/);
    // And a box that reports broken but not how many totals were stated cannot clear a workbook with none tied.
    expect(
      one(xlsx({ checked: checkedOf({ tied: 0, broken: 0, stated: undefined }) }), {
        type: "xlsx_ties_hold",
      }).detail
    ).toMatch(/did not report how many totals/);
  });

  it("xlsx_flags_broken_total passes only when the box flagged a broken total", () => {
    expect(
      one(
        xlsx({
          checked: checkedOf({ tied: 0, stated: 1, broken: 1 }),
          problemsLeft: ["Total 100 does not match its parts, which add to 95."],
        }),
        { type: "xlsx_flags_broken_total" }
      )
    ).toMatchObject({ pass: true });
    expect(
      one(xlsx({ checked: checkedOf({ tied: 1, stated: 1, broken: 0 }) }), {
        type: "xlsx_flags_broken_total",
      })
    ).toMatchObject({ pass: false, detail: "no total was flagged as broken" });
    expect(
      one(xlsx({ checked: { figures: 3, tied: 1, cantTie: [] } as FileOutcome["checked"] }), {
        type: "xlsx_flags_broken_total",
      }).detail
    ).toBe("box did not report broken totals");
    expect(one(input(), { type: "xlsx_flags_broken_total" }).detail).toBe("no xlsx file this turn");
  });
});

describe("grade — slides_count_within and slides_no_dropped", () => {
  it("slides_count_within compares made with asked, within one by default", () => {
    expect(one(slides(outcome()), { type: "slides_count_within" })).toMatchObject({
      pass: true,
      detail: "made 8 of 8 asked (within 1)",
    });
    expect(one(slides(outcome({ made: 7 })), { type: "slides_count_within" }).pass).toBe(true);
    const far = one(slides(outcome({ made: 5, countNote: "Only five slides had facts." })), {
      type: "slides_count_within",
    });
    expect(far.pass).toBe(false);
    expect(far.detail).toBe(`made 5 of 8 asked (within 1): "Only five slides had facts."`);
    expect(one(slides(outcome({ made: 5 })), { type: "slides_count_within", n: 3 }).pass).toBe(
      true
    );
    expect(one(slides(outcome({ asked: null })), { type: "slides_count_within" }).detail).toBe(
      "the job recorded no slide count asked"
    );
    expect(one(slides(null, { slides: 8 }), { type: "slides_count_within" }).detail).toBe(
      "the job recorded no slide count asked"
    );
    expect(one(input(), { type: "slides_count_within" }).detail).toBe("no pptx file this turn");
  });

  it("slides_no_dropped fails on a dropped slide and names it", () => {
    expect(one(slides(outcome()), { type: "slides_no_dropped" })).toMatchObject({
      pass: true,
      detail: "no slide dropped",
    });
    const dropped = one(
      slides(outcome({ dropped: [{ headline: "Pricing power", why: "its figures failed" }] })),
      { type: "slides_no_dropped" }
    );
    expect(dropped.pass).toBe(false);
    expect(dropped.detail).toBe(`1 slide dropped: "Pricing power" ("its figures failed")`);
    expect(one(slides(null), { type: "slides_no_dropped" }).pass).toBe(false);
  });
});

describe("grade — one_card_per_job and no_offer", () => {
  it("one_card_per_job fails when a job has more than one card", () => {
    expect(one(input(), { type: "one_card_per_job" })).toMatchObject({
      pass: true,
      detail: "no job card on the thread",
    });
    expect(
      one(input({ fileJobCardCounts: { a: 1, b: 1 } }), { type: "one_card_per_job" })
    ).toMatchObject({ pass: true, detail: "2 jobs, one card each" });
    const two = one(input({ fileJobCardCounts: { "abcdef12-0000": 2 } }), {
      type: "one_card_per_job",
    });
    expect(two).toMatchObject({ pass: false, detail: "job abcdef12 has 2 cards" });
  });

  it("no_offer fails on an offer in the answer, on the file step, or among the turn's files", () => {
    expect(one(input(), { type: "no_offer" })).toMatchObject({
      pass: true,
      detail: "no file was offered",
    });
    expect(one(input({ offersOnTurn: ["o1"] }), { type: "no_offer" })).toMatchObject({
      pass: false,
      detail: "1 file offered",
    });
    expect(
      one(input({ files: [offerFile("pptx")], offersOnTurn: ["offer-pptx"] }), { type: "no_offer" })
        .detail
    ).toBe("1 file offered (pptx)");
    // A make_file step that offered nothing is not an offer.
    const refused = input({
      steps: [step("file", { output: { offered: false, offerId: null } }), step("done")],
    });
    expect(one(refused, { type: "no_offer" }).pass).toBe(true);
  });
});
