/**
 * @vitest-environment jsdom
 *
 * Sprint 1B (G-3) — draft persistence tests. Pins workspace-scoping, the
 * save/clear round-trip, and that an empty draft leaves no stale key. jsdom for
 * localStorage.
 */
import { afterEach, describe, expect, it } from "vitest";
import { loadMoeDraft, saveMoeDraft, clearMoeDraft } from "../moe-draft";

describe("moe draft persistence", () => {
  afterEach(() => {
    try {
      window.localStorage.clear();
    } catch {
      /* ignore */
    }
  });

  it("round-trips a draft per workspace", () => {
    saveMoeDraft("ws-a", "half a prompt for A");
    saveMoeDraft("ws-b", "different draft for B");
    expect(loadMoeDraft("ws-a")).toBe("half a prompt for A");
    expect(loadMoeDraft("ws-b")).toBe("different draft for B");
  });

  it("returns empty string for an unknown / missing workspace", () => {
    expect(loadMoeDraft("ws-none")).toBe("");
    expect(loadMoeDraft(undefined)).toBe("");
    expect(loadMoeDraft(null)).toBe("");
  });

  it("an empty / whitespace draft is not persisted (no stale key)", () => {
    saveMoeDraft("ws-a", "content");
    saveMoeDraft("ws-a", "   ");
    expect(loadMoeDraft("ws-a")).toBe("");
    expect(window.localStorage.getItem("blitz:moe-draft:ws-a")).toBeNull();
  });

  it("clearMoeDraft removes the workspace draft only", () => {
    saveMoeDraft("ws-a", "A");
    saveMoeDraft("ws-b", "B");
    clearMoeDraft("ws-a");
    expect(loadMoeDraft("ws-a")).toBe("");
    expect(loadMoeDraft("ws-b")).toBe("B");
  });
});
