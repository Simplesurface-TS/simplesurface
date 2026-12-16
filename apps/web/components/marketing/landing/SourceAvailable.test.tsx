// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { SourceAvailableBlock, SourceAvailableFooterLine } from "./SourceAvailable";
import { REPO_PUBLIC, SOURCE_AVAILABLE } from "./landing-copy";

afterEach(() => {
  cleanup();
});

describe("SourceAvailable (REPO_PUBLIC flag)", () => {
  it("ships dormant when REPO_PUBLIC is false (production default)", () => {
    expect(REPO_PUBLIC).toBe(false);
    render(
      <>
        <SourceAvailableBlock />
        <SourceAvailableFooterLine />
      </>
    );
    expect(screen.queryByTestId("source-available-block")).toBeNull();
    expect(screen.queryByTestId("source-available-footer")).toBeNull();
  });

  it("renders the three facts, footer line, and licence links when on", () => {
    render(
      <>
        <SourceAvailableBlock repoPublic />
        <SourceAvailableFooterLine repoPublic />
      </>
    );
    const block = screen.getByTestId("source-available-block");
    expect(block.textContent).toContain(SOURCE_AVAILABLE.heading);
    for (const fact of SOURCE_AVAILABLE.facts) {
      expect(block.textContent).toContain(fact);
    }
    expect(block.textContent).toContain(SOURCE_AVAILABLE.repoLabel);
    expect(block.textContent).toContain(SOURCE_AVAILABLE.licenseLabel);
    expect(block.textContent).toContain(SOURCE_AVAILABLE.trademarksLabel);
    expect(block.textContent?.toLowerCase()).not.toMatch(
      /fair source|source-available|fsl|apache 2\.0/
    );

    const footer = screen.getByTestId("source-available-footer");
    expect(footer.textContent).toBe(SOURCE_AVAILABLE.footer);
    expect(footer.getAttribute("href")).toBe(SOURCE_AVAILABLE.repoUrl);
    expect(footer.textContent).toBe("Open source under AGPL-3.0");
  });
});
