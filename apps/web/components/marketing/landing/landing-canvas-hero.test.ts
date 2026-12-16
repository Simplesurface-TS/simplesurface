import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const source = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "landing-canvas-hero.tsx"),
  "utf8"
);

describe("LandingCanvasHero", () => {
  it("does not swallow canvas CTA clicks before Clerk handlers run", () => {
    expect(source).toContain('data-canvas-interactive="true"');
    expect(source).not.toContain("onClickCapture={(event) => event.stopPropagation()}");
  });
});
