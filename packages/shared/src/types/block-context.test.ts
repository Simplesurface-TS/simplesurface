/**
 * Sprint 27.1 — block-as-context contract tests.
 *
 * Locks down the determinism + per-block-type projection contract
 * from ADR-0009. These tests run on every CI build; any regression
 * in pre-fill text content is a hard fail.
 *
 * Test taxonomy:
 *   - Per-block-type projection (text / table / note / agentResult /
 *     group / researchPrompt / skillRefusal / image)
 *   - Determinism (same block → same context, byte-for-byte)
 *   - Multi-block aggregation (ordering, dedup, budget)
 *   - Pre-fill formatters (single + multi)
 */

import { describe, expect, it } from "vitest";
import {
  approximateTokens,
  buildBlockContext,
  buildMultiBlockContext,
  computeSourceHash,
  formatBlockContextPrefill,
  formatMultiBlockContextPrefill,
  isSummaryFresh,
  MULTI_BLOCK_TOKEN_BUDGET,
  SUMMARIZE_MODEL_CURRENT,
  SUMMARIZE_PROMPT_VERSION_CURRENT,
} from "./block-context";
import type { BlockSummary, CanvasBlock } from "./canvas";

const baseBlock = {
  id: "b1",
  x: 0,
  y: 0,
  width: 360,
  height: 120,
  tags: [],
  locked: false,
  createdAt: "2026-04-15T00:00:00Z",
  updatedAt: "2026-04-15T00:00:00Z",
};

/* ── approximateTokens ───────────────────────────────────────── */

describe("approximateTokens", () => {
  it("uses ceil(len/4) heuristic", () => {
    expect(approximateTokens("")).toBe(0);
    expect(approximateTokens("abcd")).toBe(1);
    expect(approximateTokens("abcde")).toBe(2);
    expect(approximateTokens("a".repeat(40))).toBe(10);
  });
});

/* ── Per-block-type projection ───────────────────────────────── */

describe("buildBlockContext — text", () => {
  it("renders text content as the projection", () => {
    const block: CanvasBlock = {
      ...baseBlock,
      type: "text",
      data: { type: "text", content: "Hello world" },
    };
    const ctx = buildBlockContext(block);
    expect(ctx.blockType).toBe("text");
    expect(ctx.text).toBe("Hello world");
    expect(ctx.payload).toBeUndefined();
    expect(ctx.aiProvenance).toBeUndefined();
  });

  it("appends caption with em-dash when present", () => {
    const block: CanvasBlock = {
      ...baseBlock,
      type: "text",
      data: { type: "text", content: "Body", caption: "Page 3 · acme-10k.pdf" },
    };
    const ctx = buildBlockContext(block);
    expect(ctx.text).toContain("Body");
    expect(ctx.text).toContain("— Page 3 · acme-10k.pdf");
  });

  it("truncates very long text and adds a marker", () => {
    const block: CanvasBlock = {
      ...baseBlock,
      type: "text",
      data: { type: "text", content: "x".repeat(2000) },
    };
    const ctx = buildBlockContext(block);
    expect(ctx.text.length).toBeLessThan(2000);
    expect(ctx.text).toContain("…");
    expect(ctx.text).toContain("[truncated; 2000 chars total]");
  });

  // Regression: TipTap's `getHTML()` output (the V2 text block's actual
  // `content` shape) leaked verbatim `<h2>`/`<li>` tags into the analyst-
  // visible "Ask Moe" pre-fill textarea.
  it("strips TipTap HTML content to readable plain text, no literal tags", () => {
    const block: CanvasBlock = {
      ...baseBlock,
      type: "text",
      data: {
        type: "text",
        content:
          "<h2>Certification Deep-Dive Findings</h2>" +
          "<h3><strong>Mandatory Indian Standards</strong></h3>" +
          "<ul><li><p>FSSAI License</p></li><li><p>APEDA Registration</p></li></ul>",
      },
    };
    const ctx = buildBlockContext(block);
    expect(ctx.text).not.toMatch(/<\/?[a-z][^>]*>/i);
    expect(ctx.text).toContain("Certification Deep-Dive Findings");
    expect(ctx.text).toContain("Mandatory Indian Standards");
    expect(ctx.text).toContain("FSSAI License");
    expect(ctx.text).toContain("APEDA Registration");
    // Block boundaries become newlines, not mashed-together prose.
    expect(ctx.text).toContain("Certification Deep-Dive Findings\n\nMandatory Indian Standards");
  });

  it("passes plain (non-HTML) text through unchanged", () => {
    const block: CanvasBlock = {
      ...baseBlock,
      type: "text",
      data: { type: "text", content: "Plain prose, no markup here." },
    };
    const ctx = buildBlockContext(block);
    expect(ctx.text).toBe("Plain prose, no markup here.");
  });

  it("truncation marker counts the converted plain-text length, not the raw HTML length", () => {
    const html = `<p>${"x".repeat(2000)}</p>`;
    const block: CanvasBlock = {
      ...baseBlock,
      type: "text",
      data: { type: "text", content: html },
    };
    const ctx = buildBlockContext(block);
    // <p></p> stripped away leaves exactly 2000 chars of plain text.
    expect(ctx.text).toContain("[truncated; 2000 chars total]");
  });

  it('decodes &amp; LAST so literal user text "&lt;" (stored as &amp;lt;) doesn\'t double-decode to "<" (FIXES-AUDIT PR 5, #646)', () => {
    const block: CanvasBlock = {
      ...baseBlock,
      type: "text",
      data: { type: "text", content: "<p>The user typed &amp;lt; literally.</p>" },
    };
    const ctx = buildBlockContext(block);
    expect(ctx.text).toBe("The user typed &lt; literally.");
  });

  it("the composer pre-fill never contains raw HTML tags", () => {
    const block: CanvasBlock = {
      ...baseBlock,
      type: "text",
      data: { type: "text", content: "<p>Hello</p><p>World</p>" },
    };
    const ctx = buildBlockContext(block);
    const prefill = formatBlockContextPrefill(ctx, "Test block");
    expect(prefill).not.toMatch(/<\/?[a-z][^>]*>/i);
    expect(prefill).toContain("Hello");
    expect(prefill).toContain("World");
  });
});

