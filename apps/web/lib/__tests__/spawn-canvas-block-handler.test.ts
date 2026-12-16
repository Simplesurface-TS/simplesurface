/**
 * Citation-Parity M1 (2026-05-21) — tests for the spawn-event builder
 * that turns a `canvas:block-spawned` SSE payload into a CanvasBlock.
 *
 * Pre-M1, the table branch of this builder hardcoded
 * `column.type = "text"` for every column and dropped `row.citations`
 * entirely — so even though spawn_canvas_block's input schema now
 * accepts the metadata, the FE would silently discard it. These tests
 * pin the propagation:
 *
 *   - column.type + column.aiLocked round-trip from event → block.data
 *   - row.citations[colId] round-trip for citation-typed columns
 *   - citations pointing at non-citation columns are dropped (defense
 *     in depth — the API validator should have rejected first)
 *   - malformed citation cells (missing fields, wrong types) are
 *     dropped at the cell level rather than rendering "[N]" with a
 *     broken source-pane open
 *   - legacy spawns without `type` default to text (no regression for
 *     the existing happy path)
 */

import { beforeEach, describe, expect, it } from "vitest";

import { _buildCanvasBlockFromSpawnEventForTests } from "../canvas-block-spawn-handler";
import { useCanvasStore } from "../canvas-store";
import type { CanvasBlockSpawnedPayload } from "../moe-run";
import { blockMadeByMoe } from "@simplesurface/shared";
import type {
  CanvasBlock,
  CodeBlockData,
  NoteBlockData,
  TableBlockData,
  TextBlockData,
} from "@simplesurface/shared";

const baseEvent: Omit<CanvasBlockSpawnedPayload, "blockType" | "content"> = {
  blockId: "block-1",
  geometry: { x: 0, y: 0, width: 640, height: 280 },
  createdAt: "2026-05-21T10:00:00.000Z",
};

const sourceCell = {
  sourceId: "11111111-1111-1111-1111-111111111111",
  sourceUrl: "https://amazon.com/2024-annual",
  sourceTitle: "Amazon 2024 Annual Report",
  rank: 1,
};

beforeEach(() => {
  useCanvasStore.setState({
    workspaceId: "ws-test",
    blocks: [],
    connections: [],
    viewport: { zoom: 1, panX: 0, panY: 0 },
    version: 0,
    isDirty: false,
    isSaving: false,
    lastSavedAt: null,
    saveError: null,
    blockCount: 0,
    pendingFocusBlockId: null,
  });
});

describe("buildCanvasBlockFromSpawnEvent - fallback geometry", () => {
  it.each([
    ["text", { text: "Draft body" }, 480, 240],
    ["table", { columns: [{ id: "c1", name: "Column 1" }], rows: [] }, 640, 280],
    ["note", { text: "Remember this" }, 320, 160],
    ["code", { code: "SELECT 1;", language: "sql" }, 560, 320],
  ] as const)(
    "uses type-aware fallback size for %s when geometry is incomplete",
    (blockType, content, width, height) => {
      const event: CanvasBlockSpawnedPayload = {
        ...baseEvent,
        blockType,
        content,
        geometry: {} as CanvasBlockSpawnedPayload["geometry"],
      };

      const block = _buildCanvasBlockFromSpawnEventForTests(event);
      expect(block).not.toBeNull();
      expect(block!.width).toBe(width);
      expect(block!.height).toBe(height);
    }
  );
});

