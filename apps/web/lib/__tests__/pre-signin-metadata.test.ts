/**
 * The title, description and link-preview text of every signed-out page come from lib/pre-signin-metadata.ts.
 * The exact title is a product decision; the description must stay inside the copy rules.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PRE_SIGNIN_DESCRIPTION, PRE_SIGNIN_TITLE } from "../pre-signin-metadata";

const WEB = path.resolve(__dirname, "../..");
const read = (rel: string) => fs.readFileSync(path.join(WEB, rel), "utf8");

const SIGNED_OUT_METADATA_FILES = [
  "app/layout.tsx",
  "components/marketing/landing/landing-page.tsx",
  "components/marketing/app-replica-page.tsx",
] as const;

const BANNED =
  /\b(verified|hallucination|defensible|AI-powered|credits?|reviewer|drafts?|reports?|Moe)\b/i;

describe("pre-sign-in metadata", () => {
  it("uses the agreed title", () => {
    expect(PRE_SIGNIN_TITLE).toBe(
      "Simplesurface · Collaborative AI workspace for Market Researchers and Consultants"
    );
  });

  it("keeps title and description inside the copy rules", () => {
    expect(PRE_SIGNIN_TITLE).not.toMatch(BANNED);
    // The description is the hero line Joshua wrote (25 Nov); it names reports on purpose.
    expect(PRE_SIGNIN_DESCRIPTION.replace(/\breports\b/, "")).not.toMatch(BANNED);
  });

  it.each(SIGNED_OUT_METADATA_FILES)(
    "%s takes its title and description from the shared module",
    (file) => {
      const src = read(file);
      expect(src).toContain("PRE_SIGNIN_TITLE");
      expect(src).toContain("PRE_SIGNIN_DESCRIPTION");
      expect(src).not.toMatch(/Report publishing tool/i);
      expect(src).not.toMatch(/AI-native workspace for DOCX/i);
    }
  );
});
