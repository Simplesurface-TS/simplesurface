// @vitest-environment jsdom

/**
 * Release #73 — the opening line of an idle new chat (contract §2): one line in Moe's voice, written by code, naming
 * the workspace's files. No starter chips, no welcome pitch, no "Pick up where you left off".
 */

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MoeOpeningLine, openingLine } from "../moe-welcome";

afterEach(() => cleanup());

describe("openingLine", () => {
  it("names up to three files, with the count in words", () => {
    expect(openingLine(["A.xlsx", "B.docx", "C.pdf"])).toBe(
      "Three files here: A.xlsx, B.docx, C.pdf. Ask about them, or anything."
    );
    expect(openingLine(["A.xlsx", "B.docx"])).toBe(
      "Two files here: A.xlsx, B.docx. Ask about them, or anything."
    );
  });

  it("speaks of one file as it", () => {
    expect(openingLine(["Supplier RFI responses.docx"])).toBe(
      "One file here: Supplier RFI responses.docx. Ask about it, or anything."
    );
  });

  it("does not double the full stop after a name that ends in ?, ! or .", () => {
    expect(openingLine(["Revenue in USD million?"])).toBe(
      "One file here: Revenue in USD million? Ask about it, or anything."
    );
    expect(openingLine(["A.xlsx", "Is it big!"])).toBe(
      "Two files here: A.xlsx, Is it big! Ask about them, or anything."
    );
  });

  it("names the first three of many, and says how many", () => {
    expect(openingLine(["A", "B", "C", "D", "E"])).toBe(
      "Five files here, among them A, B, C. Ask about them, or anything."
    );
    expect(openingLine(Array.from({ length: 14 }, (_, i) => `F${i}`))).toMatch(/^14 files here/);
  });

  it("says plainly when there are no files", () => {
    expect(openingLine([])).toBe("No files here yet. Ask me anything.");
    expect(openingLine(["  "])).toBe("No files here yet. Ask me anything.");
  });
});

describe("MoeOpeningLine", () => {
  it("renders the line under Moe's name, and nothing else: no chips, no links", () => {
    render(<MoeOpeningLine fileNames={["A.xlsx", "B.docx", "C.pdf"]} />);
    const root = screen.getByTestId("moe-opening");
    expect(root.textContent).toBe(
      "MoeThree files here: A.xlsx, B.docx, C.pdf. Ask about them, or anything."
    );
    expect(root.querySelectorAll("button, a")).toHaveLength(0);
  });

  it("carries a custom agent's name on the byline", () => {
    render(<MoeOpeningLine fileNames={[]} name="Pricing analyst" />);
    expect(screen.getByTestId("moe-opening").textContent).toContain("Pricing analyst");
  });
});