describe("buildCanvasBlockFromSpawnEvent - text normalization", () => {
  it("turns plain/markdown text into Tiptap-compatible HTML", () => {
    const event: CanvasBlockSpawnedPayload = {
      ...baseEvent,
      blockType: "text",
      content: { text: "# Memo\n\nFirst line\nsecond line\n\n- One\n- **Two**" },
    };

    const block = _buildCanvasBlockFromSpawnEventForTests(event);
    const data = block!.data as TextBlockData;
    expect(data.content).toContain("<h1>Memo</h1>");
    expect(data.content).toContain("<p>First line<br>second line</p>");
    expect(data.content).toContain("<ul><li>One</li><li><strong>Two</strong></li></ul>");
  });

  it("defangs raw HTML before rendering text content", () => {
    const event: CanvasBlockSpawnedPayload = {
      ...baseEvent,
      blockType: "text",
      content: { text: '<p>Hello <script>alert("x")</script></p>' },
    };

    const block = _buildCanvasBlockFromSpawnEventForTests(event);
    const data = block!.data as TextBlockData;
    expect(data.content).toBe("<p>Hello</p>");
    expect(data.content).not.toContain("<script>");
  });

  // Item J — the invariant lock. A model that emits citation-chip-shaped
  // MARKUP into a text block (the most plausible producer of the roadmap's
  // "raw reference-chip HTML" bug) must NEVER have that markup rendered as
  // live HTML: the transform strips the tags, so the worst case is inert
  // plain text, never an injected <button>/<sup> chip. This is the structural
  // guarantee behind "do NOT render model-authored text as raw HTML."
  it("never renders model-authored chip-shaped HTML as raw markup", () => {
    const event: CanvasBlockSpawnedPayload = {
      ...baseEvent,
      blockType: "text",
      content: {
        text: 'Revenue grew 20% <sup><button class="cite">[1]</button></sup> last year.',
      },
    };

    const block = _buildCanvasBlockFromSpawnEventForTests(event);
    const data = block!.data as TextBlockData;
    // No chip-ish tags survive — not <sup>, not <button>.
    expect(data.content).not.toContain("<sup");
    expect(data.content).not.toContain("<button");
    expect(data.content).not.toContain("class=");
    // The prose + the bare [1] marker survive as text.
    expect(data.content).toContain("Revenue grew 20%");
    expect(data.content).toContain("[1]");
  });

  // Sprint M3-B (B1) — audit finding C-78: Moe-authored `[label](url)`
  // citations in a spawned text block previously survived unconverted,
  // rendering as literal bracket text instead of a clickable link.
  it("converts a [label](url) citation into a real anchor", () => {
    const event: CanvasBlockSpawnedPayload = {
      ...baseEvent,
      blockType: "text",
      content: { text: "Revenue grew 20% [1](https://example.com/amzn-10k) last year." },
    };

    const block = _buildCanvasBlockFromSpawnEventForTests(event);
    const data = block!.data as TextBlockData;
    expect(data.content).toContain(
      '<a href="https://example.com/amzn-10k" target="_blank" rel="noopener noreferrer" class="underline text-accent-amber-dark">1</a>'
    );
  });

  it("does not convert non-http(s) schemes (defense against href-based injection)", () => {
    const event: CanvasBlockSpawnedPayload = {
      ...baseEvent,
      blockType: "text",
      content: { text: "Click [here](javascript:alert(1)) now." },
    };

    const block = _buildCanvasBlockFromSpawnEventForTests(event);
    const data = block!.data as TextBlockData;
    expect(data.content).not.toContain("<a ");
    expect(data.content).toContain("[here](javascript:alert(1))");
  });

  it("neutralizes a quote in the URL so it can't break out of the href attribute", () => {
    const event: CanvasBlockSpawnedPayload = {
      ...baseEvent,
      blockType: "text",
      content: {
        text: 'See [x](https://example.com/a"onmouseover="alert(1)) for detail.',
      },
    };

    const block = _buildCanvasBlockFromSpawnEventForTests(event);
    const data = block!.data as TextBlockData;
    expect(data.content).not.toContain('"onmouseover="alert');
    expect(data.content).toContain("&quot;onmouseover=&quot;alert");
  });
});