describe("buildBlockContext — table", () => {
  it("renders flat table as headers + rows joined with pipes", () => {
    const block: CanvasBlock = {
      ...baseBlock,
      type: "table",
      data: {
        type: "table",
        columns: [
          { id: "c1", name: "Company", type: "text" },
          { id: "c2", name: "Revenue", type: "currency" },
        ],
        rows: [
          { id: "r1", cells: { c1: "Sun Pharma", c2: "$5.4B" } },
          { id: "r2", cells: { c1: "Cipla", c2: "$3.1B" } },
        ],
      },
    };
    const ctx = buildBlockContext(block);
    expect(ctx.text).toContain("Company | Revenue");
    expect(ctx.text).toContain("Sun Pharma | $5.4B");
    expect(ctx.text).toContain("Cipla | $3.1B");
  });

  it("skips citation columns from the projection", () => {
    const block: CanvasBlock = {
      ...baseBlock,
      type: "table",
      data: {
        type: "table",
        columns: [
          { id: "c1", name: "Player", type: "text" },
          { id: "c2", name: "Source", type: "citation" },
        ],
        rows: [
          {
            id: "r1",
            cells: { c1: "Tata Power", c2: "[1]" },
            citations: {
              c2: {
                sourceId: "s1",
                sourceUrl: "https://example.com",
                sourceTitle: "Tata FY25",
                rank: 1,
              },
            },
          },
        ],
      },
    };
    const ctx = buildBlockContext(block);
    expect(ctx.text).toContain("Player");
    expect(ctx.text).not.toContain("Source");
    expect(ctx.text).not.toContain("[1]");
    expect(ctx.text).toContain("Tata Power");
  });

  it("truncates rows beyond the per-table limit", () => {
    const rows = Array.from({ length: 20 }, (_, i) => ({
      id: `r${i + 1}`,
      cells: { c1: `Player-${i + 1}` },
    }));
    const block: CanvasBlock = {
      ...baseBlock,
      type: "table",
      data: {
        type: "table",
        columns: [{ id: "c1", name: "Player", type: "text" }],
        rows,
      },
    };
    const ctx = buildBlockContext(block);
    expect(ctx.text).toContain("Player-1");
    expect(ctx.text).toContain("Player-8");
    expect(ctx.text).not.toContain("Player-9");
    expect(ctx.text).toMatch(/\[12 more rows…\]/);
  });

  it("renders aiProvenance title as a leading line", () => {
    const block: CanvasBlock = {
      ...baseBlock,
      type: "table",
      data: {
        type: "table",
        columns: [{ id: "c1", name: "Tier", type: "text" }],
        rows: [{ id: "r1", cells: { c1: "TAM" } }],
        aiProvenance: {
          skillRunId: "11111111-1111-1111-1111-111111111111",
          skillName: "market-sizing",
          title: "Market sizing — EV charging (India)",
          costUsd: 0.18,
          durationMs: 22000,
          extras: { methodology: "reconciled" },
        },
      },
    };
    const ctx = buildBlockContext(block);
    expect(ctx.text).toMatch(/^Market sizing — EV charging \(India\)/);
    expect(ctx.aiProvenance?.skillName).toBe("market-sizing");
    // payload forwards the extras from aiProvenance for downstream skill chaining
    expect(ctx.payload).toEqual({ methodology: "reconciled" });
  });

  it("renders grid layout (SWOT) grouped by quadrant", () => {
    const block: CanvasBlock = {
      ...baseBlock,
      type: "table",
      data: {
        type: "table",
        dataLayout: "grid",
        gridConfig: {
          rows: 2,
          cols: 2,
          groupColId: "col_quadrant",
          groups: [
            { key: "strengths", title: "Strengths", position: 0 },
            { key: "weaknesses", title: "Weaknesses", position: 1 },
            { key: "opportunities", title: "Opportunities", position: 2 },
            { key: "threats", title: "Threats", position: 3 },
          ],
        },
        columns: [
          { id: "col_quadrant", name: "Quadrant", type: "text" },
          { id: "col_bullet", name: "Bullet", type: "text" },
          { id: "col_magnitude", name: "Magnitude", type: "text" },
        ],
        rows: [
          {
            id: "1",
            cells: {
              col_quadrant: "strengths",
              col_bullet: "Largest network",
              col_magnitude: "high",
            },
          },
          {
            id: "2",
            cells: {
              col_quadrant: "weaknesses",
              col_bullet: "Margin pressure",
              col_magnitude: "high",
            },
          },
          {
            id: "3",
            cells: {
              col_quadrant: "opportunities",
              col_bullet: "Highway corridor",
              col_magnitude: "high",
            },
          },
          {
            id: "4",
            cells: {
              col_quadrant: "threats",
              col_bullet: "DC fast-charge entrants",
              col_magnitude: "high",
            },
          },
        ],
      },
    };
    const ctx = buildBlockContext(block);
    expect(ctx.text).toContain("Strengths:\n  - Largest network · high");
    expect(ctx.text).toContain("Weaknesses:");
    expect(ctx.text).toContain("Opportunities:");
    expect(ctx.text).toContain("Threats:");
  });

  it("returns [empty table] for zero-row tables", () => {
    const block: CanvasBlock = {
      ...baseBlock,
      type: "table",
      data: { type: "table", columns: [{ id: "c1", name: "X", type: "text" }], rows: [] },
    };
    expect(buildBlockContext(block).text).toBe("[empty table]");
  });
});

