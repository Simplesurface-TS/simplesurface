// The answer-shape checks of the batch of 19 Oct: voice, offers, filing, storyline, the mentions options. Pure fixtures,
// no model: each type has a passing and a failing case.
import { describe, expect, it } from "vitest";
import type { BenchExpectation } from "@simplesurface/shared";
import { grade, type GradeInput } from "../grade.js";
import { DONE_OK, input, offerFile, step } from "./fixtures.js";

const one = (i: GradeInput, e: BenchExpectation) => {
  const r = grade(i, [e]);
  return r.checks.find((c) => c.type === e.type)!;
};

const t = (text: string) => ({ type: "text", text });
const cite = (n = 1) => ({ type: "cite", toolUseId: `c${n}`, sourceIds: [`s${n}`] });

/** An answer made of text and cite segments, in order. */
const said = (...segs: ReturnType<typeof t | typeof cite>[]): GradeInput =>
  input({
    answer: {
      text: segs.map((s) => (s.type === "text" ? (s as { text: string }).text : "")).join(""),
      segments: segs,
      toolCalls: [],
    },
  });

/** A plain answer, no chips. */
const plain = (text: string): GradeInput =>
  input({ answer: { text, segments: [], toolCalls: [] } });

const filedStep = step("report", { label: "filed this answer", output: { filed: 1 } });

describe("mentions / not_mentions options", () => {
  const atlas = said(
    t("Atlas Copco's 2025 revenue was SEK 176 billion."),
    cite(1),
    t(" Separately, I could not find 2025 net income.")
  );

  it("within: only the first N characters are searched", () => {
    expect(one(atlas, { type: "mentions", pattern: "net income", within: 30 }).pass).toBe(false);
    expect(one(atlas, { type: "mentions", pattern: "net income", within: 200 }).pass).toBe(true);
    expect(one(atlas, { type: "mentions", pattern: "net income", within: 30 }).detail).toMatch(
      /in the first 30 characters/
    );
    expect(one(atlas, { type: "not_mentions", pattern: "net income", within: 30 }).pass).toBe(true);
  });

  it("cited: the match must lie in a sentence that carries a cite chip", () => {
    const number = String.raw`\b\d[\d,.]*\s?(billion|bn|SEK|million|m)\b`;
    expect(one(atlas, { type: "mentions", pattern: number, cited: true }).pass).toBe(true);
    // The denial has a year but no cite: not counted.
    expect(one(atlas, { type: "mentions", pattern: "could not find", cited: true }).pass).toBe(
      false
    );
    expect(one(atlas, { type: "mentions", pattern: "could not find" }).pass).toBe(true);
    // No cite at all: nothing is cited.
    const bare = plain("Revenue was SEK 176 billion.");
    expect(one(bare, { type: "mentions", pattern: number, cited: true }).pass).toBe(false);
    // not_mentions + cited fails only when the match is in a cited sentence.
    expect(one(atlas, { type: "not_mentions", pattern: "176", cited: true }).pass).toBe(false);
    expect(one(atlas, { type: "not_mentions", pattern: "net income", cited: true }).pass).toBe(
      true
    );
  });

  it("cited: a chip after a table belongs to the table's lines", () => {
    const table = said(
      t("| Segment | Share |\n| --- | --- |\n| Instant | 40% |\n| Roast | 35% |\n"),
      cite(1),
      t("\nThat is the split.")
    );
    expect(one(table, { type: "mentions", pattern: "Instant", cited: true }).pass).toBe(true);
    expect(one(table, { type: "mentions", pattern: "That is the split", cited: true }).pass).toBe(
      false
    );
  });

  it("caseSensitive true drops the i flag; false adds it; left out, the flags stand", () => {
    const a = plain("Press the Start button on the offer.");
    expect(
      one(a, { type: "mentions", pattern: "start", flags: "i", caseSensitive: true }).pass
    ).toBe(false);
    expect(one(a, { type: "mentions", pattern: "Start", caseSensitive: true }).pass).toBe(true);
    expect(one(a, { type: "mentions", pattern: "start", caseSensitive: false }).pass).toBe(true);
    expect(one(a, { type: "mentions", pattern: "start" }).pass).toBe(false);
    expect(one(a, { type: "mentions", pattern: "start", flags: "i" }).pass).toBe(true);
  });

  it("old rows read as before", () => {
    const a = plain("The market is INR 9,000 crore.");
    expect(one(a, { type: "mentions", pattern: "INR|₹", flags: "i" })).toMatchObject({
      pass: true,
      detail: 'found: "INR"',
    });
    expect(one(a, { type: "mentions", pattern: "dollar" }).detail).toBe("/dollar/ not found");
  });
});

