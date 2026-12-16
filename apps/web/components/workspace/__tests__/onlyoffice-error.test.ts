import { describe, expect, it } from "vitest";
import { viewerErrorWords } from "../onlyoffice-error";

describe("viewerErrorWords", () => {
  it("says plainly that the viewer is off, with no Retry", () => {
    const w = viewerErrorWords("onlyoffice_disabled");
    expect(w.title).toBe("The file viewer is off here.");
    expect(w.hint).toBe("Download the file to open it.");
    expect(w.retry).toBe(false);
  });

  it("never shows an unknown code, and keeps Retry for it", () => {
    for (const code of ["config_failed", "editor_error", "Failed to fetch", null]) {
      const w = viewerErrorWords(code);
      expect(`${w.title} ${w.hint}`).not.toContain(String(code));
      expect(w.retry).toBe(true);
    }
  });
});
