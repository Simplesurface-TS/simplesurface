/**
 * Source wording: our own text must not bring banned words back.
 *
 * Scans the string literals and JSX text of apps/web (app, components, lib) and the skill markdown in
 * packages/shared/skills, and fails with file:line and the matched text.
 *
 *   Rule 1  never "Word", "PowerPoint" or "Excel": say DOCX, PPTX or XLSX
 *   Rule 2  "simpledoc" is one word, and a simpledoc is never "the report" / "this report"
 *   Rule 3  no team wording ("your team", "the team") where a solo user can see it
 *   Rule 5  no feature we have switched off (Studio, custom skills, bring your own keys, BYOK)
 *
 * It reads OUR source text only. It does not check what Moe writes, and it does not gate bench publishing.
 * Comments, imports, identifiers, test files and fixtures are ignored; the patterns and what counts as a code
 * value live in helpers/source-wording-scan.ts.
 *
 * A real exception goes in source-wording.allowlist.txt, one line each, with the reason. A hit that is not
 * allowlisted fails; an allowlist line that no longer matches anything is harmless (delete it when you see it).
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  RULES,
  isAllowed,
  listFiles,
  parseAllowlist,
  scanMarkdown,
  scanTsSource,
  type Hit,
} from "./helpers/source-wording-scan";

const WEB = path.resolve(__dirname, "../..");
const REPO = path.resolve(WEB, "../..");
const rel = (p: string) => path.relative(REPO, p).split(path.sep).join("/");

function scanAll(): Hit[] {
  const hits: Hit[] = [];
  for (const dir of ["app", "components", "lib"]) {
    for (const file of listFiles(path.join(WEB, dir), [".ts", ".tsx"])) {
      hits.push(...scanTsSource(rel(file), fs.readFileSync(file, "utf8")));
    }
  }
  for (const file of listFiles(path.join(REPO, "packages/shared/skills"), [".md"])) {
    hits.push(...scanMarkdown(rel(file), fs.readFileSync(file, "utf8")));
  }
  return hits;
}

const allow = parseAllowlist(
  fs.readFileSync(path.join(__dirname, "source-wording.allowlist.txt"), "utf8")
);

describe("source wording", () => {
  it("our own strings and JSX text carry no banned wording", () => {
    const failures = scanAll().filter((h) => !isAllowed(h, allow));
    const report = failures
      .map((h) => {
        const rule = RULES.find((r) => r.id === h.rule);
        return `${h.file}:${h.line}  "${h.text}"  [${h.rule}] ${rule?.why ?? ""}`;
      })
      .join("\n");
    expect(
      failures.length,
      `Banned wording in our source (fix the text, or add a one-line reason to lib/__tests__/source-wording.allowlist.txt):\n${report}`
    ).toBe(0);
  });

  it("the scanner catches each rule in a string, in JSX text and in markdown", () => {
    const ts = scanTsSource(
      "x.tsx",
      [
        'const a = "Open it in Word";',
        "const b = <p>Make a PowerPoint of the report</p>;",
        "const c = `Ask your team about ${x}`;",
        'const d = { label: "Add it in the Studio" };',
        'const e = "bring your own keys";',
        'const f = "Open the simple.doc";',
        "// Word in a comment is fine",
        'import w from "word";',
        'const g = "word"; const h = kind === "Excel"; const i = "xlsx";',
      ].join("\n")
    );
    const found = ts.map((h) => `${h.line}:${h.rule}:${h.text}`);
    expect(found).toEqual([
      "1:office-brand:Word",
      "2:office-brand:PowerPoint",
      "2:simpledoc-is-not-the-report:the report",
      "3:team-wording:your team",
      "4:switched-off-feature:Studio",
      "5:switched-off-feature:bring your own keys",
      "6:simpledoc-name:simple.doc",
    ]);

    const md = scanMarkdown(
      "x.md",
      [
        "A line about the report.",
        "`Word` in code is fine.",
        "<!-- the team -->",
        "Ask the team.",
      ].join("\n")
    );
    expect(md.map((h) => `${h.line}:${h.rule}:${h.text}`)).toEqual([
      "1:simpledoc-is-not-the-report:the report",
      "4:team-wording:the team",
    ]);
  });
});