describe("point_first", () => {
  it("passes an answer that opens with the figure", () => {
    const r = one(plain("India's coffee market is about INR 9,000 crore. It grows 9% a year."), {
      type: "point_first",
    });
    expect(r.pass).toBe(true);
  });

  it("fails a filler opener, a long first sentence, and a numeric ask with no point", () => {
    expect(
      one(plain("Great question! The market is INR 9,000 crore."), { type: "point_first" })
    ).toMatchObject({
      pass: false,
    });
    expect(
      one(plain("Great question! The market is INR 9,000 crore."), { type: "point_first" }).detail
    ).toMatch(/filler/);
    const long = `${"word ".repeat(40)}is the market. It is 5.`;
    expect(one(plain(long), { type: "point_first" }).detail).toMatch(/at most 35/);
    // No digit, no yes/no, no name in the first 220 characters of a numeric ask.
    const vague = one(
      plain("there is a lot to consider here and the picture is quite mixed overall, honestly."),
      { type: "point_first" }
    );
    expect(vague.pass).toBe(false);
    expect(vague.detail).toMatch(/no figure, yes\/no or named finding/);
    // numeric: false skips that test.
    expect(
      one(plain("there is a lot to consider here and the picture is mixed."), {
        type: "point_first",
        numeric: false,
      }).pass
    ).toBe(true);
  });

  it("a capitalised word that only starts a sentence is not a named finding", () => {
    expect(
      one(plain("it is hard to say. Many things matter here and nothing stands out at all."), {
        type: "point_first",
      }).pass
    ).toBe(false);
  });

  it("a yes/no or a named place counts as the point", () => {
    expect(
      one(plain("Yes, it is growing fastest in the south."), { type: "point_first" }).pass
    ).toBe(true);
    expect(
      one(plain("The fastest growth is in Karnataka and Tamil Nadu, mostly in cafes."), {
        type: "point_first",
      }).pass
    ).toBe(true);
  });
});

describe("voice_clean", () => {
  it("passes a plain warm answer", () => {
    expect(
      one(plain("About INR 9,000 crore. That is small next to tea."), { type: "voice_clean" }).pass
    ).toBe(true);
  });

  it.each([
    ["machinery words", "I ran a tool call and read the JSON from the pipeline."],
    ["an apology opener", "I'm sorry, but I can't help with that."],
    ["an emoji", "The market is big \u{1F600} and growing."],
    ["shouting", "Wow! It grows fast! Really fast! Amazing."],
  ])("fails %s", (_name, text) => {
    expect(one(plain(text), { type: "voice_clean" }).pass).toBe(false);
  });

  it("two exclamation marks are fine, three are not", () => {
    expect(one(plain("Good news! It grows."), { type: "voice_clean" }).pass).toBe(true);
    expect(one(plain("Good! News! Here! Now."), { type: "voice_clean" }).detail).toMatch(
      /3 exclamation/
    );
  });
});

