/**
 * Staging job 307ef068 (eval batch 92e2eff8, case dd08 turn 2), replayed for free: a 4-row deck on India's cold chain
 * whose three table-cited chart slides all lost their charts.
 *
 * fixtures/coldchain-307e.json is the job's own record: the facts as its plan prompt printed them (each figure's
 * [R1:n4] mark taken back out, so readFacts numbers them the same), the outline, and every model reply keyed the way
 * replay.ts keys a call (the headline rewrites in row order: rows 1, 2, 3 are steps 08, 07, 09).
 *
 * On the code before this fix the replay gives the job's round-0 checks word for word: on each table-cited slide code
 * swapped its own chart of the table in for the model's ("Block 1 (bar_ranked) types a figure: "1"" on a slide whose
 * model wrote a column), and every fix round named that block, which the model never wrote and code swapped back in.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readFacts, type FactsInput } from "../facts.js";
import { makeSlides } from "../make.js";
import type { OutlineRow } from "../prompts.js";
import { replayModel, type RecordedReply } from "../replay.js";

const FIXTURE = JSON.parse(
  readFileSync(new URL("./fixtures/coldchain-307e.json", import.meta.url), "utf8")
) as { facts: FactsInput; outline: OutlineRow[]; record: { key: string; text: string }[] };

const record = (replace: Record<string, unknown> = {}): RecordedReply[] =>
  FIXTURE.record.map((r) => {
    const data = r.key in replace ? replace[r.key] : JSON.parse(r.text);
    return { key: r.key, data, text: JSON.stringify(data), usd: 0 };
  });

type Slide = {
  blocks: { type: string; items?: { label: string; value: { ref: string } }[] }[];
  facts: { ref: string; label: string }[];
};

const make = (replies: RecordedReply[]) =>
  makeSlides(
    FIXTURE.facts,
    { outline: FIXTURE.outline, date: "8 November 2026" },
    { model: replayModel(replies), signal: new AbortController().signal }
  );

describe("the staging job 307ef068 (dd08), replayed", () => {
  it("round 0 checks the blocks the model wrote: no code chart that fails the slide's checks is swapped in", async () => {
    const r = await make(record());
    const round0 = new Map(
      (r.log?.checks ?? []).filter((c) => c.round === 0).map((c) => [c.slide, c.failures])
    );
    // The job's round 0 on slide 2 was the code's ranked bars of years: a typed "1" (the part's number in its title)
    // and "The bars are periods in time order". The model's own column stays, with its own gap.
    // Review of #1141 (M1): the title's "$24.9bn for 2025–26" rounds the source's $24.85bn, but that fact is for 2026, so
    // it does not bind (pass 2 had bound it, and the period check then failed the slide).
    expect(round0.get(2)).toEqual(["A column has no value for every point"]);
    // Slide 4: the job's was the code's column (a typed "3", 4 shape failures). The model's own ranked bars stay: what is
    // left is its labels, which a fix round can mend.
    expect(round0.get(4)).toEqual([
      expect.stringMatching(/^"Reefer vehicles" is not the label of 85%'s fact/),
      expect.stringMatching(/^"Integrated packhouses" is not the label of 99.6%'s fact/),
      expect.stringMatching(/^"Cold storage \(bulk\)" is not the label of 10%'s fact/),
    ]);
    // No round names a part's number as a typed figure, and no round names a code chart of a table.
    const all = JSON.stringify(r.log?.checks ?? []);
    expect(all).not.toMatch(/types a figure: \\"[123]\\"/);
    expect(all).not.toContain("Block 1 (column)");
  });

  it("a fix round that answers the failures the model is now shown keeps slide 4's chart, every value traced", async () => {
    // The record's own repair answered failures of the code's column; this one answers what the model is now shown
    // (its bars' labels): the model's fill, each bar labelled with its fact's own label. Its values are unchanged.
    const fill = JSON.parse(FIXTURE.record.find((x) => x.key === "slide 3 fill")!.text) as Slide;
    const labelOf = new Map(fill.facts.map((f) => [f.ref, f.label]));
    const repaired = {
      ...fill,
      blocks: fill.blocks.map((b) => ({
        ...b,
        focus: labelOf.get("R3:n12"),
        items: b.items!.map((i) => ({ ...i, label: labelOf.get(i.value.ref)! })),
      })),
    };
    const r = await make(record({ "slide 3 repair 1": repaired }));
    const facts = readFacts(FIXTURE.facts);
    // Page 4 (the outline's third row) keeps its chart: the model's bars, their values the table's cells.
    const page4 = r.plan.slides[2]!.slide as Slide;
    expect(page4.blocks[0]!.type).toBe("bar_ranked");
    const bars = page4.blocks[0]!.items!;
    expect(bars.map((b) => b.value.ref)).toEqual(["R3:n7", "R3:n12", "R3:n4"]);
    expect(bars.map((b) => facts.figures.get(b.value.ref)!.written)).toEqual([
      "85%",
      "99.6%",
      "10%",
    ]);
    expect(r.plan.dropped.filter((d) => d.slide === 4)).toEqual([]);
  });
});
