import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const source = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "replica-client.tsx"),
  "utf8"
);

describe("app replica footer wiring", () => {
  // Staging smoke, 22 Oct: Pricing, Terms and Privacy are real links (a new tab or a crawler gets the page), and a
  // plain click still opens the in-canvas panel. Blog and Docs never link out (retired paths).
  it("keeps marketing content in-canvas on a plain click, with real links for Pricing, Terms and Privacy", () => {
    expect(source).not.toContain('{ label: "Blog"');
    expect(source).not.toContain('href: "/blog"');
    expect(source).not.toContain('href: "/docs"');
    expect(source).toContain('href: "/pricing"');
    expect(source).toContain('href: "/legal/privacy"');
    expect(source).toContain('href: "/legal/terms"');

    expect(source).toContain("onSelectPage(link.page)");
    expect(source).toContain("new Date().getFullYear()");
    expect(source).toContain("&copy;&nbsp;{currentYear}");
  });
});