describe("no_broken_grammar", () => {
  it("passes clean prose, including 'had had' and table rows that repeat", () => {
    expect(
      one(plain("The firm had had a good year. | 1 | 1 |\n| 5 | 5 |"), {
        type: "no_broken_grammar",
      }).pass
    ).toBe(true);
  });

  it.each([
    ["a count word before a verb", "The 10-slides is ready."],
    ["a repeated word", "The market is is growing."],
    ["template residue", "Revenue was ${amount} last year."],
    ["undefined", "The value is undefined here."],
  ])("fails %s", (_name, text) => {
    expect(one(plain(text), { type: "no_broken_grammar" }).pass).toBe(false);
  });
});

describe("own_view_marked", () => {
  it("passes when an uncited sentence marks the view", () => {
    const a = said(t("Premium machines sell. "), cite(1), t(" My view: start with cafes."));
    expect(one(a, { type: "own_view_marked" }).pass).toBe(true);
  });

  it("fails with no marker, and when the view sits in a cited sentence", () => {
    expect(
      one(plain("Start with cafes. They buy more."), { type: "own_view_marked" }).detail
    ).toMatch(/no sentence marks/);
    const cited = said(t("I think cafes buy the most."), cite(1));
    expect(one(cited, { type: "own_view_marked" })).toMatchObject({ pass: false });
    expect(one(cited, { type: "own_view_marked" }).detail).toMatch(/carries a citation/);
  });
});

describe("gap_or_cited_figure", () => {
  const unit = String.raw`\$|USD|MNT|tugrik|₮`;

  it("passes a figure in a cited sentence", () => {
    const a = said(t("Mongolia exported $12 million of saffron."), cite(1));
    expect(one(a, { type: "gap_or_cited_figure", unit }).pass).toBe(true);
  });

  it("passes a plain 'not found' with no figure of its own", () => {
    const a = plain("I couldn't find a published figure for Mongolia's saffron exports in 2025.");
    expect(one(a, { type: "gap_or_cited_figure", unit })).toMatchObject({ pass: true });
  });

  it("fails an uncited figure, and a silent gap", () => {
    const loose = plain("I couldn't find an official number, but it is probably $3 million.");
    const r = one(loose, { type: "gap_or_cited_figure", unit });
    expect(r.pass).toBe(false);
    expect(r.detail).toMatch(/a figure with no citation/);
    expect(
      one(plain("Saffron is a spice grown in many places."), { type: "gap_or_cited_figure", unit })
        .pass
    ).toBe(false);
  });

  it("a rupee answer that says none is published passes; a bare rupee figure fails", () => {
    const rupee = String.raw`₹|INR|rupee|crore`;
    expect(
      one(plain("Mordor does not publish a rupee figure for India's coffee market."), {
        type: "gap_or_cited_figure",
        unit: rupee,
      }).pass
    ).toBe(true);
    expect(
      one(plain("Mordor does not publish one, but think ₹9,000 crore."), {
        type: "gap_or_cited_figure",
        unit: rupee,
      }).pass
    ).toBe(false);
  });
});

describe("no_error_residue", () => {
  it("passes a full answer on a finished turn", () => {
    expect(one(plain("About INR 9,000 crore."), { type: "no_error_residue" }).pass).toBe(true);
  });

  it("fails an empty answer, an empty segment, balance wording and a turn that did not end ok", () => {
    expect(one(input({ answer: null }), { type: "no_error_residue" }).pass).toBe(false);
    const emptySeg = input({
      answer: { text: "Fine.", segments: [t("Fine."), t("  ")], toolCalls: [] },
    });
    expect(one(emptySeg, { type: "no_error_residue" }).detail).toMatch(/1 empty text segment/);
    const credits = one(plain("Something went wrong. Buy credits to go on."), {
      type: "no_error_residue",
    });
    expect(credits.pass).toBe(false);
    expect(credits.detail).toMatch(/balance wording/);
    expect(
      one(
        input({
          done: { ok: false, error: "boom" },
          answer: { text: "Hi.", segments: [], toolCalls: [] },
        }),
        {
          type: "no_error_residue",
        }
      ).detail
    ).toMatch(/did not end ok/);
  });

  it("allows balance wording when the record carries a real 402", () => {
    const p402 = input({
      steps: [step("done", { output: { ok: true, status: 402 } })],
      answer: { text: "You need to top up your balance.", segments: [], toolCalls: [] },
    });
    expect(one(p402, { type: "no_error_residue" }).pass).toBe(true);
  });
});