describe("buildBlockContext — note", () => {
  it("prefixes with category and includes title when set", () => {
    const block: CanvasBlock = {
      ...baseBlock,
      type: "note",
      data: {
        type: "note",
        content: "Verify the assumption",
        category: "todo",
        collapsed: false,
        title: "Pricing",
      },
    };
    const ctx = buildBlockContext(block);
    expect(ctx.text).toBe("[todo] Pricing Verify the assumption");
  });

  it("works without a title", () => {
    const block: CanvasBlock = {
      ...baseBlock,
      type: "note",
      data: { type: "note", content: "Quick observation", category: "insight", collapsed: false },
    };
    expect(buildBlockContext(block).text).toBe("[insight] Quick observation");
  });
});

describe("buildBlockContext — group / researchPrompt / skillRefusal / image", () => {
  it("group renders label + child count", () => {
    const block: CanvasBlock = {
      ...baseBlock,
      type: "group",
      data: { type: "group", label: "Q1 analysis", collapsed: false, childIds: ["a", "b", "c"] },
    };
    expect(buildBlockContext(block).text).toBe('Group "Q1 analysis" — 3 child blocks');
  });

  it("researchPrompt renders skill + status + prompt", () => {
    const block: CanvasBlock = {
      ...baseBlock,
      type: "researchPrompt",
      data: {
        type: "researchPrompt",
        prompt: "Top 5 EV operators in India",
        status: "completed",
        resultBlockIds: [],
        skillName: "research",
      },
    };
    const ctx = buildBlockContext(block);
    expect(ctx.text).toContain("skill: research");
    expect(ctx.text).toContain("status: completed");
    expect(ctx.text).toContain("Top 5 EV operators in India");
  });

  it("skillRefusal renders reason + clarification + suggestions", () => {
    const block: CanvasBlock = {
      ...baseBlock,
      type: "skillRefusal",
      data: {
        type: "skillRefusal",
        skillRunId: "11111111-1111-1111-1111-111111111111",
        skillName: "research",
        refusal: {
          kind: "refusal",
          reason: "insufficient_public_data",
          clarification: "No FY25 data found.",
          suggestions: ["Broaden geography", "Try fewer players"],
        },
        meta: { costUsd: 0.04, durationMs: 5000, refusedAt: "2026-05-05T12:00:00Z" },
      },
    };
    const ctx = buildBlockContext(block);
    expect(ctx.text).toContain("research refused — insufficient_public_data");
    expect(ctx.text).toContain("No FY25 data found.");
    expect(ctx.text).toContain("- Broaden geography");
    expect(ctx.text).toContain("- Try fewer players");
  });

  it("image renders alt + caption + dimensions", () => {
    const block: CanvasBlock = {
      ...baseBlock,
      type: "image",
      data: {
        type: "image",
        gcsPath: "gs://bucket/path.png",
        widthPx: 800,
        heightPx: 600,
        alt: "Bar chart of FY25 revenue",
        caption: "Page 3 · acme-10k.pdf",
      },
    };
    const ctx = buildBlockContext(block);
    expect(ctx.text).toContain("[Image: Bar chart of FY25 revenue]");
    expect(ctx.text).toContain("— Page 3 · acme-10k.pdf");
    expect(ctx.text).toContain("(800×600px)");
  });
});

