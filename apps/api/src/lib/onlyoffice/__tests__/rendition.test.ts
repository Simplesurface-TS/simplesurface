/**
 * Doc-sharing PDF rendition pipeline — PR A.
 *
 * The single most important assertion in this file: `renditionPath`
 * is always a GCS object path and NEVER the DS-hosted `fileUrl`
 * (rendition.ts's module doc explains why — DS is off the public
 * perimeter by design). Everything else here is secondary.
 *
 * `convertToPdf` (preview.ts) is mocked so these tests exercise only
 * rendition.ts's own logic: format branching, the fetch → GCS write
 * chain, and deterministic path construction. preview.ts's own DS
 * round-trip semantics are covered by preview.test.ts.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const DS_FILE_URL = "http://onlyoffice-internal.example.com/cache/conv/secret-abc.pdf";

const convertToPdfMock = vi.fn();
vi.mock("../preview.js", () => ({
  convertToPdf: (...args: unknown[]) => convertToPdfMock(...args),
}));

/* ── GCS mock ───────────────────────────────────────────────────── */

const gcsState = {
  uploads: [] as Array<{ path: string; mime: string; bytes: number }>,
  metadataByPath: new Map<string, { size: string }>(),
  // PR C (C1): objects the fake bucket reports as already existing —
  // exercises buildPdfRendition's existence-check short-circuit.
  existingPaths: new Set<string>(),
};

vi.mock("@google-cloud/storage", () => {
  class FakeFile {
    constructor(public path: string) {}
    async save(buffer: Buffer, opts: { metadata: { contentType: string } }) {
      gcsState.uploads.push({
        path: this.path,
        mime: opts.metadata.contentType,
        bytes: buffer.length,
      });
      gcsState.existingPaths.add(this.path);
      gcsState.metadataByPath.set(this.path, { size: String(buffer.length) });
    }
    async exists() {
      return [gcsState.existingPaths.has(this.path)];
    }
    async getMetadata() {
      const meta = gcsState.metadataByPath.get(this.path);
      if (!meta) throw new Error(`no_fake_metadata_for_${this.path}`);
      return [meta];
    }
  }
  class FakeBucket {
    file(path: string) {
      return new FakeFile(path);
    }
  }
  class Storage {
    bucket() {
      return new FakeBucket();
    }
  }
  return { Storage };
});

import { buildPdfRendition } from "../rendition.js";

const BASE_ARGS = {
  workspaceId: "ws-1",
  documentId: "doc-1",
  fileId: "file-1",
  version: 3,
  fileName: "quarterly-report.docx",
};

beforeEach(() => {
  gcsState.uploads = [];
  gcsState.metadataByPath.clear();
  gcsState.existingPaths.clear();
  convertToPdfMock.mockReset();
  vi.unstubAllGlobals();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("buildPdfRendition — docx/pptx conversion", () => {
  it("sends filetype 'docx' for a docx source", async () => {
    convertToPdfMock.mockResolvedValue({ url: DS_FILE_URL, cachedAt: new Date().toISOString() });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(Buffer.from("pdf-bytes"), { status: 200 }))
    );

    await buildPdfRendition({ ...BASE_ARGS, format: "docx", sourceStoragePath: "x" });

    expect(convertToPdfMock).toHaveBeenCalledTimes(1);
    const call = convertToPdfMock.mock.calls[0]![0] as { sourceFormat: string };
    expect(call.sourceFormat).toBe("docx");
  });

  it("sends filetype 'pptx' for a pptx source", async () => {
    convertToPdfMock.mockResolvedValue({ url: DS_FILE_URL, cachedAt: new Date().toISOString() });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(Buffer.from("pdf-bytes"), { status: 200 }))
    );

    await buildPdfRendition({
      ...BASE_ARGS,
      format: "pptx",
      fileName: "deck.pptx",
      sourceStoragePath: "x",
    });

    expect(convertToPdfMock).toHaveBeenCalledTimes(1);
    const call = convertToPdfMock.mock.calls[0]![0] as { sourceFormat: string };
    expect(call.sourceFormat).toBe("pptx");
  });

  it("the returned renditionPath is a GCS path — NEVER the DS fileUrl", async () => {
    convertToPdfMock.mockResolvedValue({ url: DS_FILE_URL, cachedAt: new Date().toISOString() });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(Buffer.from("pdf-bytes"), { status: 200 }))
    );

    const result = await buildPdfRendition({
      ...BASE_ARGS,
      format: "docx",
      sourceStoragePath: "x",
    });

    expect(result.renditionPath).not.toBe(DS_FILE_URL);
    expect(result.renditionPath).not.toContain("onlyoffice-internal");
    expect(result.renditionPath).not.toContain(DS_FILE_URL);
    expect(result.renditionPath).toBe("renditions/ws-1/doc-1/v3.pdf");
  });

  it("writes the GCS object at the expected deterministic path", async () => {
    convertToPdfMock.mockResolvedValue({ url: DS_FILE_URL, cachedAt: new Date().toISOString() });
    const bytes = Buffer.from("pdf-bytes-here");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(bytes, { status: 200 }))
    );

    const result = await buildPdfRendition({
      ...BASE_ARGS,
      workspaceId: "ws-9",
      documentId: "doc-42",
      version: 7,
      format: "pptx",
      sourceStoragePath: "x",
    });

    expect(gcsState.uploads).toHaveLength(1);
    expect(gcsState.uploads[0]!.path).toBe("renditions/ws-9/doc-42/v7.pdf");
    expect(gcsState.uploads[0]!.mime).toBe("application/pdf");
    expect(gcsState.uploads[0]!.bytes).toBe(bytes.length);
    expect(result.sizeBytes).toBe(bytes.length);
  });

  it("propagates converter errors as a distinct error (no retry)", async () => {
    convertToPdfMock.mockRejectedValue(new Error("onlyoffice_convert_failed_-3"));

    await expect(
      buildPdfRendition({ ...BASE_ARGS, format: "docx", sourceStoragePath: "x" })
    ).rejects.toThrow(/onlyoffice_convert_failed_-3/);
    expect(convertToPdfMock).toHaveBeenCalledTimes(1);
  });

  it("propagates converter timeout as a distinct error (no retry, no raised timeout)", async () => {
    convertToPdfMock.mockRejectedValue(new Error("onlyoffice_convert_timeout"));

    await expect(
      buildPdfRendition({ ...BASE_ARGS, format: "pptx", sourceStoragePath: "x" })
    ).rejects.toThrow(/onlyoffice_convert_timeout/);
    expect(convertToPdfMock).toHaveBeenCalledTimes(1);
  });

  it("throws a distinct error when the DS fileUrl fetch fails outright", async () => {
    convertToPdfMock.mockResolvedValue({ url: DS_FILE_URL, cachedAt: new Date().toISOString() });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network down");
      })
    );

    await expect(
      buildPdfRendition({ ...BASE_ARGS, format: "docx", sourceStoragePath: "x" })
    ).rejects.toThrow(/onlyoffice_rendition_fetch_failed/);
  });

  it("throws a distinct error when the DS fileUrl fetch returns non-2xx", async () => {
    convertToPdfMock.mockResolvedValue({ url: DS_FILE_URL, cachedAt: new Date().toISOString() });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("not found", { status: 404 }))
    );

    await expect(
      buildPdfRendition({ ...BASE_ARGS, format: "docx", sourceStoragePath: "x" })
    ).rejects.toThrow(/onlyoffice_rendition_fetch_http_404/);
  });
});

