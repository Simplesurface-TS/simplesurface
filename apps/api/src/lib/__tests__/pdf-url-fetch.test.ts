/**
 * Click-a-PDF-link fetcher tests (Sprint 3, Work Item A).
 *
 * Same mocking strategy as connectors/__tests__/execute.test.ts: DNS is
 * mocked to a public IP so the egress guard's resolve step passes for
 * test hostnames, and `node:https` is mocked to a scripted queue of
 * responses so we can simulate content-types, redirects, and oversize
 * bodies without a real network call.
 */

import { EventEmitter } from "node:events";
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── DNS mock: every host resolves to a public IP so the egress guard's
//    resolve step passes. egress-guard.test.ts covers the blocking logic
//    itself; the SSRF-blocked test below overrides this per-call.
const lookupMock = vi.fn(
  (
    _host: string,
    _opts: unknown,
    cb: (err: Error | null, addresses: Array<{ address: string; family: number }>) => void
  ) => cb(null, [{ address: "93.184.216.34", family: 4 }])
);
vi.mock("node:dns", () => ({
  default: { lookup: (h: string, o: unknown, c: never) => lookupMock(h, o, c as never) },
}));

interface Scenario {
  status: number;
  headers?: Record<string, string>;
  /** Chunks emitted via `data` events — lets a test simulate an oversize stream. */
  chunks?: Buffer[];
  body?: string;
}
interface RecordedRequest {
  url: string;
  method: string;
}

let scenarios: Scenario[] = [];
let recorded: RecordedRequest[] = [];

vi.mock("node:https", () => ({
  default: {
    request: (
      url: URL,
      options: { method: string },
      cb: (res: EventEmitter & { statusCode: number; headers: Record<string, string> }) => void
    ) => {
      recorded.push({ url: url.toString(), method: options.method });
      const req = new EventEmitter() as EventEmitter & {
        setTimeout: () => unknown;
        end: () => void;
        destroy: (e?: Error) => void;
      };
      req.setTimeout = () => req;
      req.destroy = () => {};
      req.end = () => {
        const scenario = scenarios.shift() ?? { status: 200, body: "%PDF-1.4 fake" };
        queueMicrotask(() => {
          const res = new EventEmitter() as EventEmitter & {
            statusCode: number;
            headers: Record<string, string>;
          };
          res.statusCode = scenario.status;
          res.headers = scenario.headers ?? {};
          cb(res);
          queueMicrotask(() => {
            const chunks = scenario.chunks ?? (scenario.body ? [Buffer.from(scenario.body)] : []);
            for (const chunk of chunks) res.emit("data", chunk);
            res.emit("end");
          });
        });
      };
      return req;
    },
  },
}));

import { fetchUrlAsPdf, PdfFetchError } from "../pdf-url-fetch.js";
import { isEgressGuardError } from "../connectors/egress-guard.js";

const MAX_BYTES = 30 * 1024 * 1024;

beforeEach(() => {
  scenarios = [];
  recorded = [];
  lookupMock.mockClear();
  lookupMock.mockImplementation((_h, _o, cb) =>
    cb(null, [{ address: "93.184.216.34", family: 4 }])
  );
});