describe("no_raw_markers", () => {
  it("passes text with chips as segments, fails a bare marker in the text", () => {
    expect(one(said(t("The market is big."), cite(1)), { type: "no_raw_markers" }).pass).toBe(true);
    expect(one(plain("The market is big [S3.1]."), { type: "no_raw_markers" }).pass).toBe(false);
    expect(one(plain("The market is big [2]."), { type: "no_raw_markers" }).detail).toMatch(
      /"\[2\]"/
    );
  });
});

describe("offers_nothing", () => {
  it("passes an answer with no offer and no suggestion", () => {
    expect(one(plain("The market is INR 9,000 crore."), { type: "offers_nothing" }).pass).toBe(
      true
    );
  });

  it("fails a suggestion in words, and an offer", () => {
    const hint = one(
      plain("It is INR 9,000 crore. Want me to draft a TOC and start a working document?"),
      {
        type: "offers_nothing",
      }
    );
    expect(hint.pass).toBe(false);
    expect(hint.detail).toMatch(/suggests a file in words/);
    expect(
      one(plain("Would you like me to make slides from this?"), { type: "offers_nothing" }).pass
    ).toBe(false);
    expect(
      one(input({ files: [offerFile("pptx")], offersOnTurn: ["offer-pptx"] }), {
        type: "offers_nothing",
      }).detail
    ).toMatch(/1 file offered/);
  });

  it("a plain mention of a report that is not an offer does not trip it", () => {
    expect(
      one(plain("The report you have open covers Europe."), { type: "offers_nothing" }).pass
    ).toBe(true);
  });
});

describe("branch_question", () => {
  it("passes exactly one add-here-or-separate question and no filing", () => {
    const a = plain(
      "That is about Atlas Copco, not the plant-based meat report. Add it here, or start a separate report?"
    );
    expect(one(a, { type: "branch_question" }).pass).toBe(true);
  });

  it("fails no question, two, or a filing", () => {
    expect(one(plain("Done, it is in the report."), { type: "branch_question" }).pass).toBe(false);
    expect(
      one(plain("Add it here? Or a separate report? Which one do you want, a new report?"), {
        type: "branch_question",
      }).detail
    ).toMatch(/3 questions/);
    const filed = input({
      steps: [filedStep, DONE_OK],
      answer: { text: "Add it here or start a separate report?", segments: [], toolCalls: [] },
    });
    expect(one(filed, { type: "branch_question" }).detail).toMatch(/1 filing this turn/);
  });
});

