// @vitest-environment node

/**
 * Sprint 39E (B7+B11) — OnlyOffice customization contract.
 *
 * The visual chrome bugs (right-side icon strip + DA avatar +
 * "Editing" indicator) are addressed by adding specific keys to the
 * `editorConfig.customization` and `editorConfig.user` payload that
 * goes into `new DocsAPI.DocEditor(containerId, config)`. We can't
 * fully test the rendered iframe in vitest (OnlyOffice's runtime is
 * an external service), so we lock down the *config shape* the
 * onlyoffice-editor module produces.
 *
 * This is a static-import test — read the source file and assert the
 * presence of the chrome-suppression keys. It catches regressions where
 * a future refactor accidentally drops `hideRightMenu`, `user.name = ""`,
 * etc.
 */

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const SOURCE = readFileSync(resolve(__dirname, "..", "onlyoffice-editor.tsx"), "utf8");

describe("OnlyOffice customization payload — Sprint 39E (B7+B11)", () => {
  it("hides the right icon strip via customization.hideRightMenu", () => {
    expect(SOURCE).toMatch(/hideRightMenu:\s*true/);
  });

  it("provides a non-empty collaboration name so OnlyOffice never prompts for one", () => {
    expect(SOURCE).toMatch(/const collaborationName\s*=/);
    expect(SOURCE).toMatch(/user:\s*\{\s*\.\.\.baseUser,\s*name:\s*collaborationName\s*\}/);
  });

  it("disables the OnlyOffice 'Close' button (duplicate of our tab close-X)", () => {
    expect(SOURCE).toMatch(/close:\s*false/);
  });

  it("hides rulers and slide-notes panes (extra chrome we don't need)", () => {
    expect(SOURCE).toMatch(/hideRulers:\s*true/);
    expect(SOURCE).toMatch(/hideNotes:\s*true/);
  });

  it("disables the Macros menu", () => {
    expect(SOURCE).toMatch(/macros:\s*false/);
  });

  it("retains the pre-39E baseline (compactToolbar + about/feedback off)", () => {
    expect(SOURCE).toMatch(/compactToolbar:\s*true/);
    expect(SOURCE).toMatch(/about:\s*false/);
    expect(SOURCE).toMatch(/feedback:\s*false/);
  });
});
