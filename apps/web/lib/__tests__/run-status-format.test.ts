import { describe, expect, it } from "vitest";
import { formatWorked, STOPPED_RUN_COPY } from "../run-status-format";

describe("formatWorked", () => {
  it("reads seconds under a minute, then minutes and seconds", () => {
    expect(formatWorked(37000)).toBe("37s");
    expect(formatWorked(64000)).toBe("1m 4s");
    expect(formatWorked(120000)).toBe("2m");
  });

  it("reads 0s for nothing", () => {
    expect(formatWorked(0)).toBe("0s");
    expect(formatWorked(Number.NaN)).toBe("0s");
  });
});

describe("STOPPED_RUN_COPY", () => {
  it("says the analyst stopped it", () => {
    expect(STOPPED_RUN_COPY).toBe("Stopped by you.");
  });
});
