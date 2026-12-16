import { describe, expect, it } from "vitest";
import type { NoteBlockData, TableBlockData } from "@simplesurface/shared";
import { buildTolerantResultBlock } from "../tolerant-result-block";

const prov = {
  skillRunId: "00000000-0000-0000-0000-0000000000aa",
  skillName: "research" as const,
  costUsd: 0.0184,
  durationMs: 42000,
  sessionId: "run-1",
  sourceMessageSequenceNum: 3,
};

describe("buildTolerantResultBlock — table output", () => {
  it("maps columns/rows into a TableBlockData with aiProvenance", () => {
    const block = buildTolerantResultBlock(
      {
        outputType: "table",
        title: "EV charging — India",
        table: {
          columns: ["Company", "HQ"],
          rows: [
            ["Tata Power", "Mumbai"],
            ["Statiq", "Gurugram"],
          ],
        },
      },
      prov
    ) as TableBlockData;

    expect(block.type).toBe("table");
    expect(block.columns.map((c) => c.name)).toEqual(["Company", "HQ"]);
    expect(block.columns.every((c) => c.type === "text")).toBe(true);
    expect(block.rows).toHaveLength(2);
    expect(block.rows[0].cells).toEqual({ c0: "Tata Power", c1: "Mumbai" });
    expect(block.aiProvenance).toEqual({
      skillRunId: prov.skillRunId,
      skillName: "research",
      title: "EV charging — India",
      costUsd: 0.0184,
      durationMs: 42000,
    });
    expect(block.sessionId).toBe("run-1");
    expect(block.sourceMessageSequenceNum).toBe(3);
  });

  it("tolerates ragged/empty cells without throwing", () => {
    const block = buildTolerantResultBlock(
      { outputType: "table", table: { columns: ["A", "B"], rows: [["only-a"]] } },
      prov
    ) as TableBlockData;
    expect(block.rows[0].cells).toEqual({ c0: "only-a" });
  });
});

describe("buildTolerantResultBlock — markdown output", () => {
  it("maps markdown into a NoteBlockData (markdown-native) with aiProvenance", () => {
    const block = buildTolerantResultBlock(
      { outputType: "markdown", title: "Brief", markdown: "# Heading\n\nProse." },
      prov
    ) as NoteBlockData;
    expect(block.type).toBe("note");
    expect(block.category).toBe("reference");
    expect(block.content).toBe("# Heading\n\nProse.");
    expect(block.title).toBe("Brief");
    expect(block.aiProvenance?.skillRunId).toBe(prov.skillRunId);
  });

  it("appends a Sources markdown list when sources are present", () => {
    const block = buildTolerantResultBlock(
      {
        outputType: "markdown",
        markdown: "Body.",
        sources: [
          { title: "Acme report", url: "https://acme.example/r" },
          { title: "", url: "https://b.example" },
        ],
      },
      prov
    ) as NoteBlockData;
    expect(block.content).toContain("Body.");
    expect(block.content).toContain("## Sources");
    expect(block.content).toContain("[Acme report](https://acme.example/r)");
    // Sourceless-title falls back to the URL as the link text.
    expect(block.content).toContain("[https://b.example](https://b.example)");
  });

  it("falls back to skillName as the title when none is given", () => {
    const block = buildTolerantResultBlock(
      { outputType: "markdown", markdown: "x" },
      prov
    ) as NoteBlockData;
    expect(block.title).toBe("research");
  });

  it("defaults to a note when outputType is markdown but no markdown text", () => {
    const block = buildTolerantResultBlock({ outputType: "markdown" }, prov) as NoteBlockData;
    expect(block.type).toBe("note");
    expect(block.content).toBe("");
  });

  it("carries completedAt + sourcesScraped through to aiProvenance when provided", () => {
    const block = buildTolerantResultBlock(
      { outputType: "markdown", markdown: "x" },
      { ...prov, completedAt: "2026-06-04T10:00:00.000Z", sourcesScraped: 4 }
    ) as NoteBlockData;
    expect(block.aiProvenance?.completedAt).toBe("2026-06-04T10:00:00.000Z");
    expect(block.aiProvenance?.sourcesScraped).toBe(4);
  });

  it("omits completedAt from aiProvenance when not provided (no undefined key)", () => {
    const block = buildTolerantResultBlock(
      { outputType: "markdown", markdown: "x" },
      prov
    ) as NoteBlockData;
    expect(block.aiProvenance && "completedAt" in block.aiProvenance).toBe(false);
  });
});
