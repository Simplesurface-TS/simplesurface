/**
 * Pre-auth copy: the word "Moe" must not appear in marketing copy files.
 * Signed-out visitors have no idea who Moe is (brief J, 26 Oct 2026).
 *
 * Same spirit as source-wording.test.ts: scan our copy sources and fail
 * with file:line when the banned word shows up.
 *
 * Exception: the v9 landing (founder-approved 24 Nov 2026) introduces Moe by name in its own copy file,
 * components/marketing/landing/landing-v9-copy.ts, which is therefore not in this list. The shared landing
 * words, pricing and the page metadata still keep the word out.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const WEB = path.resolve(__dirname, "../..");
const REPO = path.resolve(WEB, "../..");
const rel = (p: string) => path.relative(REPO, p).split(path.sep).join("/");

/** Marketing copy modules a signed-out visitor's words come from. */
const COPY_FILES = [
  "components/marketing/landing/landing-copy.ts",
  "components/marketing/landing/landing-content-copy.ts",
  "components/marketing/pricing-copy.ts",
  "lib/pre-signin-metadata.ts",
] as const;

const MOE = /\bMoe\b/gi;

function hitsInFile(relPath: string): string[] {
  const abs = path.join(WEB, relPath);
  const text = fs.readFileSync(abs, "utf8");
  const out: string[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    MOE.lastIndex = 0;
    if (MOE.test(line)) {
      out.push(`${rel(abs)}:${i + 1}  ${line.trim()}`);
    }
  }
  return out;
}

describe("pre-auth marketing copy", () => {
  it('does not use the word "Moe" in marketing copy files', () => {
    const failures = COPY_FILES.flatMap(hitsInFile);
    expect(
      failures,
      `Signed-out copy must not say "Moe" (say what happens in plain words):\n${failures.join("\n")}`
    ).toEqual([]);
  });
});
