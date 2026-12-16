// @vitest-environment node

/**
 * D20 — dark mode used to stop at the edge of the OnlyOffice iframe:
 * app chrome and Moe went dark (`html.dark`, body rgb(28,26,23)) while
 * the editor stayed white.
 */

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { onlyOfficeUiTheme } from "../onlyoffice-theme";

describe("onlyOfficeUiTheme", () => {
  it("asks for the bundled dark theme in dark mode", () => {
    expect(onlyOfficeUiTheme(true)).toBe("default-dark");
  });

  it("keeps 28.E.1's muted light theme in light mode", () => {
    expect(onlyOfficeUiTheme(false)).toBe("theme-classic-light");
  });

  it("is read at mount, not subscribed to", () => {
    // DS takes uiTheme as an iframe URL parameter at construction and
    // exposes no way to change it afterwards, so a live toggle must not
    // become an effect dependency: re-mounting would reload the
    // document and throw away cursor, scroll and undo history.
    const source = readFileSync(
      resolve(__dirname, "..", "..", "components", "workspace", "onlyoffice-editor.tsx"),
      "utf8"
    );
    expect(source).toMatch(
      /uiTheme:\s*onlyOfficeUiTheme\(useWorkspaceStore\.getState\(\)\.darkMode\)/
    );
    // The mount effect's dependencies are the config, the container and
    // two callbacks that never change for a mounted document — never
    // the theme.
    expect(source).toMatch(/\}, \[cfg, containerId, handleStaleVersion, saveCopyAs\]\);/);
    expect(source).not.toMatch(/\}, \[[^\]]*darkMode[^\]]*\]\);/);
  });
});
