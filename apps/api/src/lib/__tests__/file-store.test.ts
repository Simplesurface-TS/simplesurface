import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fileStoreIsLocal, getFile, localPathFor, putFile } from "../file-store.js";

describe("file-store — local folder (local dev)", () => {
  const saved = { ...process.env };
  let dir = "";

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "file-store-"));
    delete process.env.GCS_BUCKET_NAME;
    delete process.env.K_SERVICE;
    process.env.LOCAL_FILE_STORE_DIR = dir;
  });
  afterEach(async () => {
    process.env = { ...saved };
    await rm(dir, { recursive: true, force: true });
  });

  it("stores and reads back a whole file", async () => {
    expect(fileStoreIsLocal()).toBe(true);
    await putFile("workspaces/w1/123-report.pdf", Buffer.from("%PDF-1.7 bytes"), "application/pdf");
    expect((await getFile("workspaces/w1/123-report.pdf"))?.toString()).toBe("%PDF-1.7 bytes");
  });

  it("returns null for a file that isn't stored", async () => {
    expect(await getFile("workspaces/w1/nothing.pdf")).toBeNull();
  });

  it("never reads or writes outside its folder", async () => {
    expect(localPathFor("../escape.txt")).toBeNull();
    expect(localPathFor("workspaces/w1/../../../escape.txt")).toBeNull();
    await expect(putFile("../escape.txt", Buffer.from("x"), "text/plain")).rejects.toThrow();
    expect(await getFile("../escape.txt")).toBeNull();
  });

  it("is never local on Cloud Run", () => {
    process.env.K_SERVICE = "blitz-api";
    expect(fileStoreIsLocal()).toBe(false);
    delete process.env.K_SERVICE;
    process.env.GCS_BUCKET_NAME = "bucket";
    expect(fileStoreIsLocal()).toBe(false);
  });
});
