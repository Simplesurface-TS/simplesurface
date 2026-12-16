import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { LEGAL_EDITION } from "../document";

describe("legal edition label (review M4)", () => {
  it("matches CURRENT_LEGAL_VERSION in the API, which is stored with each consent", () => {
    const apiFile = readFileSync(
      fileURLToPath(new URL("../../../../api/src/lib/legal-consent.ts", import.meta.url)),
      "utf8"
    );
    const m = apiFile.match(/export const CURRENT_LEGAL_VERSION = "([^"]+)";/);
    expect(m?.[1]).toBe(LEGAL_EDITION);
  });
});
