/**
 * PRD 3.5.18 (28 Nov): the analyst's own contents list becomes the simpledoc's parts exactly as written. Seen 3 Nov:
 * five parts in their order, but the first heading renamed. The check reads their list from their message, compares
 * the headings Moe files, and sends a renamed or missing heading back once, named; it never rewrites Moe's content.
 */
import { describe, expect, it } from "vitest";
import { analystContents, contentsDrift, driftWords, headingsOf } from "../own-contents.js";
import { ownContentsHeld } from "../../routes/moe/put-in-report.js";
import { contentsOf } from "../put-in-report.js";
import { MOE, MOE_STORYLINE } from "../agent.js";

const ASK = [
  "Write me a simpledoc on heat pumps in Germany with these parts:",
  "1. Why now",
  "2. Market size",
  "3. Who sells what",
  "4. Risks: what could stop it",
  "5. What we recommend",
  "Use what we already found.",
].join("\n");

describe("the analyst's list, read from their message", () => {
  it("is the run of numbered, bulleted or heading lines, in their words", () => {
    expect(analystContents(ASK)).toEqual([
      "Why now",
      "Market size",
      "Who sells what",
      "Risks: what could stop it",
      "What we recommend",
    ]);
    expect(analystContents("- Context\n- The ask\n\n- Next steps")).toEqual([
      "Context",
      "The ask",
      "Next steps",
    ]);
  });

  it("is nothing when the message holds no list", () => {
    expect(analystContents("Make me a simpledoc on heat pumps.")).toBeNull();
    expect(analystContents("1. Just one line")).toBeNull();
    expect(analystContents(null)).toBeNull();
  });
});

describe("Moe's headings against theirs", () => {
  const theirs = analystContents(ASK)!;

  it("kept word for word (a lead number, case or a note after a colon aside): no drift", () => {
    const ours = headingsOf(
      "# Heat pumps in Germany\n\n## 1. Why now\n\n## Market Size\n\n## Who sells what\n\n## Risks\n\n## What we recommend"
    );
    expect(ours).toEqual([
      "1. Why now",
      "Market Size",
      "Who sells what",
      "Risks",
      "What we recommend",
    ]);
    expect(contentsDrift(theirs, ours)).toBeNull();
  });

  it("the first heading renamed (seen 3 Nov) is named, with the heading filed in its place", () => {
    const ours = [
      "Executive summary",
      "Market size",
      "Who sells what",
      "Risks",
      "What we recommend",
    ];
    const drift = contentsDrift(theirs, ours)!;
    expect(drift).toEqual({
      renamed: [{ theirs: "Why now", ours: "Executive summary" }],
      missing: [],
    });
    expect(driftWords(drift)).toBe('"Why now" filed as "Executive summary"');
  });

  it("a heading left out is named", () => {
    const drift = contentsDrift(theirs, ["Why now", "Market size", "Who sells what", "Risks"])!;
    expect(drift.missing).toEqual(["What we recommend"]);
  });

  it("an outline Moe wrote itself is not held to their list (fewer than half of theirs in it)", () => {
    expect(contentsDrift(theirs, ["Context", "Demand", "Supply", "Prices", "Outlook"])).toBeNull();
  });

  it("reads a contents list the filing would take (contentsOf), the same way", () => {
    const list = contentsOf(
      "## Executive summary\n\n## Market size\n\n## Who sells what\n\n## Risks\n\n## What we recommend"
    )!;
    const drift = contentsDrift(
      theirs,
      list.entries.map((e) => e.title)
    );
    expect(drift?.renamed).toEqual([{ theirs: "Why now", ours: "Executive summary" }]);
  });
});

describe("put_in_report sends a renamed heading back once (a flag, never an override)", () => {
  const ours = {
    entries: ["Executive summary", "Market size", "Who sells what", "Risks", "What we recommend"],
  };

  it("names the change, then lets the same list through when Moe sends it again", () => {
    const thread = `t-${Math.random()}`;
    const first = ownContentsHeld(
      thread,
      ["hello", ASK, "Use what we already found."],
      ours,
      1_000
    );
    expect(first).toContain('"Why now" filed as "Executive summary"');
    expect(first).toContain("word for word");
    expect(first).not.toMatch(/put_in_report|make_file/);
    // Moe insists (the analyst may have asked for the change): it goes in.
    expect(ownContentsHeld(thread, [ASK], ours, 2_000)).toBeNull();
  });

  it("says nothing when the headings are theirs, or when they gave no list", () => {
    const thread = `t-${Math.random()}`;
    const kept = {
      entries: ["Why now", "Market size", "Who sells what", "Risks", "What we recommend"],
    };
    expect(ownContentsHeld(thread, [ASK], kept)).toBeNull();
    expect(ownContentsHeld(thread, ["Write a simpledoc on heat pumps."], ours)).toBeNull();
  });
});

describe("3.5.2: the storyline first, in Moe's brief", () => {
  const text = MOE_STORYLINE.replace(/\s+/g, " ");

  it("rides in every research turn's brief", () => {
    expect(MOE.brief).toContain(MOE_STORYLINE);
  });

  it("covers a simpledoc, a deck and a model: the reader in one line, then each part's point", () => {
    expect(text).toMatch(/new simpledoc/);
    expect(text).toMatch(/a deck/);
    expect(text).toMatch(/a model/);
    expect(text).toMatch(/one line saying who you have assumed the work is for/);
    expect(text).toMatch(/the one point it makes/);
  });

  it("writes nothing and offers no file before 'looks right, go' or a sharpening", () => {
    expect(text).toMatch(/Until they answer, write nothing and offer no file/);
    expect(text).toMatch(/Looks right, go/);
    expect(text).toMatch(/When they sharpen it, show the storyline again/);
  });

  it("keeps the analyst's own headings, and 'use what we already found' means no new search (3.5.18)", () => {
    expect(text).toMatch(/exactly as they wrote them/);
    expect(text).toMatch(/no new search or read/);
  });
});
