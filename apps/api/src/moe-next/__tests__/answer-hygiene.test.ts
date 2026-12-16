/**
 * What a model writes that is not an answer (moe-next/answer-hygiene.ts), in the shapes staging saved as analysts'
 * answers, 4 to 12 Nov: DSML tool-call markup (e27c037f, 572caf60), working notes (60eb5e41), a notes lead before an
 * answer, and the loop's own words. The words here are made up. No model call.
 */
import { describe, expect, it } from "vitest";
import {
  answerText,
  inAnalystWords,
  isWorkingNotes,
  withoutNotesLead,
  withoutToolMarkup,
} from "../answer-hygiene.js";

const DSML =
  '<｜DSML｜tool_calls>\n<｜DSML｜invoke name="place_on_canvas">\n<｜DSML｜parameter name="kind" string="true">image</｜DSML｜parameter>\n</｜DSML｜invoke>\n</｜DSML｜tool_calls>';

describe("tool-call markup", () => {
  it("a reply that is only markup is no answer (572caf60: a place_on_canvas block saved as the answer)", () => {
    expect(withoutToolMarkup(`\n\n${DSML}`)).toEqual({ text: "", had: true });
    expect(answerText(`\n\n${DSML}`)).toEqual({ answer: "", markup: true, notes: false });
  });

  it("markup beside words is taken out and the words stay; an unclosed block goes to the end", () => {
    const out = answerText(`The table is on the canvas.\n\n${DSML}`);
    expect(out.answer).toBe("The table is on the canvas.");
    expect(out.markup).toBe(true);
    expect(withoutToolMarkup('Done.\n<｜DSML｜tool_calls>\n<｜DSML｜invoke name="x">').text).toBe(
      "Done."
    );
    expect(withoutToolMarkup("<tool_call>{}</tool_call>Here it is.").text).toBe("Here it is.");
  });

  it("an answer with no markup comes back as it was", () => {
    const text = "Use <b>bold</b> sparingly.";
    expect(withoutToolMarkup(text)).toEqual({ text, had: false });
  });
});

describe("working notes", () => {
  it("a lead of notes is taken off (df9581be, 42552e8b, 868ceb4e)", () => {
    expect(withoutNotesLead("I have what I need. Here's the picture.")).toBe("Here's the picture.");
    expect(
      withoutNotesLead(
        "I have enough to write a solid answer. Let me note the key finding and present it.\n\n---\n\n## Market size"
      )
    ).toBe("## Market size");
    expect(withoutNotesLead("I now have what I need.\n\nRevenue was 12.")).toBe("Revenue was 12.");
    // An answer that opens on its finding stays whole; "Let me know" is the analyst's, not a note.
    expect(withoutNotesLead("Revenue was 12. Let me know if you want more.")).toBe(
      "Revenue was 12. Let me know if you want more."
    );
  });

  it("a reply of notes is no answer (60eb5e41: 56,370 characters of 'Let me …')", () => {
    const notes =
      "I now have what I need. Let me pull the FY25 figures from the table. Let me verify the second one. " +
      "Let me check the third source as well.";
    expect(isWorkingNotes(notes)).toBe(true);
    expect(answerText(notes)).toEqual({ answer: "", markup: false, notes: true });
    expect(isWorkingNotes("Let me know if this helps. Revenue was 12.")).toBe(false);
  });
});

describe("internal words in the analyst's", () => {
  it("the loop's limits are time (9 first answers said 'tool budget', 'search budget' or 'tool rounds')", () => {
    expect(inAnalystWords("I ran out of tool budget before I could place the chart.")).toBe(
      "I ran out of time before I could place the chart."
    );
    expect(inAnalystWords("The chart didn't go through: I ran out of tool rounds.")).toBe(
      "The chart didn't go through: I ran out of time."
    );
    expect(inAnalystWords("The search budget ran out before I could pin it down.")).toBe(
      "Time ran out before I could pin it down."
    );
    expect(inAnalystWords("but my search budget ran out")).toBe("but time ran out");
    expect(inAnalystWords("I ran out of search budget first.")).toBe("I ran out of time first.");
    // The analyst's own subject is never touched.
    expect(inAnalystWords("The EU research budget rose; a paid search budget too.")).toBe(
      "The EU research budget rose; a paid search budget too."
    );
  });

  it("the filing's source check is its source rule (d10ccffd)", () => {
    expect(inAnalystWords("The figures were left out by its source check.")).toBe(
      "The figures were left out by the source rule."
    );
    // An analyst's own words stay.
    expect(inAnalystWords("The marketing budget rose; check the source.")).toBe(
      "The marketing budget rose; check the source."
    );
  });
});