// Sprint M3-B (B3) — audit finding C-82: Moe-spawned notes (insight
// notes, research-report artifacts) previously landed with `revealed`
// unset, so they clipped at their stored height with no scrollbar. Notes
// spawned via spawn_canvas_block now default to revealed so the content
// grows to fit instead.
describe("buildCanvasBlockFromSpawnEvent - note revealed default", () => {
  it("defaults revealed=true for a spawned note", () => {
    const event: CanvasBlockSpawnedPayload = {
      ...baseEvent,
      blockType: "note",
      content: { text: "Long insight body", category: "insight" },
    };
    const block = _buildCanvasBlockFromSpawnEventForTests(event);
    const data = block!.data as NoteBlockData;
    expect(data.revealed).toBe(true);
  });
});

describe("buildCanvasBlockFromSpawnEvent - collision-aware placement", () => {
  function seedBlock(block: Partial<CanvasBlock>): CanvasBlock {
    const now = "2026-05-21T10:00:00.000Z";
    return {
      id: block.id ?? "existing",
      type: "text",
      x: block.x ?? 0,
      y: block.y ?? 0,
      width: block.width ?? 480,
      height: block.height ?? 240,
      data: { type: "text", content: "<p>x</p>" },
      tags: [],
      locked: false,
      createdAt: now,
      updatedAt: now,
      ...block,
    } as CanvasBlock;
  }

  it("moves a spawned block out of a colliding server default slot", () => {
    useCanvasStore.setState({
      blocks: [seedBlock({ x: 0, y: 0, width: 640, height: 280 })],
      blockCount: 1,
    });
    const event: CanvasBlockSpawnedPayload = {
      ...baseEvent,
      blockType: "text",
      geometry: { x: 0, y: 0, width: 480, height: 240 },
      content: { text: "Draft body" },
    };

    const block = _buildCanvasBlockFromSpawnEventForTests(event)!;
    // Beside the block, not on it (C2: right of it, top-aligned).
    expect(block).toMatchObject({ x: 672, y: 0 });
    const overlapsExisting =
      block.x < 640 && block.x + block.width > 0 && block.y < 280 && block.y + block.height > 0;
    expect(overlapsExisting).toBe(false);
  });

  it("places default-anchored spawns near the existing artifact cluster", () => {
    useCanvasStore.setState({
      blocks: [seedBlock({ x: 1200, y: 900, width: 480, height: 240 })],
      blockCount: 1,
    });
    const event: CanvasBlockSpawnedPayload = {
      ...baseEvent,
      blockType: "note",
      geometry: { x: 260, y: 220, width: 320, height: 160 },
      content: { text: "Next note", category: "insight" },
    };

    const block = _buildCanvasBlockFromSpawnEventForTests(event)!;
    expect(block.x).toBeGreaterThan(800);
    expect(block.y).toBeGreaterThan(650);
  });
});

describe("buildCanvasBlockFromSpawnEvent — beside the block it relates to (C2)", () => {
  const at = (id: string, x: number, y: number, over: Record<string, unknown> = {}) =>
    ({
      id,
      type: "note",
      x,
      y,
      width: 300,
      height: 200,
      data: { type: "note", content: "n", category: "insight", collapsed: false, ...over },
      tags: [],
      locked: false,
      createdAt: "2026-05-21T10:00:00.000Z",
      updatedAt: "2026-05-21T10:00:00.000Z",
    }) as CanvasBlock;

  it("lands next to the `near` block, overlapping nothing", () => {
    const blocks = [at("a", 0, 0), at("b", 2000, 0), at("c", 2332, 0)];
    useCanvasStore.setState({ blocks, blockCount: 3 });
    const block = _buildCanvasBlockFromSpawnEventForTests({
      ...baseEvent,
      blockType: "note",
      geometry: { x: 260, y: 220, width: 320, height: 160 },
      content: { text: "About b" },
      nearBlockId: "b",
    })!;
    // Right of b is taken by c: it goes below b.
    expect(block).toMatchObject({ x: 2000, y: 232 });
    for (const o of blocks)
      expect(
        block.x < o.x + o.width &&
          o.x < block.x + block.width &&
          block.y < o.y + o.height &&
          o.y < block.y + block.height
      ).toBe(false);
  });

  it("without `near`, lands beside Moe's most recent block", () => {
    useCanvasStore.setState({
      blocks: [at("moe", 1000, 1000, { sessionId: "run-1" }), at("analyst", 0, 0)],
      blockCount: 2,
    });
    const block = _buildCanvasBlockFromSpawnEventForTests({
      ...baseEvent,
      blockType: "note",
      geometry: { x: 260, y: 220, width: 320, height: 160 },
      content: { text: "Next" },
    })!;
    expect(block).toMatchObject({ x: 1332, y: 1000 });
  });
});

