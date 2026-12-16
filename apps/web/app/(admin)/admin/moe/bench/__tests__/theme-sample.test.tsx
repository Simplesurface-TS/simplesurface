// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import path from "node:path";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ContentKeyRow } from "@simplesurface/shared";

import type { ContentStore } from "@/lib/moe-bench/content-api";
import { ThemeSamplePanel } from "../theme-sample-panel";
import { SLIDE_THEME_KEY, sideOf, themeTexts } from "@/lib/moe-bench/theme-sample";

const ROOT = path.resolve(__dirname, "../../../../../../../..");
const THEME = readFileSync(path.join(ROOT, "packages/shared/skills/design/theme/SKILL.md"), "utf8");
const georgia = THEME.replace('"font": "Arial"', '"font": "Georgia"').replace(
  '"paper": "#FFFFFF"',
  '"paper": "#FAF7F0"'
);

const row = (draft?: unknown): ContentKeyRow =>
  ({
    key: SLIDE_THEME_KEY,
    kind: "skill",
    label: "Slide theme: colours and font",
    value: "text",
    slots: [],
    default: THEME,
    live: null,
    liveHash: "h",
    liveVersion: 3,
    defaultDrift: false,
    ...(draft !== undefined
      ? {
          draft: {
            value: draft,
            baseVersion: 3,
            baseHash: null,
            changedLive: false,
            tests: [],
            updatedAt: "2026-10-22T00:00:00Z",
          },
        }
      : {}),
  }) as ContentKeyRow;

const storeWith = (r: ContentKeyRow): ContentStore =>
  ({ data: { liveVersion: 3, storeOn: true, keys: [r] } }) as unknown as ContentStore;

describe("the slide theme's sample deck (draft vs live)", () => {
  it("lays out a cover and the library's sample slides with the repo theme", () => {
    const side = sideOf(THEME);
    if (!("pages" in side)) throw new Error(side.error);
    expect(side.pages.length).toBeGreaterThan(5);
    expect(side.pages[0]!.layout.font).toBe("Arial");
  });

  it("a draft's font and paper reach every slide it lays out", () => {
    const side = sideOf(georgia);
    if (!("pages" in side)) throw new Error(side.error);
    expect(side.pages.every((p) => p.layout.font === "Georgia")).toBe(true);
    expect(side.pages.every((p) => p.layout.paper === "#FAF7F0")).toBe(true);
  });

  it("a theme that can't be read says why (nothing else checks it)", () => {
    const side = sideOf(THEME.replace('"font": "Arial"', '"font": Arial'));
    expect("error" in side && side.error).toBeTruthy();
  });

  // Review of PR #915, finding 5: the sample deck lays a draft onto the repo theme, as the API does for a published one.
  it("a draft with keys missing or of the wrong shape is laid onto the repo theme, not left to crash", () => {
    const fence = "`".repeat(3);
    const skill = (json: string) =>
      ["# Theme", "", "## Theme", "", `${fence}json`, json, fence, ""].join("\n");
    const accentOnly = sideOf(skill(`{ "accent": "#FF0000", "font": "Georgia" }`), THEME);
    if (!("pages" in accentOnly)) throw new Error(accentOnly.error);
    expect(accentOnly.pages.every((p) => p.layout.font === "Georgia")).toBe(true);
    expect(accentOnly.pages.every((p) => p.layout.paper === "#FFFFFF")).toBe(true);

    const wrongShapes = sideOf(
      skill(`{ "paper": 3, "series": "red", "rating": { "Low": 1 }, "extra": "x" }`),
      THEME
    );
    if (!("pages" in wrongShapes)) throw new Error(wrongShapes.error);
    expect(wrongShapes.pages[0]!.layout.font).toBe("Arial");
    expect(wrongShapes.pages.every((p) => p.layout.paper === "#FFFFFF")).toBe(true);
    expect(sideOf(skill("[1, 2]"), THEME)).toHaveProperty("pages");
  });

  it("live is the override or the default; a draft reset to default reads the default", () => {
    expect(themeTexts(row())).toEqual({ live: THEME, draft: null });
    expect(themeTexts(row(null))).toEqual({ live: THEME, draft: THEME });
    expect(themeTexts(row(georgia)).draft).toBe(georgia);
  });

  it("shows both decks side by side only while there is a draft", () => {
    const { unmount } = render(<ThemeSamplePanel store={storeWith(row())} />);
    expect(screen.getByTestId("theme-sample-no-draft")).toBeTruthy();
    unmount();
    render(<ThemeSamplePanel store={storeWith(row(georgia))} />);
    expect(screen.getByTestId("theme-sample-pairs")).toBeTruthy();
    expect(screen.getAllByTestId("designed-slide").length).toBeGreaterThan(10);
  });
});
