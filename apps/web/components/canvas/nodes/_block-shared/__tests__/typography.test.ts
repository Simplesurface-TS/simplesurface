/**
 * Sprint 38A — typography registry tests.
 *
 * Pins the eight role names + their per-role specs against the brief
 * table. If the spec drifts, this guards against silent rename or
 * missed role coverage.
 */

import { describe, expect, it } from "vitest";
import { BLOCK_TEXT_ROLES, BLOCK_TEXT_ROLE_SPEC } from "../typography";

describe("block typography registry", () => {
  it("exposes exactly the eight roles called out in the 38A brief", () => {
    expect([...BLOCK_TEXT_ROLES].sort()).toEqual(
      [
        "text-block-aside",
        "text-block-body",
        "text-block-dense",
        "text-block-eyebrow",
        "text-block-meta",
        "text-block-num",
        "text-block-title",
        "text-shell-title",
      ].sort()
    );
  });

  it("provides a spec for every role in the registry", () => {
    for (const role of BLOCK_TEXT_ROLES) {
      expect(BLOCK_TEXT_ROLE_SPEC[role]).toBeDefined();
    }
  });

  it("locks the brief-mandated sizes", () => {
    expect(BLOCK_TEXT_ROLE_SPEC["text-block-title"].fontSizePx).toBe(15);
    expect(BLOCK_TEXT_ROLE_SPEC["text-shell-title"].fontSizePx).toBe(16);
    expect(BLOCK_TEXT_ROLE_SPEC["text-block-body"].fontSizePx).toBe(14);
    expect(BLOCK_TEXT_ROLE_SPEC["text-block-dense"].fontSizePx).toBe(13);
    expect(BLOCK_TEXT_ROLE_SPEC["text-block-num"].fontSizePx).toBe(13);
    expect(BLOCK_TEXT_ROLE_SPEC["text-block-eyebrow"].fontSizePx).toBe(10);
    expect(BLOCK_TEXT_ROLE_SPEC["text-block-meta"].fontSizePx).toBe(10);
    expect(BLOCK_TEXT_ROLE_SPEC["text-block-aside"].fontSizePx).toBe(13);
  });

  it("locks the eyebrow as uppercase with 0.06em tracking", () => {
    const spec = BLOCK_TEXT_ROLE_SPEC["text-block-eyebrow"];
    expect(spec.uppercase).toBe(true);
    expect(spec.letterSpacingEm).toBe(0.06);
    expect(spec.fontWeight).toBe(600);
  });

  it("locks the aside as italic Newsreader", () => {
    const spec = BLOCK_TEXT_ROLE_SPEC["text-block-aside"];
    expect(spec.italic).toBe(true);
    expect(spec.fontFamilyVar).toBe("--font-italic");
  });

  it("locks the numeric role to the mono family", () => {
    expect(BLOCK_TEXT_ROLE_SPEC["text-block-num"].fontFamilyVar).toBe("--font-mono");
    expect(BLOCK_TEXT_ROLE_SPEC["text-block-meta"].fontFamilyVar).toBe("--font-mono");
  });

  it("locks the shell title to the display family", () => {
    expect(BLOCK_TEXT_ROLE_SPEC["text-shell-title"].fontFamilyVar).toBe("--font-display");
  });
});
