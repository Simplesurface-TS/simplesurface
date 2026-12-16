/**
 * C6: the design check. The vision review's flags carry a suggested fix; what remains after the maker's one fix round is
 * ranked and capped at 8; the outcome says whether the check ran, what it found, what the fix round changed and fixed,
 * and what is left; a check that fails never fails the deck. The formatters are what Moe reads (the briefing's job
 * line, `read job://…`).
 */
import { describe, expect, it } from "vitest";
import type { CallOpts } from "../../moe-next/llm.js";
import {
  designCheckLines,
  designCheckOf,
  designCheckSummary,
  MAX_FINDINGS,
  rankFindings,
} from "../design-check.js";
import { editSlide } from "../edit.js";
import { visualReview } from "../visual-review.js";
import type { DesignFinding, MakerDeps } from "../types.js";
import { fakeModel, makeDeck, sampleFacts, slidesXml } from "./fake-model.js";

const DATE = "3 November 2026";
const deps = (extra: Partial<MakerDeps> = {}): MakerDeps => ({
  model: fakeModel().model,
  signal: new AbortController().signal,
  ...extra,
});
const render = async (pptx: Buffer) =>
  Array.from({ length: slidesXml(pptx).size }, (_, i) => ({ n: i + 1, png: Buffer.from("png") }));
const f = (page: number, severity: "high" | "medium" = "medium", fix?: string): DesignFinding => ({
  page,
  text: `Something on ${page}`,
  severity,
  ...(fix ? { fix } : {}),
});

describe("the findings Moe reads", () => {
  it("ranks high before medium, then by page, and keeps 8", () => {
    const ranked = rankFindings([
      f(9),
      f(4, "high"),
      f(2),
      f(7, "high"),
      ...[10, 11, 12, 13, 14].map((p) => f(p)),
    ]);
    expect(ranked.map((x) => `${x.severity[0]}${x.page}`)).toEqual([
      "h4",
      "h7",
      "m2",
      "m9",
      "m10",
      "m11",
      "m12",
      "m13",
    ]);
    expect(ranked).toHaveLength(MAX_FINDINGS);
  });

  it("counts the fix round literally: 5 found, 3 fixed on slides 2, 4, 6; 2 left: slides 4, 7 (§8.1)", () => {
    const { check, residue } = designCheckOf({
      looked: [2, 3, 4, 5, 6, 7],
      first: { flags: [f(2), f(4, "high"), f(4), f(6), f(7)], unchecked: [] },
      fixRound: true,
      changed: [2, 4, 6],
      again: { flags: [f(4, "high", "Shorten the headline to one line")], unchecked: [] },
    });
    expect(check).toMatchObject({ ran: true, found: 5, fixed: 3, fixedOn: [2, 4, 6], left: 2 });
    expect(residue.map((x) => x.page).sort()).toEqual([4, 7]);
    const outcome = { designCheck: check };
    expect(designCheckSummary(outcome)).toBe(
      "Design check: 5 found, 3 fixed on slides 2, 4, 6; 2 left: slides 4, 7."
    );
    expect(designCheckLines(outcome)).toEqual([
      "Design check: 5 found, 3 fixed on slides 2, 4, 6; 2 left: slides 4, 7.",
      "Its fix round changed slides 2, 4, 6.",
      "Slide 4: Something on 4 Fix: Shorten the headline to one line",
      "Slide 7: Something on 7",
    ]);
  });

  it("counts nothing fixed that no second look confirmed", () => {
    // The second look could not be drawn: the changed page keeps its first findings.
    const lost = designCheckOf({
      looked: [2, 3],
      first: { flags: [f(2), f(3)], unchecked: [] },
      fixRound: true,
      changed: [2],
      again: null,
    });
    expect(lost.check).toMatchObject({ found: 2, fixed: 0, left: 2, changed: [2] });
    expect(designCheckSummary({ designCheck: lost.check })).toBe(
      "Design check: 2 found, none fixed; 2 left: slides 2, 3."
    );
    // A second look that sees more on a changed page never counts below nothing.
    const worse = designCheckOf({
      looked: [2],
      first: { flags: [f(2)], unchecked: [] },
      fixRound: true,
      changed: [2],
      again: { flags: [f(2), f(2)], unchecked: [] },
    });
    expect(worse.check).toMatchObject({ found: 1, fixed: 0, left: 2 });
  });

  it("says when there was no fix round, when nothing is left, and the pages not looked at", () => {
    const noRound = designCheckOf({
      looked: [2, 3],
      first: { flags: [f(3)], unchecked: [] },
      fixRound: false,
      changed: [],
    }).check;
    expect(designCheckSummary({ designCheck: noRound })).toBe(
      "Design check: 1 found, no fix round; 1 left: slide 3."
    );
    const allFixed = designCheckOf({
      looked: [2, 3],
      first: { flags: [f(3)], unchecked: [] },
      fixRound: true,
      changed: [3],
      again: { flags: [], unchecked: [] },
    }).check;
    expect(designCheckSummary({ designCheck: allFixed })).toBe(
      "Design check: 1 found, 1 fixed on slide 3; none left."
    );
    const partly = designCheckOf({
      looked: [2, 3, 4, 5, 6],
      first: { flags: [], unchecked: [5, 6] },
      fixRound: false,
      changed: [],
    }).check;
    expect(designCheckSummary({ designCheck: partly })).toBe(
      "Design check: 0 found; not looked at: slides 5, 6."
    );
    const clean = designCheckOf({
      looked: [2],
      first: { flags: [], unchecked: [] },
      fixRound: false,
      changed: [],
    }).check;
    expect(designCheckSummary({ designCheck: clean })).toBe("Design check: nothing to fix.");
  });

  it("lists 8 findings and says how many more", () => {
    const many = designCheckOf({
      looked: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
      first: { flags: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((p) => f(p)), unchecked: [] },
      fixRound: false,
      changed: [],
    }).check;
    const lines = designCheckLines({ designCheck: many });
    expect(lines[0]).toBe(
      "Design check: 10 found, no fix round; 10 left: slides 2, 3, 4, 5, 6, 7, 8, 9, 10, 11."
    );
    expect(lines.filter((l) => l.startsWith("Slide "))).toHaveLength(8);
    expect(lines.at(-1)).toBe("2 more not listed.");
  });

  it("gives no line for a job made before the design check, and the reason when it did not run", () => {
    expect(designCheckSummary({ problems: [{ page: 3, text: "old" }] })).toBeNull();
    expect(designCheckSummary(null)).toBeNull();
    expect(designCheckLines(undefined)).toEqual([]);
    expect(designCheckSummary({ designCheck: { ran: false, why: "renderer" } })).toBe(
      "Design check did not run: the slides could not be drawn."
    );
    expect(designCheckSummary({ designCheck: { ran: false, why: "budget" } })).toMatch(/limit/);
    expect(designCheckLines({ designCheck: { ran: false, why: "failed" } })).toEqual([
      "Design check did not run: the check's model call failed.",
    ]);
    expect(designCheckSummary({ designCheck: { ran: false, why: "other" } })).toBeNull();
  });
});

