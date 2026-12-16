// @vitest-environment jsdom

/**
 * Item 17: every source number in an answer is a clickable chip; no raw "[S3.1]" or bare "[2]" reaches the screen.
 */

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MessageSegments, type MessageSegment } from "../moe-prompt";
import { useSourcesStore } from "@/lib/sources-store";

afterEach(() => {
  cleanup();
  useSourcesStore.setState({ activeSessionId: null, sessions: {} });
});

const TABLE = [
  "| Segment | Share | Source |",
  "| --- | --- | --- |",
  "| Instant | 40% | [1, 2] |",
  "| Roast | 35% | [2] |",
  "",
].join("\n");

const segments: MessageSegment[] = [
  { type: "text", text: `The market splits three ways.\n\n${TABLE}` },
  { type: "cite", toolUseId: "t1", sourceIds: ["s1", "s2"] },
  { type: "text", text: "\nIt grew 9% [S3.1] and totals $4bn [C2]." },
];

describe("source numbers in an answer", () => {
  it("draws a table's Source-column numbers as chips and leaves no raw bracket", () => {
    const displayMap = new Map([
      ["s1", 1],
      ["s2", 2],
    ]);
    const { container } = render(<MessageSegments segments={segments} displayMap={displayMap} />);
    const sourceCells = [...container.querySelectorAll("td")].filter((td) =>
      td.querySelector('[data-testid="citation-marker"]')
    );
    expect(sourceCells).toHaveLength(2);
    expect(container.textContent).not.toMatch(/\[S\d|\[C\d/);
    // The only brackets left are the chips' own labels ("[1 +1]").
    let text = container.textContent ?? "";
    for (const el of container.querySelectorAll('[data-testid="citation-marker"]')) {
      text = text.replace(el.textContent ?? "", "");
    }
    expect(text).not.toMatch(/\[\s*\d/);
    expect(container.textContent).toContain("It grew 9%");
  });

  it("takes out a number no source is shown under rather than printing it raw", () => {
    const { container } = render(
      <MessageSegments
        segments={[{ type: "text", text: "A claim [7] stands." }]}
        displayMap={new Map()}
      />
    );
    expect(screen.queryAllByTestId("citation-marker")).toHaveLength(0);
    expect(container.textContent).not.toContain("[7]");
    expect(container.textContent).toContain("A claim");
  });
});

describe("a source cited inside a table row", () => {
  const head = "| Item | Value | Source |\n| --- | --- | --- |\n";

  it("keeps the table whole when a cite splits a row, and draws the cite as a chip in its cell", () => {
    const displayMap = new Map([["s4", 4]]);
    const { container } = render(
      <MessageSegments
        displayMap={displayMap}
        segments={[
          { type: "text", text: `${head}| In USD million | 23,280 million |` },
          { type: "cite", toolUseId: "t1", sourceIds: ["s4"] },
          { type: "text", text: " |\n| Exchange rate | 95.15 INR/USD |" },
          { type: "cite", toolUseId: "t2", sourceIds: ["s4"] },
          { type: "text", text: " |\n\nThat is the rate used." },
        ]}
      />
    );
    expect(container.querySelectorAll("table")).toHaveLength(1);
    expect(container.querySelectorAll("tbody tr")).toHaveLength(2);
    expect(container.textContent).not.toContain("|");
    expect(container.querySelectorAll('td [data-testid="citation-marker"]')).toHaveLength(2);
    expect(container.textContent).toContain("That is the rate used.");
  });

  it("puts a cite that follows a finished row into that row's last cell", () => {
    const { container } = render(
      <MessageSegments
        displayMap={new Map([["s1", 1]])}
        segments={[
          { type: "text", text: `${head}| Revenue | 10 | |` },
          { type: "cite", toolUseId: "t1", sourceIds: ["s1"] },
          { type: "text", text: "\n| Profit | 2 | |\n" },
        ]}
      />
    );
    expect(container.querySelectorAll("table")).toHaveLength(1);
    expect(container.querySelectorAll("tbody tr")).toHaveLength(2);
    expect(container.textContent).not.toContain("|");
  });

  it("leaves a cite after a finished table to the usual trailing chip", () => {
    const { container } = render(
      <MessageSegments
        displayMap={new Map([["s1", 1]])}
        segments={[
          { type: "text", text: `${head}| Revenue | 10 | x |\n` },
          { type: "cite", toolUseId: "t1", sourceIds: ["s1"] },
          { type: "text", text: "\nAfter the table." },
        ]}
      />
    );
    expect(container.querySelectorAll("table")).toHaveLength(1);
    expect(container.querySelectorAll('td [data-testid="citation-marker"]')).toHaveLength(0);
    expect(container.querySelectorAll('[data-testid="citation-marker"]').length).toBeGreaterThan(0);
  });
});
