/**
 * Unit tests for the GCS object-cleanup helpers.
 *
 * These pin the "delete the bytes" contract with a stubbed bucket (no
 * real GCS / network): both prefixes deleted per workspace id, per-id
 * failures isolated, 404 tolerated, and the no-GCS no-op path. The
 * env-gated no-GCS branch is covered by importing the module fresh with
 * the env unset (via vitest module isolation).
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import type { BucketLike } from "../gcs-cleanup.js";
import { deleteObjectByPath, deleteWorkspaceObjects } from "../gcs-cleanup.js";

/** A stub bucket that records the prefixes/paths it was asked to delete. */
function makeBucket(opts?: {
  failPrefixes?: Set<string>;
  failPaths?: Set<string>;
  notFoundPaths?: Set<string>;
}): { bucket: BucketLike; deletedPrefixes: string[]; deletedPaths: string[] } {
  const deletedPrefixes: string[] = [];
  const deletedPaths: string[] = [];
  const bucket: BucketLike = {
    async deleteFiles({ prefix }) {
      if (opts?.failPrefixes?.has(prefix)) {
        throw new Error(`boom ${prefix}`);
      }
      deletedPrefixes.push(prefix);
      return undefined;
    },
    file(path: string) {
      return {
        async delete() {
          if (opts?.notFoundPaths?.has(path)) {
            const err = new Error("not found") as Error & { code: number };
            err.code = 404;
            throw err;
          }
          if (opts?.failPaths?.has(path)) {
            throw new Error(`boom ${path}`);
          }
          deletedPaths.push(path);
          return undefined;
        },
      };
    },
  };
  return { bucket, deletedPrefixes, deletedPaths };
}

describe("deleteWorkspaceObjects", () => {
  afterEach(() => vi.restoreAllMocks());

  it("deletes BOTH prefixes for each workspace id", async () => {
    const { bucket, deletedPrefixes } = makeBucket();
    const res = await deleteWorkspaceObjects(["ws1", "ws2"], { bucket });

    expect(res.ok).toEqual(["ws1", "ws2"]);
    expect(res.failed).toEqual([]);
    expect(deletedPrefixes).toEqual([
      "workspaces/ws1/",
      "images/ws1/",
      "workspaces/ws2/",
      "images/ws2/",
    ]);
  });

  it("isolates a per-id failure: one bad id does not abort the others", async () => {
    // ws1's workspaces/ prefix delete fails; ws2 must still succeed.
    const { bucket, deletedPrefixes } = makeBucket({
      failPrefixes: new Set(["workspaces/ws1/"]),
    });
    const res = await deleteWorkspaceObjects(["ws1", "ws2"], { bucket });

    expect(res.ok).toEqual(["ws2"]);
    expect(res.failed).toHaveLength(1);
    expect(res.failed[0].id).toBe("ws1");
    expect(res.failed[0].error).toContain("workspaces/ws1/");
    // ws2 fully deleted; ws1 aborted at the first failing prefix.
    expect(deletedPrefixes).toEqual(["workspaces/ws2/", "images/ws2/"]);
  });

  it("never throws for a single failure (returns collected failures)", async () => {
    const { bucket } = makeBucket({ failPrefixes: new Set(["workspaces/only/"]) });
    await expect(deleteWorkspaceObjects(["only"], { bucket })).resolves.toEqual({
      ok: [],
      failed: [{ id: "only", error: expect.stringContaining("workspaces/only/") }],
    });
  });

  it("is a no-op on an empty id list", async () => {
    const { bucket, deletedPrefixes } = makeBucket();
    const res = await deleteWorkspaceObjects([], { bucket });
    expect(res).toEqual({ ok: [], failed: [] });
    expect(deletedPrefixes).toEqual([]);
  });

  it("no-ops (reports all ids ok) when GCS is not configured and no bucket injected", async () => {
    // Import the module fresh with GCS env unset so `useGCS` is false.
    const prevBucket = process.env.GCS_BUCKET_NAME;
    const prevK = process.env.K_SERVICE;
    delete process.env.GCS_BUCKET_NAME;
    delete process.env.K_SERVICE;
    vi.resetModules();
    try {
      const mod = await import("../gcs-cleanup.js");
      const res = await mod.deleteWorkspaceObjects(["ws1", "ws2"]);
      expect(res).toEqual({ ok: ["ws1", "ws2"], failed: [] });
    } finally {
      if (prevBucket !== undefined) process.env.GCS_BUCKET_NAME = prevBucket;
      if (prevK !== undefined) process.env.K_SERVICE = prevK;
      vi.resetModules();
    }
  });
});

describe("deleteObjectByPath", () => {
  it("returns 'deleted' when the object is removed", async () => {
    const { bucket, deletedPaths } = makeBucket();
    await expect(deleteObjectByPath("workspaces/ws1/a.docx", { bucket })).resolves.toBe("deleted");
    expect(deletedPaths).toEqual(["workspaces/ws1/a.docx"]);
  });

  it("tolerates a 404 → 'not_found'", async () => {
    const { bucket } = makeBucket({ notFoundPaths: new Set(["workspaces/ws1/gone.docx"]) });
    await expect(deleteObjectByPath("workspaces/ws1/gone.docx", { bucket })).resolves.toBe(
      "not_found"
    );
  });

  it("re-throws a non-404 (hard) error so callers can retry", async () => {
    const { bucket } = makeBucket({ failPaths: new Set(["workspaces/ws1/bad.docx"]) });
    await expect(deleteObjectByPath("workspaces/ws1/bad.docx", { bucket })).rejects.toThrow("boom");
  });

  it("returns 'skipped_no_gcs' when GCS is not configured and no bucket injected", async () => {
    const prevBucket = process.env.GCS_BUCKET_NAME;
    const prevK = process.env.K_SERVICE;
    delete process.env.GCS_BUCKET_NAME;
    delete process.env.K_SERVICE;
    vi.resetModules();
    try {
      const mod = await import("../gcs-cleanup.js");
      await expect(mod.deleteObjectByPath("workspaces/ws1/a.docx")).resolves.toBe("skipped_no_gcs");
    } finally {
      if (prevBucket !== undefined) process.env.GCS_BUCKET_NAME = prevBucket;
      if (prevK !== undefined) process.env.K_SERVICE = prevK;
      vi.resetModules();
    }
  });
});