describe("the vision review", () => {
  it("parses each flag's suggested fix, and a failed call's pages come back unchecked, never thrown", async () => {
    const asked: string[] = [];
    let calls = 0;
    const client = {
      chatJSON: (async (o: CallOpts) => {
        asked.push(o.model);
        calls++;
        if (calls === 2) throw new Error("host down");
        return {
          data: {
            flags: [
              {
                slide: 2,
                severity: "high",
                message: "Text runs off",
                fix: "Cut the second bullet",
              },
              { slide: 3, severity: "medium", message: "Empty right half" },
              { slide: 99, severity: "high", message: "Not in this batch" },
            ],
          },
          calls: [],
        };
      }) as never,
    };
    const images = [2, 3, 4, 5, 6, 7].map((n) => ({ n, png: Buffer.from("png") }));
    const r = await visualReview(images, { client, model: "image-reader" });
    expect(asked).toEqual(["image-reader", "image-reader"]);
    expect(r.flags).toEqual([
      { slide: 2, severity: "high", message: "Text runs off", fix: "Cut the second bullet" },
      { slide: 3, severity: "medium", message: "Empty right half" },
    ]);
    expect(r.failed).toEqual([6, 7]);
  });
});

describe("the design check on a deck", () => {
  it("records what the first look found, the fix round's change and what is left; the fix reaches the round", async () => {
    const reviewed: number[][] = [];
    const fake = fakeModel();
    const sent: string[] = [];
    const model = {
      chatJSON: ((o: CallOpts) => {
        sent.push(JSON.stringify(o.messages));
        return (fake.model.chatJSON as unknown as (o: CallOpts) => Promise<unknown>)(o);
      }) as never,
    };
    const r = await makeDeck(
      sampleFacts(),
      { pages: 6, date: DATE },
      deps({
        model,
        render,
        review: async (images) => {
          reviewed.push(images.map((i) => i.n));
          return {
            flags:
              reviewed.length === 1
                ? [
                    { slide: 3, severity: "high", message: "Tiles crowd", fix: "Use two tiles" },
                    { slide: 5, severity: "low", message: "A little tight" },
                  ]
                : [],
          };
        },
      })
    );
    expect(reviewed).toEqual([[2, 3, 4, 5, 6], [3]]);
    // The fix round reads the finding with the check's suggested fix.
    expect(sent.some((m) => m.includes("Visual: Tiles crowd Suggested fix: Use two tiles"))).toBe(
      true
    );
    expect(r.designCheck).toMatchObject({
      ran: true,
      looked: [2, 3, 4, 5, 6],
      found: 1,
      fixRound: true,
      changed: [3],
      fixed: 1,
      left: 0,
      findings: [],
    });
    expect(r.plan.problems).toEqual([]);
  });

  it("a review that throws leaves the deck made, and says the check did not run", async () => {
    const r = await makeDeck(
      sampleFacts(),
      { pages: 5, date: DATE },
      deps({
        render,
        review: async () => {
          throw new Error("model down");
        },
      })
    );
    expect(r.pages).toHaveLength(5);
    expect(r.designCheck).toEqual({ ran: false, why: "failed" });
    expect(r.plan.problems).toEqual([]);
  });

  it("the renderer down, none here, or the budget reached: the outcome says which", async () => {
    const down = await makeDeck(
      sampleFacts(),
      { pages: 4, date: DATE },
      deps({
        render: async () => {
          throw new Error("Document Server down");
        },
        review: async () => ({ flags: [] }),
      })
    );
    expect(down.designCheck).toEqual({ ran: false, why: "renderer" });
    expect(down.plan.unreviewed).toBe(true);
    const none = await makeDeck(sampleFacts(), { pages: 4, date: DATE }, deps());
    expect(none.designCheck).toEqual({ ran: false, why: "renderer" });
    let reviewedAtLimit = false;
    const spent = await makeDeck(
      sampleFacts(),
      { pages: 4, date: DATE },
      deps({
        render,
        review: async () => {
          reviewedAtLimit = true;
          return { flags: [] };
        },
        overBudget: () => true,
      })
    );
    expect(spent.designCheck).toEqual({ ran: false, why: "budget" });
    expect(reviewedAtLimit).toBe(false);
  });

  it("ranks and caps what is left at 8, with the whole count kept", async () => {
    const r = await makeDeck(
      sampleFacts(),
      { pages: 12, date: DATE },
      deps({
        render,
        // Every page flagged on every look: the fix round changes them, and the second look flags them again.
        review: async (images) => ({
          flags: images.map((i) => ({
            slide: i.n,
            severity: i.n % 2 ? "high" : "medium",
            message: `Crowded ${i.n}`,
          })),
        }),
      })
    );
    expect(r.plan.problems).toHaveLength(8);
    const sev = r.plan.problems.map((p) => p.severity);
    expect(sev.indexOf("medium")).toBeGreaterThan(sev.lastIndexOf("high"));
    expect(r.designCheck).toMatchObject({ ran: true, found: 11, left: 11 });
  });

  it("an edit looks again at the slide it wrote and merges its findings over that page", async () => {
    const made = await makeDeck(
      sampleFacts(),
      { pages: 6, date: DATE },
      deps({
        render,
        review: async (images) => ({
          flags: images
            .filter((i) => i.n === 3 || i.n === 5)
            .map((i) => ({ slide: i.n, severity: "medium", message: `Old ${i.n}` })),
        }),
      })
    );
    // The fix round in this fake changes 3 and 5 and the second look still flags them.
    expect(made.plan.problems.map((p) => p.page)).toEqual([3, 5]);
    const edited = await editSlide(
      { plan: made.plan, facts: sampleFacts() },
      3,
      "Plainer",
      deps({
        render,
        review: async (images) => ({
          flags: images.map((i) => ({
            slide: i.n,
            severity: "high",
            message: `New ${i.n}`,
            fix: "Fewer words",
          })),
        }),
      })
    );
    expect(edited.plan.problems.map((p) => [p.page, p.text])).toEqual([
      [3, "New 3"],
      [5, "Old 5"],
    ]);
    expect(edited.designCheck).toMatchObject({ ran: true, looked: [3], found: 1, left: 1 });
  });
});