/* ── Determinism ────────────────────────────────────────────── */

describe("buildBlockContext — determinism", () => {
  it("produces byte-for-byte identical output for the same input", () => {
    const block: CanvasBlock = {
      ...baseBlock,
      type: "note",
      data: { type: "note", content: "deterministic", category: "insight", collapsed: false },
    };
    const a = buildBlockContext(block);
    const b = buildBlockContext(block);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
});

/* ── BlockContext top-level fields ───────────────────────────── */

describe("buildBlockContext — top-level fields", () => {
  it("propagates blockId, blockType, sourceIds, tags, approxTokens", () => {
    const block: CanvasBlock = {
      ...baseBlock,
      id: "block-x",
      type: "text",
      data: { type: "text", content: "12345678" }, // 8 chars → 2 tokens
      sourceIds: ["s1", "s4"],
      tags: ["draft", "verified"],
    };
    const ctx = buildBlockContext(block);
    expect(ctx.version).toBe(1);
    expect(ctx.blockId).toBe("block-x");
    expect(ctx.blockType).toBe("text");
    expect(ctx.sourceIds).toEqual(["s1", "s4"]);
    expect(ctx.tags).toEqual(["draft", "verified"]);
    expect(ctx.approxTokens).toBe(2);
  });

  it("defaults sourceIds to empty array when missing", () => {
    const block: CanvasBlock = {
      ...baseBlock,
      type: "text",
      data: { type: "text", content: "hi" },
    };
    expect(buildBlockContext(block).sourceIds).toEqual([]);
  });
});

/* ── Multi-block aggregation ──────────────────────────────────── */

describe("buildMultiBlockContext", () => {
  function textBlock(id: string, x: number, y: number, content: string): CanvasBlock {
    return {
      ...baseBlock,
      id,
      x,
      y,
      type: "text",
      data: { type: "text", content },
    };
  }

  it("returns empty MultiBlockContext for zero blocks", () => {
    const ctx = buildMultiBlockContext([]);
    expect(ctx.blocks).toEqual([]);
    expect(ctx.truncated).toBe(false);
    expect(ctx.droppedCount).toBe(0);
    expect(ctx.aggregateText).toBe("");
  });

  it("orders blocks spatial top-to-bottom, then left-to-right", () => {
    const blocks = [
      textBlock("c", 200, 100, "third"),
      textBlock("a", 0, 0, "first"),
      textBlock("b", 100, 0, "second"),
      textBlock("d", 0, 200, "fourth"),
    ];
    const ctx = buildMultiBlockContext(blocks);
    expect(ctx.blocks.map((b) => b.blockId)).toEqual(["a", "b", "c", "d"]);
  });

  it("dedupes source ids across fitted blocks (preserves first-seen order)", () => {
    const blocks: CanvasBlock[] = [
      { ...textBlock("a", 0, 0, "x"), sourceIds: ["s1", "s2"] },
      { ...textBlock("b", 0, 100, "y"), sourceIds: ["s2", "s3"] },
      { ...textBlock("c", 0, 200, "z"), sourceIds: ["s1", "s4"] },
    ];
    const ctx = buildMultiBlockContext(blocks);
    expect(ctx.sourceIds).toEqual(["s1", "s2", "s3", "s4"]);
  });

  it("joins block texts with --- separators", () => {
    const ctx = buildMultiBlockContext([
      textBlock("a", 0, 0, "first"),
      textBlock("b", 0, 100, "second"),
    ]);
    expect(ctx.aggregateText).toBe("first\n\n---\n\nsecond");
  });

  it("drops later blocks when budget exceeded", () => {
    // The text projection caps a single block at ~1200 chars
    // (~300 tokens), so achieving the 8000-token budget with text
    // blocks needs several. Each block here projects to ~1000 chars
    // (under the truncation cap) → ~250 tokens. 33 blocks ≈ 8250
    // tokens, just over budget; the 33rd should be dropped.
    const content = "x".repeat(1000);
    const blocks = Array.from({ length: 33 }, (_, i) => textBlock(`b${i}`, 0, i * 100, content));
    const ctx = buildMultiBlockContext(blocks);
    expect(ctx.truncated).toBe(true);
    expect(ctx.droppedCount).toBeGreaterThanOrEqual(1);
    expect(ctx.blocks.length).toBeLessThan(33);
    // First block always fits (we never drop from the front).
    expect(ctx.blocks[0]?.blockId).toBe("b0");
  });

  it("does NOT report truncation when all blocks fit", () => {
    const ctx = buildMultiBlockContext([textBlock("a", 0, 0, "small")]);
    expect(ctx.truncated).toBe(false);
    expect(ctx.droppedCount).toBe(0);
  });

  it("budget constant matches 8000 tokens", () => {
    expect(MULTI_BLOCK_TOKEN_BUDGET).toBe(8000);
  });
});

/* ── Pre-fill formatters ─────────────────────────────────────── */

describe("formatBlockContextPrefill", () => {
  it("includes label + block text + trailing blank line", () => {
    const block: CanvasBlock = {
      ...baseBlock,
      type: "note",
      data: { type: "note", content: "Verify", category: "todo", collapsed: false },
    };
    const ctx = buildBlockContext(block);
    const prefill = formatBlockContextPrefill(ctx, "Note — Verify");
    expect(prefill).toBe(`Context from canvas block "Note — Verify":\n[todo] Verify\n\n`);
  });
});

describe("formatMultiBlockContextPrefill", () => {
  function textBlock(id: string, x: number, y: number, content: string): CanvasBlock {
    return {
      ...baseBlock,
      id,
      x,
      y,
      type: "text",
      data: { type: "text", content },
    };
  }

  it("renders an empty string for zero blocks", () => {
    expect(formatMultiBlockContextPrefill(buildMultiBlockContext([]))).toBe("");
  });

  it("renders block count + aggregateText", () => {
    const ctx = buildMultiBlockContext([
      textBlock("a", 0, 0, "alpha"),
      textBlock("b", 0, 100, "beta"),
    ]);
    const prefill = formatMultiBlockContextPrefill(ctx);
    expect(prefill).toContain("Context from 2 canvas blocks");
    expect(prefill).toContain("alpha");
    expect(prefill).toContain("beta");
  });

  it("appends truncation note when blocks were dropped", () => {
    // Same realistic-overflow setup as the budget test: 33 blocks
    // of ~1000-char projection each. Some get dropped.
    const content = "x".repeat(1000);
    const blocks = Array.from({ length: 33 }, (_, i) => textBlock(`b${i}`, 0, i * 100, content));
    const ctx = buildMultiBlockContext(blocks);
    const prefill = formatMultiBlockContextPrefill(ctx);
    expect(prefill).toContain("trimmed for context budget");
    expect(prefill).toMatch(/\(\d+ additional blocks? trimmed for context budget\)/);
  });
});

/* ── Sprint 27.2.4 — summary consumption + staleness gate ───── */

describe("computeSourceHash", () => {
  it("is deterministic for the same input string", () => {
    const a = computeSourceHash("hello world");
    const b = computeSourceHash("hello world");
    expect(a).toBe(b);
  });

  it("differs for different inputs", () => {
    expect(computeSourceHash("hello world")).not.toBe(computeSourceHash("hello world!"));
  });

  it("returns a 16-char hex prefix (64 bits, sha-256 truncated)", () => {
    const hash = computeSourceHash("anything");
    expect(hash).toMatch(/^[0-9a-f]{16}$/);
  });

  it("matches the well-known SHA-256 of the empty string (truncated to 16 hex chars)", () => {
    // SHA-256("") = e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
    expect(computeSourceHash("")).toBe("e3b0c44298fc1c14");
  });
});

describe("isSummaryFresh", () => {
  const validSummary = (currentText: string): BlockSummary => ({
    text: "condensed prose",
    model: SUMMARIZE_MODEL_CURRENT,
    promptVersion: SUMMARIZE_PROMPT_VERSION_CURRENT,
    sourceHash: computeSourceHash(currentText),
    computedAt: "2026-05-05T00:00:00Z",
  });

  it("returns true when model + promptVersion + sourceHash all match current state", () => {
    const text = "the canvas block content as the summarizer hashed it";
    expect(isSummaryFresh(validSummary(text), text)).toBe(true);
  });

  it("returns false when sourceHash mismatches (content changed since summarize)", () => {
    const stale: BlockSummary = {
      ...validSummary("original content"),
      sourceHash: computeSourceHash("DIFFERENT content"),
    };
    expect(isSummaryFresh(stale, "original content")).toBe(false);
  });

  it("returns false when model differs from current", () => {
    const text = "x";
    const stale: BlockSummary = { ...validSummary(text), model: "claude-sonnet-4-6" };
    expect(isSummaryFresh(stale, text)).toBe(false);
  });

  it("returns false when promptVersion differs from current", () => {
    const text = "x";
    const stale: BlockSummary = { ...validSummary(text), promptVersion: "0.9.0" };
    expect(isSummaryFresh(stale, text)).toBe(false);
  });
});

describe("buildBlockContext — summary consumption (Sprint 27.2.4)", () => {
  function freshSummary(currentText: string, summaryText = "fresh summary text"): BlockSummary {
    return {
      text: summaryText,
      model: SUMMARIZE_MODEL_CURRENT,
      promptVersion: SUMMARIZE_PROMPT_VERSION_CURRENT,
      sourceHash: computeSourceHash(currentText),
      computedAt: "2026-05-05T00:00:00Z",
    };
  }

  it("text — fresh summary → projection uses summary text + summarized tag", () => {
    const content = "x".repeat(3000); // long enough to normally truncate
    const block: CanvasBlock = {
      ...baseBlock,
      type: "text",
      data: {
        type: "text",
        content,
        summary: freshSummary(content, "Condensed digest of the long block."),
      },
    };
    const ctx = buildBlockContext(block);
    expect(ctx.text).toContain("Condensed digest of the long block.");
    expect(ctx.text).toContain("[summary; full content: 3000 chars]");
    expect(ctx.text).not.toContain("[truncated;");
    expect(ctx.tags).toContain("summarized");
    expect(ctx.tags).not.toContain("truncated");
  });

  it("text — stale summary (mismatched sourceHash) → falls back to truncation, NOT summarized", () => {
    const content = "y".repeat(3000);
    const block: CanvasBlock = {
      ...baseBlock,
      type: "text",
      data: {
        type: "text",
        content,
        summary: {
          ...freshSummary(content),
          sourceHash: computeSourceHash("DIFFERENT source content"),
        },
      },
    };
    const ctx = buildBlockContext(block);
    expect(ctx.text).toContain("[truncated; 3000 chars total]");
    expect(ctx.text).not.toContain("[summary; full content:");
    expect(ctx.tags).toContain("truncated");
    expect(ctx.tags).not.toContain("summarized");
  });

  it("text — summary from a different model → stale; falls back to truncation", () => {
    const content = "z".repeat(3000);
    const block: CanvasBlock = {
      ...baseBlock,
      type: "text",
      data: {
        type: "text",
        content,
        summary: { ...freshSummary(content), model: "claude-sonnet-4-6" },
      },
    };
    const ctx = buildBlockContext(block);
    expect(ctx.text).toContain("[truncated;");
    expect(ctx.tags).toContain("truncated");
    expect(ctx.tags).not.toContain("summarized");
  });

  it("text — summary from a different promptVersion → stale; falls back to truncation", () => {
    const content = "w".repeat(3000);
    const block: CanvasBlock = {
      ...baseBlock,
      type: "text",
      data: {
        type: "text",
        content,
        summary: { ...freshSummary(content), promptVersion: "0.9.0" },
      },
    };
    const ctx = buildBlockContext(block);
    expect(ctx.text).toContain("[truncated;");
    expect(ctx.tags).not.toContain("summarized");
  });

  it("table — fresh summary → projection uses summary text + summarized tag", () => {
    const columns = [
      { id: "c1", name: "Player", type: "text" as const },
      { id: "c2", name: "Revenue", type: "currency" as const },
    ];
    const rows = Array.from({ length: 50 }, (_, i) => ({
      id: `r${i}`,
      cells: { c1: `Company-${i}`, c2: `$${i}M` } as Record<string, string>,
    }));
    // Match the same flatten the api-side summarizer hashes:
    // headerLine + rowLines joined by \n, comma-separated cells.
    const headerLine = columns.map((c) => c.name).join(", ");
    const rowLines = rows.map((r) => columns.map((c) => r.cells[c.id] ?? "").join(", "));
    const sourceText = [headerLine, ...rowLines].join("\n");
    const block: CanvasBlock = {
      ...baseBlock,
      type: "table",
      data: {
        type: "table",
        columns,
        rows,
        summary: freshSummary(sourceText, "50-row table digest of player revenues."),
      },
    };
    const ctx = buildBlockContext(block);
    expect(ctx.text).toContain("50-row table digest of player revenues.");
    expect(ctx.text).toContain("[summary; full content:");
    expect(ctx.tags).toContain("summarized");
  });

  it("note — fresh summary → projection uses summary text + summarized tag", () => {
    const content = "long note content ".repeat(100);
    const block: CanvasBlock = {
      ...baseBlock,
      type: "note",
      data: {
        type: "note",
        content,
        category: "reference",
        collapsed: false,
        summary: freshSummary(content, "Summary of the long note."),
      },
    };
    const ctx = buildBlockContext(block);
    expect(ctx.text).toContain("Summary of the long note.");
    expect(ctx.text).toContain("[summary; full content:");
    expect(ctx.tags).toContain("summarized");
  });

  it("blocks WITHOUT summary on a short text block produce neither tag", () => {
    // Locks in the existing-test invariant: pre-27.2.4 blocks (no
    // summary) still produce empty projection tags when the content
    // fits within the cap.
    const block: CanvasBlock = {
      ...baseBlock,
      type: "text",
      data: { type: "text", content: "short" },
    };
    const ctx = buildBlockContext(block);
    expect(ctx.tags).not.toContain("summarized");
    expect(ctx.tags).not.toContain("truncated");
  });

  it("preserves user tags when projection adds a 'summarized' tag", () => {
    const content = "z".repeat(3000);
    const block: CanvasBlock = {
      ...baseBlock,
      type: "text",
      tags: ["draft", "verified"],
      data: {
        type: "text",
        content,
        summary: freshSummary(content),
      },
    };
    const ctx = buildBlockContext(block);
    // User tags come first, then projection tags appended.
    expect(ctx.tags).toEqual(["draft", "verified", "summarized"]);
  });
});
