/**
 * The figure check's note comes out of a file's text cleanly, and is counted (#trim, fix 5). Moe writes only
 * "(estimate)" now; the old marks are still read, for a simpledoc filed before 22 Oct or one an analyst typed.
 */
import { describe, expect, it } from "vitest";
import { stripCheckNotes } from "../check-notes.js";
import { MOE_ESTIMATE } from "../figure-check.js";

/** The marks the check wrote before 22 Oct, as older simpledocs carry them. */
const NO_SOURCE = "(no source)";
const SNIPPET_ONLY = "(source not read)";
const toCheck = (why?: string): string => (why ? `(to check: ${why})` : "(to check)");
const NOT_FOUND = "not in the cited source";
const CUT_SHORT = "only part of the source page was read";

describe("stripCheckNotes", () => {
  it("takes out Moe's estimate note", () => {
    expect(stripCheckNotes(`Some 4,000–5,000 ${MOE_ESTIMATE} installers.`)).toEqual({
      markdown: "Some 4,000–5,000 installers.",
      notes: 1,
    });
  });

  it("takes a note out mid-sentence with no double space and no stray punctuation", () => {
    const md = `Revenue was $5m ${toCheck(NOT_FOUND)}. Costs rose ${toCheck("source says $2.5m+")} by a third.`;
    expect(stripCheckNotes(md)).toEqual({
      markdown: "Revenue was $5m. Costs rose by a third.",
      notes: 2,
    });
  });

  it("takes out the note at the end of a sentence with no source", () => {
    expect(stripCheckNotes(`Margins hold at 40% ${NO_SOURCE}.`).markdown).toBe(
      "Margins hold at 40%."
    );
    expect(stripCheckNotes(`Margins hold at 40% ${NO_SOURCE}`).markdown).toBe(
      "Margins hold at 40%"
    );
  });

  it("keeps closing markup and brackets tight", () => {
    expect(
      stripCheckNotes(`**$5m ${toCheck(CUT_SHORT)}**, then (about $6m ${NO_SOURCE}).`).markdown
    ).toBe("**$5m**, then (about $6m).");
  });

  it("takes a note out of a table cell and keeps the row's bars", () => {
    const md = [
      "| Brand | Share |",
      "| --- | --- |",
      `| Nespresso | 38% ${toCheck(NOT_FOUND)} |`,
      `| Private label | 21% ${NO_SOURCE} |`,
      `| Other | ${NO_SOURCE} |`,
    ].join("\n");
    const r = stripCheckNotes(md);
    expect(r.notes).toBe(3);
    expect(r.markdown).toBe(
      [
        "| Brand | Share |",
        "| --- | --- |",
        "| Nespresso | 38% |",
        "| Private label | 21% |",
        "| Other | |",
      ].join("\n")
    );
  });

  it("leaves an empty line where the text was only a note, never joining the lines around it", () => {
    const md = `First paragraph.\n\n${NO_SOURCE}\n\nLast paragraph.`;
    expect(stripCheckNotes(md)).toEqual({
      markdown: "First paragraph.\n\n\n\nLast paragraph.",
      notes: 1,
    });
  });

  it("takes out every kind of note an older simpledoc carries: an estimate, a search result, a bare 'to check'", () => {
    const md = `About 2,000–3,000 firms ${MOE_ESTIMATE}, a £7,500 grant ${SNIPPET_ONLY} and 12% ${toCheck()}.`;
    expect(stripCheckNotes(md)).toEqual({
      markdown: "About 2,000–3,000 firms, a £7,500 grant and 12%.",
      notes: 3,
    });
  });

  it("changes nothing in text without notes, ordinary brackets included", () => {
    const md = "Sales (in 2025) rose 12% [1]. See [the source](https://example.com/a_(b)).";
    expect(stripCheckNotes(md)).toEqual({ markdown: md, notes: 0 });
  });
});