describe("buildCanvasBlockFromSpawnEvent — citation columns", () => {
  it("propagates column.type='citation' + aiLocked + row.citations", () => {
    const event: CanvasBlockSpawnedPayload = {
      ...baseEvent,
      blockType: "table",
      title: "Retail giants — 2024",
      content: {
        columns: [
          { id: "player", name: "Player" },
          { id: "src", name: "Sources", type: "citation", aiLocked: true },
        ],
        rows: [
          {
            id: "r1",
            cells: { player: "Amazon", src: "" },
            citations: { src: sourceCell },
          },
        ],
      },
    };
    const block = _buildCanvasBlockFromSpawnEventForTests(event);
    expect(block).not.toBeNull();
    expect(block!.type).toBe("table");
    const data = block!.data as TableBlockData;
    expect(data.columns).toHaveLength(2);
    expect(data.columns[0]!.type).toBe("text"); // default
    expect(data.columns[1]!.type).toBe("citation");
    expect(data.columns[1]!.aiLocked).toBe(true);
    expect(data.rows[0]!.citations).toBeDefined();
    expect(data.rows[0]!.citations!.src).toEqual(sourceCell);
  });

  it("keeps a source on a value column, with its quote (C4), and drops one for a column that is not there", () => {
    const event: CanvasBlockSpawnedPayload = {
      ...baseEvent,
      blockType: "table",
      content: {
        columns: [
          { id: "player", name: "Player" },
          { id: "rev", name: "Revenue", type: "currency" },
        ],
        rows: [
          {
            id: "r1",
            cells: { player: "Amazon", rev: "574" },
            citations: {
              rev: { ...sourceCell, excerpt: "Net sales were $574.8 billion." },
              ghost: sourceCell,
            },
          },
        ],
      },
    };
    const block = _buildCanvasBlockFromSpawnEventForTests(event);
    const data = block!.data as TableBlockData;
    expect(data.rows[0]!.cells.rev).toBe("574");
    expect(data.rows[0]!.citations).toEqual({
      rev: { ...sourceCell, excerpt: "Net sales were $574.8 billion." },
    });
  });

  it("drops malformed citation cells (missing rank) at the cell level", () => {
    const event: CanvasBlockSpawnedPayload = {
      ...baseEvent,
      blockType: "table",
      content: {
        columns: [
          { id: "player", name: "Player" },
          { id: "src", name: "Sources", type: "citation" },
        ],
        rows: [
          {
            id: "r1",
            cells: { player: "Amazon", src: "" },
            citations: {
              src: {
                sourceId: "11111111-1111-1111-1111-111111111111",
                sourceUrl: "https://example.com",
                sourceTitle: "x",
                // rank missing
              },
            },
          },
        ],
      },
    };
    const block = _buildCanvasBlockFromSpawnEventForTests(event);
    const data = block!.data as TableBlockData;
    expect(data.rows[0]!.citations).toBeUndefined();
  });

  it("legacy spawns without column.type default to text (no regression)", () => {
    const event: CanvasBlockSpawnedPayload = {
      ...baseEvent,
      blockType: "table",
      content: {
        columns: [
          { id: "metric", name: "Metric" },
          { id: "value", name: "Value" },
        ],
        rows: [{ id: "r1", cells: { metric: "EV sales 2024", value: "1.95M" } }],
      },
    };
    const block = _buildCanvasBlockFromSpawnEventForTests(event);
    const data = block!.data as TableBlockData;
    expect(data.columns.every((c) => c.type === "text")).toBe(true);
    expect(data.rows[0]!.citations).toBeUndefined();
    expect(data.columns.every((c) => c.aiLocked === undefined)).toBe(true);
  });

  it("returns null for malformed table envelope (rows not an array)", () => {
    const event: CanvasBlockSpawnedPayload = {
      ...baseEvent,
      blockType: "table",
      content: {
        columns: [{ id: "metric", name: "Metric" }],
        rows: "nope" as unknown as object[],
      },
    };
    const block = _buildCanvasBlockFromSpawnEventForTests(event);
    expect(block).toBeNull();
  });

  it("rejects unknown column.type values (falls back to text)", () => {
    const event: CanvasBlockSpawnedPayload = {
      ...baseEvent,
      blockType: "table",
      content: {
        columns: [{ id: "metric", name: "Metric", type: "bogus" }],
        rows: [{ id: "r1", cells: { metric: "x" } }],
      },
    };
    const block = _buildCanvasBlockFromSpawnEventForTests(event);
    const data = block!.data as TableBlockData;
    expect(data.columns[0]!.type).toBe("text");
  });
});

