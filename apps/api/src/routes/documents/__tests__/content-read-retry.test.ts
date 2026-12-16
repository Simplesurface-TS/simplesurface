/**
 * GET /content empty-body guard — `readFullObjectWithRetry`.
 *
 * Root cause of the intermittent e2e A9/A10/A11 failures (staging run
 * 26390901600): the content endpoint served a 200 with a 0-byte body
 * for a just-uploaded PDF. The response ETag was built from
 * `getMetadata().size` and carried the TRUE 2239-byte length, but the
 * media read (`createReadStream`) delivered 0 bytes — pdf.js then
 * hard-errored with "The PDF file is empty". The endpoint trusted the
 * read and never verified it delivered the bytes the metadata
 * promised.
 *
 * These tests pin the guard: a read must deliver at least the
 * metadata-reported size, transient short/empty reads are retried, and
 * a read that never reaches full length returns null so the route can
 * surface a retryable 5xx instead of a misleading empty 200.
 *
 * The backoff schedule is injected as `[]`-of-zeros so the suite
 * doesn't sleep; production uses the real backoff default.
 */

import { beforeAll, describe, expect, it, vi } from "vitest";

beforeAll(() => {
  // The route module reads GCS_BUCKET_NAME at load; set it so the
  // import (which evaluates module-level code) succeeds.
  process.env.GCS_BUCKET_NAME = "test-bucket";
});

const FAST_BACKOFF = [0, 0, 0, 0, 0];

describe("readFullObjectWithRetry", () => {
  it("returns the buffer on the first full read (no retry)", async () => {
    const { readFullObjectWithRetry } = await import("../index.js");
    const buf = Buffer.from("hello-pdf-bytes");
    const download = vi.fn(async () => [buf] as [Buffer]);

    const result = await readFullObjectWithRetry({ download }, buf.length, FAST_BACKOFF);

    expect(result).toEqual(buf);
    expect(download).toHaveBeenCalledTimes(1);
  });

  it("retries a transient empty read and returns once the bytes arrive", async () => {
    const { readFullObjectWithRetry } = await import("../index.js");
    const full = Buffer.from("real-pdf-bytes-2239-ish");
    let call = 0;
    const download = vi.fn(async () => {
      call += 1;
      // Empty, empty, then the real bytes — mirrors the observed race.
      return [call < 3 ? Buffer.alloc(0) : full] as [Buffer];
    });

    const result = await readFullObjectWithRetry({ download }, full.length, FAST_BACKOFF);

    expect(result).toEqual(full);
    expect(download).toHaveBeenCalledTimes(3);
  });

  it("returns null when the read never reaches the expected size", async () => {
    const { readFullObjectWithRetry } = await import("../index.js");
    const download = vi.fn(async () => [Buffer.alloc(0)] as [Buffer]); // always empty

    const result = await readFullObjectWithRetry({ download }, 2239, FAST_BACKOFF);

    expect(result).toBeNull();
    expect(download).toHaveBeenCalledTimes(FAST_BACKOFF.length);
  });

  it("returns immediately for a genuinely empty object (expectedSize 0)", async () => {
    const { readFullObjectWithRetry } = await import("../index.js");
    const download = vi.fn(async () => [Buffer.alloc(0)] as [Buffer]);

    const result = await readFullObjectWithRetry({ download }, 0, FAST_BACKOFF);

    expect(result).toEqual(Buffer.alloc(0));
    expect(download).toHaveBeenCalledTimes(1);
  });

  it("survives a transient read error then succeeds on retry", async () => {
    const { readFullObjectWithRetry } = await import("../index.js");
    const full = Buffer.from("bytes");
    let call = 0;
    const download = vi.fn(async () => {
      call += 1;
      if (call === 1) throw new Error("ECONNRESET");
      return [full] as [Buffer];
    });

    const result = await readFullObjectWithRetry({ download }, full.length, FAST_BACKOFF);

    expect(result).toEqual(full);
    expect(download).toHaveBeenCalledTimes(2);
  });
});
