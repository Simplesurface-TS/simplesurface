/**
 * Structural test for the matrix cell taxonomy. This does NOT exercise
 * any runtime behavior — it asserts the index itself is well-formed so
 * later chunks can rely on it (unique ids, real contract refs, every
 * priority cell present, exactly-one-of state/failureMode).
 */

import { describe, expect, it } from "vitest";
import { CELLS, PRIORITY_CELLS, FAILURE_MODES, STATES, SURFACES, ACTIONS } from "./cells.js";

describe("matrix cell taxonomy", () => {
  it("has unique cell ids", () => {
    const ids = CELLS.map((c) => c.id);
    expect(new Set(ids).size, "duplicate cell id").toBe(ids.length);
  });

  it("gives every cell a non-empty contractRef", () => {
    for (const c of CELLS) {
      expect(c.contractRef.trim().length, `empty contractRef on ${c.id}`).toBeGreaterThan(0);
    }
  });

  it("sets exactly one discriminant (state / failureMode / toolExitCodes) per cell", () => {
    for (const c of CELLS) {
      const hasCodes = Array.isArray(c.toolExitCodes) && c.toolExitCodes.length > 0;
      const n = (c.state ? 1 : 0) + (c.failureMode ? 1 : 0) + (hasCodes ? 1 : 0);
      expect(n, `${c.id} must set exactly one of state / failureMode / toolExitCodes`).toBe(1);
    }
  });

  it("never carries an empty toolExitCodes array (omit the field instead)", () => {
    for (const c of CELLS) {
      if (c.toolExitCodes !== undefined) {
        expect(c.toolExitCodes.length, `${c.id} has an empty toolExitCodes`).toBeGreaterThan(0);
      }
    }
  });

  it("uses only declared axis values", () => {
    for (const c of CELLS) {
      expect(SURFACES).toContain(c.surface);
      expect(ACTIONS).toContain(c.action);
      if (c.state) expect(STATES).toContain(c.state);
      if (c.failureMode) expect(FAILURE_MODES).toContain(c.failureMode);
    }
  });

  it("covers every failure mode with a priority cell", () => {
    const covered = new Set(PRIORITY_CELLS.map((c) => c.failureMode).filter(Boolean));
    for (const fm of FAILURE_MODES) {
      expect(covered.has(fm), `no priority cell for failure mode: ${fm}`).toBe(true);
    }
  });

  it("marks the multi-turn state as priority (debt-a lives here)", () => {
    const multiTurnPriority = PRIORITY_CELLS.some((c) => c.state === "multi-turn");
    expect(multiTurnPriority).toBe(true);
  });

  it("declares 8 states and 11 failure modes (CONTRACT Layers 2-3)", () => {
    expect(STATES).toHaveLength(8);
    expect(FAILURE_MODES).toHaveLength(11);
  });
});