describe("buildPdfRendition — C1 existence-check short-circuit", () => {
  it("skips the converter entirely when the version-keyed object already exists", async () => {
    gcsState.existingPaths.add("renditions/ws-1/doc-1/v3.pdf");
    gcsState.metadataByPath.set("renditions/ws-1/doc-1/v3.pdf", { size: "2048" });

    const result = await buildPdfRendition({
      ...BASE_ARGS,
      format: "docx",
      sourceStoragePath: "x",
    });

    expect(convertToPdfMock).not.toHaveBeenCalled();
    expect(result.renditionPath).toBe("renditions/ws-1/doc-1/v3.pdf");
    expect(result.sizeBytes).toBe(2048);
  });

  it("a share publish and an in-app preview of the same version converge on one object — no duplicate upload", async () => {
    convertToPdfMock.mockResolvedValue({ url: DS_FILE_URL, cachedAt: new Date().toISOString() });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(Buffer.from("pdf-bytes"), { status: 200 }))
    );

    // First call (e.g. a share publish) — object doesn't exist yet, converts.
    const first = await buildPdfRendition({ ...BASE_ARGS, format: "docx", sourceStoragePath: "x" });
    // Second call (e.g. an in-app preview) — same workspace/doc/version.
    const second = await buildPdfRendition({
      ...BASE_ARGS,
      format: "docx",
      sourceStoragePath: "x",
    });

    expect(convertToPdfMock).toHaveBeenCalledTimes(1);
    expect(gcsState.uploads).toHaveLength(1);
    expect(second.renditionPath).toBe(first.renditionPath);
    expect(second.sizeBytes).toBe(first.sizeBytes);
  });

  it("still converts when only a DIFFERENT version's object exists", async () => {
    gcsState.existingPaths.add("renditions/ws-1/doc-1/v2.pdf");
    convertToPdfMock.mockResolvedValue({ url: DS_FILE_URL, cachedAt: new Date().toISOString() });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(Buffer.from("pdf-bytes"), { status: 200 }))
    );

    const result = await buildPdfRendition({
      ...BASE_ARGS,
      version: 3,
      format: "docx",
      sourceStoragePath: "x",
    });

    expect(convertToPdfMock).toHaveBeenCalledTimes(1);
    expect(result.renditionPath).toBe("renditions/ws-1/doc-1/v3.pdf");
  });
});

describe("buildPdfRendition — pdf passthrough", () => {
  it("performs NO conversion call for a pdf source", async () => {
    gcsState.metadataByPath.set("source/path/report.pdf", { size: "5120" });

    const result = await buildPdfRendition({
      ...BASE_ARGS,
      format: "pdf",
      sourceStoragePath: "source/path/report.pdf",
    });

    expect(convertToPdfMock).not.toHaveBeenCalled();
    expect(result.renditionPath).toBe("source/path/report.pdf");
    expect(result.sizeBytes).toBe(5120);
  });

  it("does not duplicate bytes — no GCS write for pdf passthrough", async () => {
    gcsState.metadataByPath.set("source/path/report.pdf", { size: "999" });

    await buildPdfRendition({
      ...BASE_ARGS,
      format: "pdf",
      sourceStoragePath: "source/path/report.pdf",
    });

    expect(gcsState.uploads).toHaveLength(0);
  });
});
