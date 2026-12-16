/**
 * Sprint 12.6 (D1.1) — versioned cache key.
 *
 * The OnlyOffice Document Server caches its converted DOCX→HTML
 * output keyed by `config.document.key`. Pre-12.6 we appended
 * random bytes per request, which guaranteed every re-open of an
 * unchanged doc paid the full conversion cost (10–30s).
 * Post-12.6 the key is `${fileId}_v${version}` so DS hits its
 * cache when nothing has changed; bumping documents.version on
 * save / rename produces a fresh key, flushing the cache.
 *
 * The contract this test pins down:
 *   - Same (fileId, version) → same key (cache hit on re-open).
 *   - Different version with same fileId → different key (cache
 *     invalidation on save).
 *   - Different fileId → different key.
 *   - Omitting `version` (legacy / test paths) falls back to
 *     random-suffix behavior — different keys across calls.
 */

import { beforeAll, describe, expect, it } from "vitest";

beforeAll(() => {
  // buildEditorConfig short-circuits unless these are set; we pin
  // dummy values so the function reaches the cache-key derivation.
  process.env.ONLYOFFICE_ENABLED = "1";
  process.env.ONLYOFFICE_URL = "https://docs.example.com";
  process.env.ONLYOFFICE_JWT_SECRET = "test-secret-12.6-cache-key";
});

const COMMON = {
  workspaceId: "00000000-0000-0000-0000-000000000001",
  fileName: "Test.docx",
  fileType: "docx",
  downloadUrl: "https://api.example.com/dl",
  userId: "00000000-0000-0000-0000-000000000002",
};

interface OOConfig {
  document: { key: string };
}

async function makeKey(opts: { fileId: string; version?: number }): Promise<string> {
  // Lazy import so beforeAll's env writes are observed.
  const { buildEditorConfig } = await import("../onlyoffice-config.js");
  const cfg = buildEditorConfig({ ...COMMON, ...opts });
  return (cfg.config as unknown as OOConfig).document.key;
}

describe("buildEditorConfig — D1.1 versioned cache key", () => {
  it("produces the same key for the same (fileId, version) — DS cache hits", async () => {
    const fileId = "11111111-1111-1111-1111-111111111111";
    const a = await makeKey({ fileId, version: 7 });
    const b = await makeKey({ fileId, version: 7 });
    expect(a).toBe(b);
    // Format check: matches `${fileId}_v${version}` (Sprint 12.6).
    expect(a).toBe(`${fileId}_v7`);
  });

  it("produces different keys when version bumps — DS cache invalidates", async () => {
    const fileId = "22222222-2222-2222-2222-222222222222";
    const before = await makeKey({ fileId, version: 3 });
    const after = await makeKey({ fileId, version: 4 });
    expect(before).not.toBe(after);
    expect(after).toBe(`${fileId}_v4`);
  });

  it("produces different keys for different files at the same version", async () => {
    const a = await makeKey({
      fileId: "33333333-3333-3333-3333-333333333333",
      version: 1,
    });
    const b = await makeKey({
      fileId: "44444444-4444-4444-4444-444444444444",
      version: 1,
    });
    expect(a).not.toBe(b);
  });

  it("falls back to random-suffix when version is omitted (legacy path)", async () => {
    const fileId = "55555555-5555-5555-5555-555555555555";
    const a = await makeKey({ fileId });
    const b = await makeKey({ fileId });
    // Legacy callers get a fresh random suffix per call — different
    // keys, no cache benefit, but also no key collision risk for
    // unit tests / spawners that don't yet pass version.
    expect(a).not.toBe(b);
    expect(a).toMatch(new RegExp(`^${fileId}_[0-9a-f]{16}$`));
  });
});

describe("buildEditorConfig — TR-7 opening zoom", () => {
  async function zoomFor(fileType: string): Promise<unknown> {
    const { buildEditorConfig } = await import("../onlyoffice-config.js");
    const cfg = buildEditorConfig({
      ...COMMON,
      fileType,
      fileName: `Test.${fileType}`,
      fileId: "33333333-3333-3333-3333-333333333333",
      version: 1,
    });
    const editorConfig = (cfg.config as { editorConfig: { customization: { zoom?: unknown } } })
      .editorConfig;
    return editorConfig.customization.zoom;
  }

  it("fits presentations to the panel and opens Word and Excel at 100%", async () => {
    expect(await zoomFor("pptx")).toBe(-1);
    expect(await zoomFor("docx")).toBe(100);
    expect(await zoomFor("xlsx")).toBe(100);
  });
});

describe("buildEditorConfig — editor plugins", () => {
  it("disables OnlyOffice's own AI plugin while the Blitz bridge still autostarts", async () => {
    const { buildEditorConfig } = await import("../onlyoffice-config.js");
    const cfg = buildEditorConfig({
      ...COMMON,
      fileId: "44444444-4444-4444-4444-444444444444",
      version: 1,
    });
    const editorConfig = (
      cfg.config as {
        editorConfig: {
          customization: { plugins?: unknown };
          plugins: { autostart: string[]; disable: string[]; pluginsData: string[] };
        };
      }
    ).editorConfig;
    expect(editorConfig.plugins.disable).toContain("asc.{9DC93CDB-B576-4F0C-B55E-FCC9C48DD007}");
    expect(editorConfig.plugins.autostart).toEqual(["asc.blitz-bridge-v1-0000-0000-000000000001"]);
    expect(editorConfig.plugins.pluginsData).toHaveLength(1);
    expect(editorConfig.customization.plugins).toBe(true);
  });
});

describe("walk 5 Nov b — an editing session opened before Moe's change", () => {
  it("reads the version a session opened the file at from its key", async () => {
    const { onlyOfficeKeyVersion } = await import("../onlyoffice-config.js");
    expect(onlyOfficeKeyVersion("f1_v3", "f1")).toBe(3);
    expect(onlyOfficeKeyVersion("f1_v12", "f1")).toBe(12);
    // Another file's key, the legacy random suffix, junk after the number: no version.
    expect(onlyOfficeKeyVersion("f10_v3", "f1")).toBeNull();
    expect(onlyOfficeKeyVersion("f1_9a8b7c6d", "f1")).toBeNull();
    expect(onlyOfficeKeyVersion("f1_v3x", "f1")).toBeNull();
    expect(onlyOfficeKeyVersion("f1_v3", "")).toBeNull();
  });

  it("a session keyed below the version Moe's change left the file at is stale; on or after it, not", async () => {
    const { staleAfterReplace } = await import("../onlyoffice-config.js");
    const doc = { fileId: "f1", replacedVersion: 5 };
    expect(staleAfterReplace(doc, "f1_v3")).toBe(true);
    expect(staleAfterReplace(doc, "f1_v4")).toBe(true);
    expect(staleAfterReplace(doc, "f1_v5")).toBe(false);
    expect(staleAfterReplace(doc, "f1_v6")).toBe(false);
    // No version to tell from: kept aside (never lost, never over Moe's change).
    expect(staleAfterReplace(doc, "f1_9a8b7c6d")).toBe(true);
    expect(staleAfterReplace(doc, null)).toBe(true);
    // A file Moe never changed: every session saves as before.
    expect(staleAfterReplace({ fileId: "f1", replacedVersion: null }, "f1_v1")).toBe(false);
    expect(staleAfterReplace({ fileId: "f1" }, null)).toBe(false);
  });
});
