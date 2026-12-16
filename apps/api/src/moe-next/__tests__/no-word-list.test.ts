/**
 * Moe's instructions carry no imported marketing word list and no deck-to-slides swap (the character brief covers
 * honesty and plain words; the citation and check limits cover the rest), and no prompt shouts NEVER or ALWAYS.
 * Reads the source files and skills that write or shape text the analyst reads. No model call.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { skillsRoot } from "../../document-agents/skills.js";

const here = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(here, "../..");

function files(dir: string, ext: RegExp, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === "__tests__" || name === "node_modules") continue;
      files(p, ext, out);
    } else if (ext.test(name)) out.push(p);
  }
  return out;
}

/** The places that instruct a model or filter its text (probe0 is the retired research probe, db/ seeds copy). */
const SOURCES = [
  join(SRC, "moe-next"),
  join(SRC, "slide-maker"),
  join(SRC, "document-agents"),
  join(SRC, "file-maker"),
  join(SRC, "routes/moe"),
  join(SRC, "lib/report-review.ts"),
].flatMap((p) => (statSync(p).isDirectory() ? files(p, /\.(ts|md)$/) : [p]));
const SKILLS = files(skillsRoot()!, /\.md$/);

describe("no imported word list", () => {
  it("the six marketing words are listed nowhere in the prompts, filters or skills", () => {
    const listed = /hallucinat|defensible|ai-powered/i;
    for (const f of [...SOURCES, ...SKILLS]) expect(readFileSync(f, "utf8"), f).not.toMatch(listed);
  });

  it("nothing swaps deck for slides, and no module is left for it", () => {
    for (const f of SOURCES) {
      const text = readFileSync(f, "utf8");
      expect(text, f).not.toMatch(/slidesNotDeck|screen-words|BANNED_ON_SCREEN|PLAIN_WORDS_RULE/);
    }
  });

  it("no prompt or skill shouts NEVER or ALWAYS", () => {
    for (const f of [
      ...SKILLS,
      ...SOURCES.filter((p) => /(agent|prompts|tools|make-file|xlsx|loop)\.ts$/.test(p)),
    ])
      expect(readFileSync(f, "utf8"), f).not.toMatch(/\b(?:NEVER|ALWAYS)\b/);
  });
});
