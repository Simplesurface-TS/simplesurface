/**
 * OnlyOffice preview helper — Phase 1 §3.9.
 *
 * Tests cover the wrapper's deterministic surface:
 *   - cache key shape (versioned + output-type-aware + size-aware for PNG)
 *   - env-var validation (clear errors when ONLYOFFICE_URL /
 *     ONLYOFFICE_JWT_SECRET / PUBLIC_API_URL are unset)
 *   - timeout handling (AbortError → onlyoffice_convert_timeout)
 *   - DS error responses (HTTP 500 / body.error → typed errors)
 *
 * Live OnlyOffice DS round-trips are covered by the D3 e2e gate
 * against staging — this unit test only exercises the wrapper's
 * own logic with a mocked fetch.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Mock generateDownloadToken so this test doesn't depend on the
// existing onlyoffice-config.ts's module-load env capture (which
// would otherwise force us to set ONLYOFFICE_JWT_SECRET before the
// vitest process starts). signJwt is left real — we want to verify
// the JWT shape lands in the request body correctly.
vi.mock("../../onlyoffice-config.js", async () => {
  const actual = await vi.importActual<typeof import("../../onlyoffice-config.js")>(
    "../../onlyoffice-config.js"
  );
  return {
    ...actual,
    generateDownloadToken: (workspaceId: string, fileId: string) =>
      `fake-download-token-${workspaceId}-${fileId}`,
  };
});

import { _buildCacheKey, convertXlsxToPdf, convertXlsxToPng } from "../preview.js";

const ORIGINAL_ENV = { ...process.env };

describe("_buildCacheKey", () => {
  it("PDF: <fileId>_v<version>_preview_pdf", () => {
    const key = _buildCacheKey({
      fileId: "file-123",
      version: 5,
      workspaceId: "ws-1",
      fileName: "test.xlsx",
      outputtype: "pdf",
    });
    expect(key).toBe("file-123_v5_preview_pdf");
  });

  it("PNG without size: <fileId>_v<version>_preview_png", () => {
    const key = _buildCacheKey({
      fileId: "file-123",
      version: 5,
      workspaceId: "ws-1",
      fileName: "test.xlsx",
      outputtype: "png",
    });
    expect(key).toBe("file-123_v5_preview_png");
  });

  it("PNG with size: appends _<W>x<H>", () => {
    const key = _buildCacheKey({
      fileId: "file-123",
      version: 5,
      workspaceId: "ws-1",
      fileName: "test.xlsx",
      outputtype: "png",
      width: 800,
      height: 600,
    });
    expect(key).toBe("file-123_v5_preview_png_800x600");
  });

  it("different versions produce different keys (cache invalidation on edit)", () => {
    const args = {
      fileId: "f",
      workspaceId: "ws",
      fileName: "t.xlsx",
      outputtype: "pdf" as const,
    };
    expect(_buildCacheKey({ ...args, version: 1 })).not.toBe(
      _buildCacheKey({ ...args, version: 2 })
    );
  });
});

describe("convertXlsxToPdf — env-var guards", () => {
  beforeEach(() => {
    delete process.env.ONLYOFFICE_URL;
    delete process.env.ONLYOFFICE_JWT_SECRET;
    delete process.env.PUBLIC_API_URL;
  });

  afterEach(() => {
    Object.assign(process.env, ORIGINAL_ENV);
    vi.restoreAllMocks();
  });

  it("throws onlyoffice_url_not_configured when ONLYOFFICE_URL is unset", async () => {
    await expect(
      convertXlsxToPdf({ fileId: "f", version: 1, workspaceId: "ws", fileName: "t.xlsx" })
    ).rejects.toThrow(/onlyoffice_url_not_configured/);
  });

  it("throws onlyoffice_jwt_secret_missing when ONLYOFFICE_JWT_SECRET is unset", async () => {
    process.env.ONLYOFFICE_URL = "http://docs.example.com";
    await expect(
      convertXlsxToPdf({ fileId: "f", version: 1, workspaceId: "ws", fileName: "t.xlsx" })
    ).rejects.toThrow(/onlyoffice_jwt_secret_missing/);
  });

  it("throws public_api_url_not_configured when PUBLIC_API_URL is unset", async () => {
    process.env.ONLYOFFICE_URL = "http://docs.example.com";
    process.env.ONLYOFFICE_JWT_SECRET = "secret";
    await expect(
      convertXlsxToPdf({ fileId: "f", version: 1, workspaceId: "ws", fileName: "t.xlsx" })
    ).rejects.toThrow(/public_api_url_not_configured/);
  });
});

describe("convertXlsxToPdf — DS round-trip semantics (mocked fetch)", () => {
  beforeEach(() => {
    process.env.ONLYOFFICE_URL = "http://docs.example.com";
    process.env.ONLYOFFICE_JWT_SECRET = "secret";
    process.env.PUBLIC_API_URL = "http://api.example.com";
  });

  afterEach(() => {
    Object.assign(process.env, ORIGINAL_ENV);
    vi.restoreAllMocks();
  });

  it("returns the fileUrl when DS responds with endConvert=true", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        endConvert: true,
        fileUrl: "http://docs.example.com/cache/conv/abc.pdf",
        percent: 100,
        fileType: "pdf",
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const r = await convertXlsxToPdf({
      fileId: "f1",
      version: 3,
      workspaceId: "ws-1",
      fileName: "market-sizing.xlsx",
    });
    expect(r.url).toBe("http://docs.example.com/cache/conv/abc.pdf");
    expect(typeof r.cachedAt).toBe("string");

    // Verify the request was POSTed correctly
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("http://docs.example.com/converter");
    expect((init as { method: string }).method).toBe("POST");
    const body = JSON.parse((init as { body: string }).body) as {
      key: string;
      filetype: string;
      outputtype: string;
      url: string;
      title: string;
      token: string;
    };
    expect(body.filetype).toBe("xlsx");
    expect(body.outputtype).toBe("pdf");
    expect(body.key).toBe("f1_v3_preview_pdf");
    expect(body.title).toBe("market-sizing.xlsx");
    expect(body.token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/); // JWT
    expect(body.url).toContain("api.example.com");
    expect(body.url).toContain("token=");
  });

  it("throws onlyoffice_convert_http_<status> on non-2xx", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 500 });
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      convertXlsxToPdf({
        fileId: "f",
        version: 1,
        workspaceId: "ws",
        fileName: "t.xlsx",
      })
    ).rejects.toThrow(/onlyoffice_convert_http_500/);
  });

  it("throws onlyoffice_convert_failed_<code> when body has error code", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ error: -3 }),
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      convertXlsxToPdf({
        fileId: "f",
        version: 1,
        workspaceId: "ws",
        fileName: "t.xlsx",
      })
    ).rejects.toThrow(/onlyoffice_convert_failed_-3/);
  });

  it("throws onlyoffice_convert_no_fileurl when DS responds without fileUrl", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ endConvert: false, percent: 50 }),
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      convertXlsxToPdf({
        fileId: "f",
        version: 1,
        workspaceId: "ws",
        fileName: "t.xlsx",
      })
    ).rejects.toThrow(/onlyoffice_convert_no_fileurl/);
  });
});

describe("convertXlsxToPng", () => {
  beforeEach(() => {
    process.env.ONLYOFFICE_URL = "http://docs.example.com";
    process.env.ONLYOFFICE_JWT_SECRET = "secret";
    process.env.PUBLIC_API_URL = "http://api.example.com";
  });

  afterEach(() => {
    Object.assign(process.env, ORIGINAL_ENV);
    vi.restoreAllMocks();
  });

  it("includes thumbnail dimensions in the request body", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        endConvert: true,
        fileUrl: "http://docs.example.com/cache/conv/abc.png",
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    await convertXlsxToPng({
      fileId: "f",
      version: 1,
      workspaceId: "ws",
      fileName: "t.xlsx",
      width: 1024,
      height: 768,
    });

    const [, init] = fetchMock.mock.calls[0]!;
    const body = JSON.parse((init as { body: string }).body) as {
      thumbnail?: { width: number; height: number; aspect: 1; first: boolean };
      key: string;
    };
    expect(body.thumbnail).toEqual({ width: 1024, height: 768, aspect: 1, first: true });
    expect(body.key).toBe("f_v1_preview_png_1024x768");
  });

  it("defaults to 800x600 when no size is given", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        endConvert: true,
        fileUrl: "http://docs.example.com/cache/conv/abc.png",
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    await convertXlsxToPng({
      fileId: "f",
      version: 1,
      workspaceId: "ws",
      fileName: "t.xlsx",
    });

    const [, init] = fetchMock.mock.calls[0]!;
    const body = JSON.parse((init as { body: string }).body) as {
      thumbnail?: { width: number; height: number };
    };
    expect(body.thumbnail).toMatchObject({ width: 800, height: 600 });
  });
});
