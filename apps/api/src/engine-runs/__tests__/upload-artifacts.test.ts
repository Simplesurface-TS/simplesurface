// upload-artifacts.ts unit tests — real temp-dir filesystem, fake uploadFile (no real GCS call).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uploadRunArtifacts } from "../upload-artifacts.js";

describe("uploadRunArtifacts", () => {
  let runDir: string;

  beforeEach(() => {
    runDir = mkdtempSync(join(tmpdir(), "upload-artifacts-test-"));
  });

  afterEach(() => {
    rmSync(runDir, { recursive: true, force: true });
  });

  it("returns null and never calls uploadFile when no bucket is configured", async () => {
    writeFileSync(join(runDir, "results.json"), "{}");
    const uploadFile = vi.fn();
    const result = await uploadRunArtifacts(runDir, "run-1", { bucketName: undefined, uploadFile });
    expect(result).toBeNull();
    expect(uploadFile).not.toHaveBeenCalled();
  });

  it("uploads every file under runDir, nested folders included, with forward-slash object names", async () => {
    writeFileSync(join(runDir, "results.json"), '{"fields":[]}');
    writeFileSync(join(runDir, "events.jsonl"), '{"kind":"go"}\n');
    mkdirSync(join(runDir, "pages"));
    writeFileSync(join(runDir, "pages", "index.json"), "[]");

    const uploaded: { destPath: string; text: string }[] = [];
    const uploadFile = vi.fn(async (_bucket: string, destPath: string, buffer: Buffer) => {
      uploaded.push({ destPath, text: buffer.toString("utf8") });
    });

    const result = await uploadRunArtifacts(runDir, "run-abc", {
      bucketName: "my-bucket",
      uploadFile,
    });

    expect(result).toBe("gs://my-bucket/engine-runs/run-abc/");
    const destPaths = uploaded.map((u) => u.destPath).sort();
    expect(destPaths).toEqual([
      "engine-runs/run-abc/events.jsonl",
      "engine-runs/run-abc/pages/index.json",
      "engine-runs/run-abc/results.json",
    ]);
    expect(destPaths.every((p) => !p.includes("\\"))).toBe(true);
    expect(uploaded.find((u) => u.destPath.endsWith("results.json"))?.text).toBe('{"fields":[]}');
  });

  it("returns null (after logging) rather than throwing when uploadFile rejects", async () => {
    writeFileSync(join(runDir, "results.json"), "{}");
    const uploadFile = vi.fn(async () => {
      throw new Error("simulated GCS failure");
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await uploadRunArtifacts(runDir, "run-1", {
      bucketName: "my-bucket",
      uploadFile,
    });
    expect(result).toBeNull();
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});