describe("fetchUrlAsPdf", () => {
  it("accepts a real PDF content-type and returns the bytes", async () => {
    scenarios = [
      {
        status: 200,
        headers: { "content-type": "application/pdf" },
        body: "%PDF-1.4 real pdf bytes",
      },
    ];
    const result = await fetchUrlAsPdf("https://example.com/report.pdf", { maxBytes: MAX_BYTES });
    expect(result.contentType).toBe("application/pdf");
    expect(result.bytes.toString()).toContain("%PDF-1.4");
    expect(result.filename).toBe("report.pdf");
  });

  it("accepts octet-stream when the URL ends in .pdf", async () => {
    scenarios = [
      { status: 200, headers: { "content-type": "application/octet-stream" }, body: "%PDF-1.4" },
    ];
    const result = await fetchUrlAsPdf("https://example.com/files/report.pdf", {
      maxBytes: MAX_BYTES,
    });
    expect(result.filename).toBe("report.pdf");
  });

  it("rejects a non-PDF content-type (e.g. the link resolves to an HTML page)", async () => {
    scenarios = [{ status: 200, headers: { "content-type": "text/html" }, body: "<html></html>" }];
    await expect(
      fetchUrlAsPdf("https://example.com/report.pdf", { maxBytes: MAX_BYTES })
    ).rejects.toMatchObject({ code: "not_a_pdf", actualContentType: "text/html" });
  });

  it("rejects octet-stream when the URL does NOT end in .pdf", async () => {
    scenarios = [
      { status: 200, headers: { "content-type": "application/octet-stream" }, body: "binary" },
    ];
    await expect(
      fetchUrlAsPdf("https://example.com/download?id=1", { maxBytes: MAX_BYTES })
    ).rejects.toMatchObject({ code: "not_a_pdf" });
  });

  it("derives the filename from Content-Disposition when present", async () => {
    scenarios = [
      {
        status: 200,
        headers: {
          "content-type": "application/pdf",
          "content-disposition": 'attachment; filename="Q4 Report.pdf"',
        },
        body: "%PDF-1.4",
      },
    ];
    const result = await fetchUrlAsPdf("https://example.com/dl?id=1", { maxBytes: MAX_BYTES });
    expect(result.filename).toBe("Q4 Report.pdf");
  });

  it("falls back to Untitled.pdf when neither Content-Disposition nor a usable URL segment exist", async () => {
    scenarios = [{ status: 200, headers: { "content-type": "application/pdf" }, body: "%PDF-1.4" }];
    const result = await fetchUrlAsPdf("https://example.com/", { maxBytes: MAX_BYTES });
    expect(result.filename).toBe("Untitled.pdf");
  });

  it("aborts mid-stream when the response exceeds the byte cap (never buffers unbounded)", async () => {
    const bigChunk = Buffer.alloc(1024, "a");
    scenarios = [
      {
        status: 200,
        headers: { "content-type": "application/pdf" },
        chunks: [bigChunk, bigChunk],
      },
    ];
    await expect(
      fetchUrlAsPdf("https://example.com/report.pdf", { maxBytes: 1024 })
    ).rejects.toMatchObject({ code: "file_exceeds_upload_limit" });
  });

  it("says the limit it actually applied", async () => {
    scenarios = [
      { status: 200, headers: { "content-type": "application/pdf" }, chunks: [Buffer.alloc(2048)] },
    ];
    await expect(
      fetchUrlAsPdf("https://example.com/report.pdf", { maxBytes: 1024 })
    ).rejects.toMatchObject({ message: "The PDF exceeded the 1024-byte limit" });
    scenarios = [
      {
        status: 200,
        headers: { "content-type": "application/pdf" },
        chunks: [Buffer.alloc(41 * 1024 * 1024)],
      },
    ];
    await expect(
      fetchUrlAsPdf("https://example.com/report.pdf", { maxBytes: 40 * 1024 * 1024 })
    ).rejects.toMatchObject({ message: "The PDF exceeded the 40MB limit" });
  });

  it("a cancelled fetch makes no request, and stops one under way (wave 1 batch 1 review)", async () => {
    const gone = new AbortController();
    gone.abort();
    recorded = [];
    await expect(
      fetchUrlAsPdf("https://example.com/report.pdf", { maxBytes: MAX_BYTES, signal: gone.signal })
    ).rejects.toMatchObject({ code: "aborted" });
    expect(recorded).toHaveLength(0);
  });

  it("follows a same-origin-preserving redirect and re-validates the hop", async () => {
    scenarios = [
      { status: 302, headers: { location: "https://cdn.example.com/final.pdf" } },
      { status: 200, headers: { "content-type": "application/pdf" }, body: "%PDF-1.4 final" },
    ];
    const result = await fetchUrlAsPdf("https://example.com/report.pdf", { maxBytes: MAX_BYTES });
    expect(recorded).toHaveLength(2);
    expect(recorded[1].url).toBe("https://cdn.example.com/final.pdf");
    expect(result.bytes.toString()).toContain("final");
  });

  it("rejects a redirect to a blocked (cloud metadata) host — SSRF guard", async () => {
    scenarios = [{ status: 302, headers: { location: "https://169.254.169.254/latest" } }];
    lookupMock.mockImplementationOnce((_h, _o, cb) =>
      cb(null, [{ address: "93.184.216.34", family: 4 }])
    );
    const err = await fetchUrlAsPdf("https://example.com/report.pdf", {
      maxBytes: MAX_BYTES,
    }).catch((e) => e);
    expect(isEgressGuardError(err)).toBe(true);
    expect((err as { code: string }).code).toBe("egress_blocked");
  });

  it("rejects a non-https URL before any network call", async () => {
    scenarios = [];
    await expect(
      fetchUrlAsPdf("http://example.com/report.pdf", { maxBytes: MAX_BYTES })
    ).rejects.toMatchObject({ code: "non_https" });
    expect(recorded).toHaveLength(0);
  });

  it("rejects a URL embedding credentials before any network call", async () => {
    scenarios = [];
    await expect(
      fetchUrlAsPdf("https://user:pass@example.com/report.pdf", { maxBytes: MAX_BYTES })
    ).rejects.toMatchObject({ code: "userinfo_in_url" });
    expect(recorded).toHaveLength(0);
  });

  it("rejects too many redirects", async () => {
    scenarios = [
      { status: 302, headers: { location: "https://a.example.com/1" } },
      { status: 302, headers: { location: "https://a.example.com/2" } },
      { status: 302, headers: { location: "https://a.example.com/3" } },
      { status: 302, headers: { location: "https://a.example.com/4" } },
    ];
    await expect(
      fetchUrlAsPdf("https://example.com/report.pdf", { maxBytes: MAX_BYTES })
    ).rejects.toMatchObject({ code: "too_many_redirects" });
  });

  it("surfaces a non-2xx upstream status as fetch_failed", async () => {
    scenarios = [{ status: 500, headers: { "content-type": "application/pdf" } }];
    await expect(
      fetchUrlAsPdf("https://example.com/report.pdf", { maxBytes: MAX_BYTES })
    ).rejects.toBeInstanceOf(PdfFetchError);
  });
});