describe("buildCanvasBlockFromSpawnEvent — image (generate_image)", () => {
  // 2026-05-21 — the `generate_image` Moe tool emits the same
  // `canvas:block-spawned` SSE event as `spawn_canvas_block` but
  // with `blockType: "image"`. The FE handler turns the payload
  // into an `ImageBlockData` with `source: "moe-generated"` so the
  // image-block-node renderer picks it up via the existing
  // /api/images/:imageId proxy. These tests pin the propagation.

  it("builds an image block with source='moe-generated'", () => {
    const event: CanvasBlockSpawnedPayload = {
      ...baseEvent,
      blockType: "image",
      title: "A reader in a cozy chair",
      content: {
        imageId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
        gcsPath: "images/ws-1/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.png",
        widthPx: 1024,
        heightPx: 1024,
        mimeType: "image/png",
        alt: "A reader in a cozy chair",
        source: "moe-generated",
      },
    };
    const block = _buildCanvasBlockFromSpawnEventForTests(event);
    expect(block).not.toBeNull();
    expect(block!.type).toBe("image");
    expect(block!.data.type).toBe("image");
    const data = block!.data as {
      gcsPath: string;
      widthPx: number;
      heightPx: number;
      imageId?: string;
      source?: string;
      alt?: string;
    };
    expect(data.imageId).toBe("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa");
    expect(data.gcsPath).toBe("images/ws-1/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.png");
    expect(data.widthPx).toBe(1024);
    expect(data.heightPx).toBe(1024);
    expect(data.source).toBe("moe-generated");
    expect(data.alt).toBe("A reader in a cozy chair");
  });

  it("returns null when imageId is missing", () => {
    const event: CanvasBlockSpawnedPayload = {
      ...baseEvent,
      blockType: "image",
      content: {
        gcsPath: "images/ws-1/x.png",
        widthPx: 1024,
        heightPx: 1024,
      },
    };
    expect(_buildCanvasBlockFromSpawnEventForTests(event)).toBeNull();
  });

  it("returns null when widthPx/heightPx are not numbers", () => {
    const event: CanvasBlockSpawnedPayload = {
      ...baseEvent,
      blockType: "image",
      content: {
        imageId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
        gcsPath: "images/ws-1/x.png",
        widthPx: "1024" as unknown as number,
        heightPx: 1024,
      },
    };
    expect(_buildCanvasBlockFromSpawnEventForTests(event)).toBeNull();
  });

  it("omits alt when not provided", () => {
    const event: CanvasBlockSpawnedPayload = {
      ...baseEvent,
      blockType: "image",
      content: {
        imageId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
        gcsPath: "images/ws-1/x.png",
        widthPx: 1024,
        heightPx: 1024,
      },
    };
    const block = _buildCanvasBlockFromSpawnEventForTests(event);
    expect((block!.data as { alt?: string }).alt).toBeUndefined();
  });
});

