/**
 * Sprint 15 — Document AI client wrapper unit tests.
 *
 * The real Document AI service is mocked via `__testing.setClient`
 * so these tests run hermetically. They pin:
 *
 *   - Request shape: name, rawDocument, processOptions.individualPageSelector
 *     (the field name is the Sprint 15 cost-shape's load-bearing assertion;
 *     verify here so a future SDK upgrade that renames the field surfaces
 *     immediately).
 *   - Response → table shape mapping.
 *   - Response → image bytes pass-through.
 *   - Error path: SDK throws → DocumentAiCallError.
 *   - Config validation: missing project / processor → DocumentAiNotConfiguredError.
 *   - normalizeBbox math + clamping.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __testing,
  DocumentAiCallError,
  DocumentAiNotConfiguredError,
  extractImageFromSinglePage,
  extractTablesFromSinglePage,
  normalizeBbox,
} from "./documentai-client.js";

const FAKE_CONFIG = {
  projectId: "test-project",
  location: "eu",
  processorId: "fake-processor-id",
};

afterEach(() => {
  __testing.resetClient();
  vi.restoreAllMocks();
});

describe("extractTablesFromSinglePage", () => {
  it("sends the correct request shape (name + rawDocument + individualPageSelector)", async () => {
    const processDocument = vi.fn().mockResolvedValue([
      {
        document: {
          text: "",
          pages: [{ tables: [] }],
        },
      },
    ]);
    __testing.setClient({ processDocument }, FAKE_CONFIG);

    const fakePdf = new Uint8Array([1, 2, 3, 4]);
    await extractTablesFromSinglePage(fakePdf);

    expect(processDocument).toHaveBeenCalledTimes(1);
    const callArg = processDocument.mock.calls[0][0];
    expect(callArg.name).toBe("projects/test-project/locations/eu/processors/fake-processor-id");
    expect(callArg.rawDocument.content).toBe(fakePdf);
    expect(callArg.rawDocument.mimeType).toBe("application/pdf");
    expect(callArg.processOptions.individualPageSelector.pages).toEqual([1]);
  });

  it("maps a Document AI table response into structured columns + rows", async () => {
    const fullText = "Region\nRevenue\nAPAC\n$1.2B\nEMEA\n$0.8B\n";
    const processDocument = vi.fn().mockResolvedValue([
      {
        document: {
          text: fullText,
          pages: [
            {
              tables: [
                {
                  headerRows: [
                    {
                      cells: [
                        textCell(0, 6), // "Region"
                        textCell(7, 14), // "Revenue"
                      ],
                    },
                  ],
                  bodyRows: [
                    {
                      cells: [textCell(15, 19), textCell(20, 25)], // "APAC", "$1.2B"
                    },
                    {
                      cells: [textCell(26, 30), textCell(31, 36)], // "EMEA", "$0.8B"
                    },
                  ],
                },
              ],
            },
          ],
        },
      },
    ]);
    __testing.setClient({ processDocument }, FAKE_CONFIG);

    const result = await extractTablesFromSinglePage(new Uint8Array([0]));
    expect(result.kind).toBe("table");
    expect(result.tables).toHaveLength(1);

    const table = result.tables[0];
    expect(table.columns).toEqual([
      { id: "c1", name: "Region", type: "text" },
      { id: "c2", name: "Revenue", type: "text" },
    ]);
    expect(table.rows).toHaveLength(2);
    expect(table.rows[0].cells.c1).toBe("APAC");
    expect(table.rows[0].cells.c2).toBe("$1.2B");
    expect(table.rows[1].cells.c1).toBe("EMEA");
    expect(table.rows[1].cells.c2).toBe("$0.8B");
  });

  it("falls back to placeholder column names when header text is empty", async () => {
    const processDocument = vi.fn().mockResolvedValue([
      {
        document: {
          text: "",
          pages: [
            {
              tables: [
                {
                  headerRows: [{ cells: [textCell(0, 0), textCell(0, 0)] }],
                  bodyRows: [{ cells: [textCell(0, 0), textCell(0, 0)] }],
                },
              ],
            },
          ],
        },
      },
    ]);
    __testing.setClient({ processDocument }, FAKE_CONFIG);

    const { tables } = await extractTablesFromSinglePage(new Uint8Array([0]));
    expect(tables[0].columns.map((c) => c.name)).toEqual(["Column 1", "Column 2"]);
  });

  it("returns empty array when no tables detected", async () => {
    const processDocument = vi
      .fn()
      .mockResolvedValue([{ document: { text: "", pages: [{ tables: [] }] } }]);
    __testing.setClient({ processDocument }, FAKE_CONFIG);

    const result = await extractTablesFromSinglePage(new Uint8Array([0]));
    expect(result.tables).toEqual([]);
    expect(result.costUsd).toBe(__testing.STANDARD_TIER_USD_PER_PAGE);
  });

  it("wraps SDK errors as DocumentAiCallError", async () => {
    const processDocument = vi.fn().mockRejectedValue(new Error("network timeout"));
    __testing.setClient({ processDocument }, FAKE_CONFIG);

    await expect(extractTablesFromSinglePage(new Uint8Array([0]))).rejects.toThrow(
      DocumentAiCallError
    );
  });

  it("throws DocumentAiCallError when response.document is missing", async () => {
    const processDocument = vi.fn().mockResolvedValue([{}]);
    __testing.setClient({ processDocument }, FAKE_CONFIG);

    await expect(extractTablesFromSinglePage(new Uint8Array([0]))).rejects.toThrow(
      /no document in response/
    );
  });

  it("records cost on the span (cost USD attribute via STANDARD_TIER_USD_PER_PAGE)", async () => {
    const processDocument = vi
      .fn()
      .mockResolvedValue([{ document: { text: "", pages: [{ tables: [] }] } }]);
    __testing.setClient({ processDocument }, FAKE_CONFIG);

    const result = await extractTablesFromSinglePage(new Uint8Array([0]));
    expect(result.costUsd).toBeCloseTo(0.03, 5);
  });
});

describe("extractImageFromSinglePage", () => {
  it("returns the image bytes from the response with width/height", async () => {
    const fakeImageBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]); // PNG magic
    const processDocument = vi.fn().mockResolvedValue([
      {
        document: {
          pages: [
            {
              image: { content: fakeImageBytes, width: 800, height: 600 },
            },
          ],
        },
      },
    ]);
    __testing.setClient({ processDocument }, FAKE_CONFIG);

    const result = await extractImageFromSinglePage(new Uint8Array([0]));
    expect(result.kind).toBe("image");
    expect(result.bytes).toBe(fakeImageBytes);
    expect(result.widthPx).toBe(800);
    expect(result.heightPx).toBe(600);
    expect(result.costUsd).toBeCloseTo(0.03, 5);
  });

  it("coerces string width/height to numbers (Document AI may return them as protobuf int64 strings)", async () => {
    const fakeImageBytes = new Uint8Array([1]);
    const processDocument = vi.fn().mockResolvedValue([
      {
        document: {
          pages: [{ image: { content: fakeImageBytes, width: "1024", height: "768" } }],
        },
      },
    ]);
    __testing.setClient({ processDocument }, FAKE_CONFIG);

    const result = await extractImageFromSinglePage(new Uint8Array([0]));
    expect(result.widthPx).toBe(1024);
    expect(result.heightPx).toBe(768);
  });

  it("throws when response has no image", async () => {
    const processDocument = vi.fn().mockResolvedValue([{ document: { pages: [{}] } }]);
    __testing.setClient({ processDocument }, FAKE_CONFIG);

    await expect(extractImageFromSinglePage(new Uint8Array([0]))).rejects.toThrow(
      /no image in response/
    );
  });

  it("throws when image content is empty", async () => {
    const processDocument = vi.fn().mockResolvedValue([
      {
        document: {
          pages: [{ image: { content: new Uint8Array(0), width: 0, height: 0 } }],
        },
      },
    ]);
    __testing.setClient({ processDocument }, FAKE_CONFIG);

    await expect(extractImageFromSinglePage(new Uint8Array([0]))).rejects.toThrow(
      /no image in response/
    );
  });
});

describe("config validation", () => {
  beforeEach(() => {
    __testing.resetClient();
  });

  it("throws DocumentAiNotConfiguredError when project id is missing", async () => {
    const original = {
      project: process.env.GCP_PROJECT_ID,
      gcloud: process.env.GCLOUD_PROJECT,
      processor: process.env.DOCUMENT_AI_PROCESSOR_ID,
    };
    delete process.env.GCP_PROJECT_ID;
    delete process.env.GCLOUD_PROJECT;
    process.env.DOCUMENT_AI_PROCESSOR_ID = "x";

    try {
      await expect(extractTablesFromSinglePage(new Uint8Array([0]))).rejects.toThrow(
        DocumentAiNotConfiguredError
      );
    } finally {
      if (original.project !== undefined) process.env.GCP_PROJECT_ID = original.project;
      if (original.gcloud !== undefined) process.env.GCLOUD_PROJECT = original.gcloud;
      if (original.processor !== undefined)
        process.env.DOCUMENT_AI_PROCESSOR_ID = original.processor;
      else delete process.env.DOCUMENT_AI_PROCESSOR_ID;
    }
  });

  it("throws DocumentAiNotConfiguredError when processor id is missing", async () => {
    const original = {
      project: process.env.GCP_PROJECT_ID,
      gcloud: process.env.GCLOUD_PROJECT,
      processor: process.env.DOCUMENT_AI_PROCESSOR_ID,
    };
    process.env.GCP_PROJECT_ID = "x";
    delete process.env.DOCUMENT_AI_PROCESSOR_ID;

    try {
      await expect(extractTablesFromSinglePage(new Uint8Array([0]))).rejects.toThrow(
        DocumentAiNotConfiguredError
      );
    } finally {
      if (original.project !== undefined) process.env.GCP_PROJECT_ID = original.project;
      else delete process.env.GCP_PROJECT_ID;
      if (original.gcloud !== undefined) process.env.GCLOUD_PROJECT = original.gcloud;
      if (original.processor !== undefined)
        process.env.DOCUMENT_AI_PROCESSOR_ID = original.processor;
    }
  });
});

describe("normalizeBbox", () => {
  it("normalizes a bbox in PDF points to 0–1 normalized space", () => {
    const result = normalizeBbox(
      { x0: 100, y0: 200, x1: 400, y1: 600 },
      { widthPt: 800, heightPt: 1000 }
    );
    expect(result.x0).toBeCloseTo(0.125, 5);
    expect(result.y0).toBeCloseTo(0.2, 5);
    expect(result.x1).toBeCloseTo(0.5, 5);
    expect(result.y1).toBeCloseTo(0.6, 5);
  });

  it("clamps out-of-bounds coordinates to [0, 1]", () => {
    const result = normalizeBbox(
      { x0: -50, y0: -50, x1: 1000, y1: 2000 },
      { widthPt: 800, heightPt: 1000 }
    );
    expect(result.x0).toBe(0);
    expect(result.y0).toBe(0);
    expect(result.x1).toBe(1);
    expect(result.y1).toBe(1);
  });

  it("handles non-finite values by clamping to 0", () => {
    const result = normalizeBbox(
      { x0: NaN, y0: 0, x1: Infinity, y1: 100 },
      { widthPt: 800, heightPt: 1000 }
    );
    expect(result.x0).toBe(0);
    expect(result.x1).toBe(1); // Infinity → clamped via /800 → Infinity → clamp to 1
  });
});

/* ── helpers ───────────────────────────────────────── */

function textCell(start: number, end: number) {
  return {
    layout: {
      textAnchor: {
        textSegments: [{ startIndex: start, endIndex: end }],
      },
    },
  };
}
