import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { HELP_QUESTIONS, RESEARCH_QUESTIONS } from "./questions.js";
import { readHelpPages } from "./index.js";
import { HELP_PICK, pickHelpPages, scoreHelpPages, stem, terms } from "./retrieve.js";

const DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../help");
const pages = readHelpPages(readdirSync(DIR), (f) => readFileSync(join(DIR, f), "utf8"));

describe("which help pages a question is about", () => {
  it("stems the forms of a word together and drops the words that say nothing", () => {
    expect(new Set(["sharing", "shared", "shares", "share"].map(stem)).size).toBe(1);
    expect(new Set(["deleting", "delete", "deleted"].map(stem)).size).toBe(1);
    expect(terms("How do I invite my colleagues?")).toEqual(["invit", "colleagu"]);
  });

  it("names a real page for every question in the set", () => {
    const slugs = new Set(pages.map((p) => p.slug));
    for (const q of HELP_QUESTIONS) expect(slugs, q.ask).toContain(q.page);
    // Every page has at least one question, so a page no question reaches is noticed.
    expect(new Set(HELP_QUESTIONS.map((q) => q.page))).toEqual(slugs);
  });

  it("picks the page that answers, for every how-to question in the set", () => {
    const missed = HELP_QUESTIONS.filter((q) => !pickHelpPages(q.ask, pages).includes(q.page));
    expect(missed.map((q) => `${q.ask} → ${pickHelpPages(q.ask, pages).join(", ")}`)).toEqual([]);
  });

  it("ranks the answering page first for most questions", () => {
    const first = HELP_QUESTIONS.filter((q) => pickHelpPages(q.ask, pages)[0] === q.page);
    expect(first.length / HELP_QUESTIONS.length).toBeGreaterThanOrEqual(0.85);
  });

  it(`picks at most ${HELP_PICK.max} pages, none for an empty question`, () => {
    for (const q of [...HELP_QUESTIONS.map((x) => x.ask), ...RESEARCH_QUESTIONS])
      expect(pickHelpPages(q, pages).length).toBeLessThanOrEqual(HELP_PICK.max);
    expect(pickHelpPages("", pages)).toEqual([]);
    expect(pickHelpPages("hi there, thanks", pages)).toEqual([]);
  });

  it("is the same answer for the same question, ties in file order", () => {
    const a = scoreHelpPages("How do I share a deck?", pages);
    expect(scoreHelpPages("How do I share a deck?", pages)).toEqual(a);
    const zero = scoreHelpPages("", pages);
    expect(zero.map((s) => s.slug)).toEqual(pages.map((p) => p.slug));
  });
});