describe("buildCanvasBlockFromSpawnEvent — code block", () => {
  // The `code` blockType maps the SSE `content.code` → CodeBlockData.content
  // and defaults a missing language to "plaintext" (no highlighter dep; the
  // renderer falls back to plaintext). filename + Moe-spawn provenance ride
  // through like the other branches.

  it("builds a code block with language + filename", () => {
    const event: CanvasBlockSpawnedPayload = {
      ...baseEvent,
      blockType: "code",
      title: "Fetch helper",
      content: {
        code: "def fetch(url):\n    return requests.get(url).json()",
        language: "python",
        filename: "fetch.py",
      },
    };
    const block = _buildCanvasBlockFromSpawnEventForTests(event);
    expect(block).not.toBeNull();
    expect(block!.type).toBe("code");
    const data = block!.data as CodeBlockData;
    expect(data.type).toBe("code");
    expect(data.content).toBe("def fetch(url):\n    return requests.get(url).json()");
    expect(data.language).toBe("python");
    expect(data.filename).toBe("fetch.py");
  });

  it("defaults language to 'plaintext' and omits filename when absent", () => {
    const event: CanvasBlockSpawnedPayload = {
      ...baseEvent,
      blockType: "code",
      content: { code: "echo hello" },
    };
    const block = _buildCanvasBlockFromSpawnEventForTests(event);
    const data = block!.data as CodeBlockData;
    expect(data.language).toBe("plaintext");
    expect(data.filename).toBeUndefined();
  });

  it("returns null when code is missing or empty", () => {
    const event: CanvasBlockSpawnedPayload = {
      ...baseEvent,
      blockType: "code",
      content: { language: "python" },
    };
    expect(_buildCanvasBlockFromSpawnEventForTests(event)).toBeNull();
  });

  it("propagates Moe-spawn provenance (sessionId + sourceMessageSequenceNum)", () => {
    const event: CanvasBlockSpawnedPayload = {
      ...baseEvent,
      blockType: "code",
      sessionId: "sess-uuid-3",
      sourceMessageSequenceNum: 4,
      content: { code: "SELECT 1;", language: "sql" },
    };
    const block = _buildCanvasBlockFromSpawnEventForTests(event);
    const data = block!.data as CodeBlockData;
    expect(data.sessionId).toBe("sess-uuid-3");
    expect(data.sourceMessageSequenceNum).toBe(4);
  });
});