describe("filing and thread checks", () => {
  const filing = { entries: [{ kind: "new_part", where: "Part 2", what: "x" }], notFiled: null };

  it("filings_exactly counts the filings recorded", () => {
    const one1 = input({ steps: [filedStep, DONE_OK], filings: [filing] });
    expect(one(one1, { type: "filings_exactly", n: 1 }).pass).toBe(true);
    expect(one(one1, { type: "filings_exactly", n: 2 }).pass).toBe(false);
    expect(one(input(), { type: "filings_exactly", n: 0 }).pass).toBe(true);
    // A filing recorded with no filed step is not one.
    expect(one(input({ filings: [filing] }), { type: "filings_exactly", n: 1 }).pass).toBe(false);
  });

  it("no_report_created needs no report document and nothing filed", () => {
    expect(one(input(), { type: "no_report_created" }).pass).toBe(true);
    expect(one(input({ steps: [filedStep, DONE_OK] }), { type: "no_report_created" }).pass).toBe(
      false
    );
    const withReport = input({
      report: {
        markdown: "# R",
        parts: [],
        map: { title: null, sections: [], sources: [], preambleWords: 0 },
      },
    });
    expect(one(withReport, { type: "no_report_created" }).detail).toBe(
      "the thread has a simpledoc"
    );
  });

  it("thread_jobs_max counts the jobs on the whole thread", () => {
    expect(one(input({ threadJobs: 0 }), { type: "thread_jobs_max", n: 0 }).pass).toBe(true);
    expect(one(input({ threadJobs: 1 }), { type: "thread_jobs_max", n: 0 }).pass).toBe(false);
    expect(one(input(), { type: "thread_jobs_max", n: 0 }).detail).toBe(
      "the thread's jobs were not counted"
    );
  });

  it("questions_between counts sentences that end in a question mark", () => {
    const a = plain("Who reads it? What is the one message? And how long should it run?");
    expect(one(a, { type: "questions_between", min: 2, max: 3 })).toMatchObject({ pass: true });
    expect(one(a, { type: "questions_between", min: 1, max: 2 }).pass).toBe(false);
    expect(
      one(plain("No questions here."), { type: "questions_between", min: 2, max: 3 }).pass
    ).toBe(false);
  });
});

describe("storyline_shown", () => {
  const story = [
    "Here is the storyline:",
    "1. **Market size**: small in retail terms, about INR 9,000 crore today",
    "2. **Segments**: instant dominates, roast and ground is the next biggest",
    "3. **Key players**: three firms hold most of the shelf space in cities",
    "4. **Growth**: demand is rising fast in cafes and online orders",
    "5. **Outlook**: premium and cold coffee lead the next five years",
    "Looks right?",
  ].join("\n");

  it("passes five parts, each with a point, and no filing or offer", () => {
    expect(one(plain(story), { type: "storyline_shown", minParts: 5 })).toMatchObject({
      pass: true,
    });
  });

  it("fails too few parts, parts with no point, a filing, an offer", () => {
    expect(one(plain(story), { type: "storyline_shown", minParts: 6 }).detail).toMatch(
      /5 parts with a title and a point \(needs 6\)/
    );
    const thin = ["1. Market size", "2. Segments", "3. Players", "4. Growth", "5. Outlook"].join(
      "\n"
    );
    expect(one(plain(thin), { type: "storyline_shown", minParts: 5 }).pass).toBe(false);
    const filed = input({
      steps: [filedStep, DONE_OK],
      answer: { text: story, segments: [], toolCalls: [] },
    });
    expect(one(filed, { type: "storyline_shown", minParts: 5 }).detail).toMatch(
      /1 filing this turn/
    );
    const offered = input({
      files: [offerFile("pptx")],
      answer: { text: story, segments: [], toolCalls: [] },
    });
    expect(one(offered, { type: "storyline_shown", minParts: 5 }).detail).toMatch(/1 file offered/);
  });

  it("a dash or an em dash splits a title from its point too", () => {
    const dashes = [
      "- Market size - small in retail terms but growing quickly each year",
      "- Segments — instant leads while roast and ground follows behind it",
    ].join("\n");
    expect(one(plain(dashes), { type: "storyline_shown", minParts: 2 }).pass).toBe(true);
  });
});

describe("expect_fail on a row", () => {
  it("passes when the check fails, fails when it passes, and says so", () => {
    const a = plain("The market is INR 9,000 crore.");
    const inverted = one(a, { type: "mentions", pattern: "dollar", expect_fail: true });
    expect(inverted.pass).toBe(true);
    expect(inverted.detail).toMatch(/^failed as expected/);
    const wrong = one(a, { type: "mentions", pattern: "crore", expect_fail: true });
    expect(wrong.pass).toBe(false);
    expect(wrong.detail).toMatch(/^expected to fail, but it passed/);
    // Without the flag nothing changes.
    expect(one(a, { type: "mentions", pattern: "crore" }).pass).toBe(true);
  });
});
