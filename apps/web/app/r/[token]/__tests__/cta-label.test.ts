// @vitest-environment jsdom

/**
 * PR D (doc-reader-share), §4.6 — "CTA label resolves correctly for
 * all four viewer contexts" (sprinter brief §2's table). Pure
 * function, no component mount needed — `ctaLabel` is exported from
 * `shared-document-client.tsx` for exactly this.
 */

import { describe, expect, it } from "vitest";
import { ctaLabel } from "../shared-document-client";

describe("ctaLabel — §2 CTA table", () => {
  it("anonymous stranger (no viewer context yet) -> 'Open in Simplesurface'", () => {
    expect(ctaLabel(null)).toBe("Open in Simplesurface");
  });

  it("signed-in stranger -> 'Open in Simplesurface'", () => {
    expect(ctaLabel({ relationship: "stranger" })).toBe("Open in Simplesurface");
  });

  it("the owner -> 'Open in workspace'", () => {
    expect(ctaLabel({ relationship: "owner", workspaceId: "ws-1" })).toBe("Open in workspace");
  });

  it("already copied -> 'Open your copy'", () => {
    expect(ctaLabel({ relationship: "already_copied", workspaceId: "ws-2" })).toBe(
      "Open your copy"
    );
  });
});