describe("buildCanvasBlockFromSpawnEvent — M4 Moe-spawn provenance propagation", () => {
  // M4 (2026-05-22) — the text + image branches used to drop
  // `sessionId` + `sourceMessageSequenceNum` from the SSE payload.
  // Now they propagate through to `data` so the block-node can
  // render the AIProvenanceShell moe-spawn chrome. These tests pin
  // the propagation; the chrome itself is covered by
  // ai-provenance-shell.test.tsx.

  it("text branch: sessionId + sourceMessageSequenceNum land on data", () => {
    const event: CanvasBlockSpawnedPayload = {
      ...baseEvent,
      blockType: "text",
      sessionId: "sess-uuid-1",
      sourceMessageSequenceNum: 5,
      content: { text: "Drafted essay body…" },
    };
    const block = _buildCanvasBlockFromSpawnEventForTests(event);
    const data = block!.data as { sessionId?: string; sourceMessageSequenceNum?: number };
    expect(data.sessionId).toBe("sess-uuid-1");
    expect(data.sourceMessageSequenceNum).toBe(5);
  });

  it("text branch: provenance fields omitted when payload doesn't include them", () => {
    const event: CanvasBlockSpawnedPayload = {
      ...baseEvent,
      blockType: "text",
      content: { text: "Analyst-pasted text" },
    };
    const block = _buildCanvasBlockFromSpawnEventForTests(event);
    const data = block!.data as { sessionId?: string; sourceMessageSequenceNum?: number };
    expect(data.sessionId).toBeUndefined();
    expect(data.sourceMessageSequenceNum).toBeUndefined();
  });

  it("image branch: sessionId + sourceMessageSequenceNum land on data alongside source='moe-generated'", () => {
    const event: CanvasBlockSpawnedPayload = {
      ...baseEvent,
      blockType: "image",
      sessionId: "sess-uuid-2",
      sourceMessageSequenceNum: 11,
      content: {
        imageId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
        gcsPath: "images/ws-1/x.png",
        widthPx: 1024,
        heightPx: 1024,
      },
    };
    const block = _buildCanvasBlockFromSpawnEventForTests(event);
    const data = block!.data as {
      sessionId?: string;
      sourceMessageSequenceNum?: number;
      source?: string;
    };
    expect(data.sessionId).toBe("sess-uuid-2");
    expect(data.sourceMessageSequenceNum).toBe(11);
    expect(data.source).toBe("moe-generated");
  });

  it("C3 — an answer to an ask from the canvas lands as a draft that records who asked", () => {
    const block = _buildCanvasBlockFromSpawnEventForTests({
      ...baseEvent,
      blockType: "note",
      content: { text: "Pricing leads." },
      ask: { askedBy: "user-7" },
    });
    expect(block!.ask).toEqual({ by: "user-7", draft: true });
    const plain = _buildCanvasBlockFromSpawnEventForTests({
      ...baseEvent,
      blockType: "note",
      content: { text: "x" },
    });
    expect(plain!.ask).toBeUndefined();
  });
});

describe("buildCanvasBlockFromSpawnEvent — a chart drawn from a table (C4)", () => {
  const chartEvent = (content: Record<string, unknown>): CanvasBlockSpawnedPayload => ({
    ...baseEvent,
    blockType: "chart",
    title: "Revenue",
    geometry: { x: 0, y: 0, width: 480, height: 320 },
    sessionId: "run-1",
    sourceMessageSequenceNum: 4,
    content,
  });
  const content = {
    kind: "bar",
    series: [
      {
        name: "Revenue",
        values: [
          { x: "Amazon", y: 574 },
          { x: "Walmart", y: 648 },
        ],
      },
    ],
    yAxisLabel: "USD",
    sourceCitation: "Sources: amazon.com",
    sources: [sourceCell],
    fromTable: { blockId: "t-1", x: "co", y: ["rev"] },
  };

  it("makes a chart block that carries its source line, its sources and its table, as Moe's", () => {
    const block = _buildCanvasBlockFromSpawnEventForTests(chartEvent(content));
    expect(block).toMatchObject({ type: "chart", width: 480, height: 320 });
    expect(block!.data).toEqual({
      type: "chart",
      kind: "bar",
      title: "Revenue",
      series: content.series,
      yAxisLabel: "USD",
      sourceCitation: "Sources: amazon.com",
      sources: [sourceCell],
      fromTable: { blockId: "t-1", x: "co", y: ["rev"] },
      sessionId: "run-1",
      sourceMessageSequenceNum: 4,
    });
    expect(blockMadeByMoe(block!)).toBe(true);
  });

  it("refuses a chart with no kind it knows or no points", () => {
    expect(
      _buildCanvasBlockFromSpawnEventForTests(chartEvent({ ...content, kind: "radar" }))
    ).toBeNull();
    expect(
      _buildCanvasBlockFromSpawnEventForTests(chartEvent({ ...content, series: [] }))
    ).toBeNull();
    expect(
      _buildCanvasBlockFromSpawnEventForTests(
        chartEvent({ ...content, series: [{ name: "x", values: [{ x: "a", y: "not a number" }] }] })
      )
    ).toBeNull();
  });
});
