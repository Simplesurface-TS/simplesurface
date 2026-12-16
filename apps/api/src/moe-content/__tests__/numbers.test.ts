/**
 * F2 (18 Nov): the shared number reader reads its Bench tables through the content store. A draft of
 * rule:numbers.STYLES or rule:units, in a bench draft scope, changes what the reader reads; outside it, the defaults.
 */
import { describe, expect, it } from "vitest";
import {
  NUMBER_STYLES_DEFAULT,
  UNITS_DEFAULT,
  numberStyleOf,
  readFigures,
  unitOf,
} from "@simplesurface/shared/figures";
import { readHeader } from "@simplesurface/shared/report-numbers";
import "../numbers.js";
import { liveScope, registeredDefaults, withContentScope } from "../store.js";

const draft = (key: string, value: unknown) => ({
  ...liveScope(),
  drafts: new Map<string, unknown>([[key, value]]),
  draftOf: "admin",
});

describe("the number reader's Bench tables (F2)", () => {
  it("registers both keys with the shared defaults", () => {
    expect(registeredDefaults().get("rule:numbers.STYLES")).toBe(NUMBER_STYLES_DEFAULT);
    expect(registeredDefaults().get("rule:units")).toBe(UNITS_DEFAULT);
  });

  it("reads a drafted number style table in its scope, and the default outside it", () => {
    const es = "Según la asociación, en 2024 se instalaron 139.500 bombas de calor en España.";
    expect(readFigures(es).map((f) => f.value)).toEqual([139500]);
    const germanOnly = {
      ...NUMBER_STYLES_DEFAULT,
      styles: NUMBER_STYLES_DEFAULT.styles.filter((s) => s.name === "German"),
    };
    withContentScope(draft("rule:numbers.STYLES", germanOnly), () => {
      expect(numberStyleOf(es)).toBeNull();
      expect(readFigures(es).map((f) => f.value)).toEqual([139.5]);
    });
    expect(numberStyleOf(es)?.name).toBe("Spanish");
  });

  it("reads a drafted unit table in its scope", () => {
    const units = { units: [...UNITS_DEFAULT.units, { unit: "Mcf", kind: "volume", also: [] }] };
    expect(unitOf("Mcf")).toBeNull();
    withContentScope(draft("rule:units", units), () => {
      expect(readHeader("Gas (Mcf)").measure.unit).toBe("Mcf");
    });
    expect(unitOf("Mcf")).toBeNull();
  });
});
