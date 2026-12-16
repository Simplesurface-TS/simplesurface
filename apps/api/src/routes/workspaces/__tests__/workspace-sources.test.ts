/**
 * Workspace sources — Sprint 16 §3.11 + Sources Phase 1 + Phase 1.5.
 *
 * Unit-tests the public response formatter `formatSourceForApi`. The
 * route handler's auth + RLS + 404 paths are integration-tested by
 * the D3 e2e gate against staging — the existing repo precedent
 * (Sprint 5 sources.test.ts comment) defers route-level Fastify-
 * inject testing to integration.
 *
 * What this test guards:
 *   - snake_case ↔ camelCase rename of every field
 *   - ISO-string timestamps (Date → string)
 *   - reference jsonb passes through unchanged for each of the 4
 *     source types (pdf_region, web_url, user_input, extracted_table)
 *   - Phase 1: `saved_at` serializes correctly (Date → ISO, null → null)
 *   - Phase 1.5: `body_text` passes through verbatim (string or null)
 */

import { describe, expect, it } from "vitest";

import { createByUrlBodySchema, formatSourceForApi } from "../workspace-sources.js";

const FIXED_DATE_A = new Date("2026-04-15T10:30:00.000Z");
const FIXED_DATE_B = new Date("2026-04-20T14:45:00.000Z");
const FIXED_DATE_C = new Date("2026-05-19T09:00:00.000Z");

describe("formatSourceForApi", () => {
  it("renames camelCase DB fields to snake_case API fields", () => {
    const r = formatSourceForApi({
      id: "01234567-89ab-cdef-0123-456789abcdef",
      workspaceId: "00000000-0000-0000-0000-000000000001",
      type: "user_input",
      reference: { note: "manual override" },
      title: "Analyst override",
      contentHash: "deadbeef",
      retrievedAt: FIXED_DATE_A,
      createdAt: FIXED_DATE_B,
      savedAt: null,
      bodyText: null,
      bodyTextFetchedAt: null,
      publishedAt: null,
      qualityTier: "standard",
    });
    expect(r).toEqual({
      id: "01234567-89ab-cdef-0123-456789abcdef",
      workspace_id: "00000000-0000-0000-0000-000000000001",
      type: "user_input",
      reference: { note: "manual override" },
      title: "Analyst override",
      content_hash: "deadbeef",
      retrieved_at: "2026-04-15T10:30:00.000Z",
      created_at: "2026-04-20T14:45:00.000Z",
      saved_at: null,
      body_text: null,
      body_text_fetched_at: null,
      published_at: null,
      quality_tier: "standard",
    });
  });

  it("serializes timestamps to ISO strings", () => {
    const r = formatSourceForApi({
      id: "id",
      workspaceId: "ws",
      type: "user_input",
      reference: {},
      title: null,
      contentHash: null,
      retrievedAt: FIXED_DATE_A,
      createdAt: FIXED_DATE_B,
      savedAt: null,
      bodyText: null,
      bodyTextFetchedAt: null,
      publishedAt: null,
      qualityTier: "standard",
    });
    expect(r.retrieved_at).toBe("2026-04-15T10:30:00.000Z");
    expect(r.created_at).toBe("2026-04-20T14:45:00.000Z");
    expect(typeof r.retrieved_at).toBe("string");
    expect(typeof r.created_at).toBe("string");
  });

  it("preserves null title + null content_hash without coercion", () => {
    const r = formatSourceForApi({
      id: "id",
      workspaceId: "ws",
      type: "user_input",
      reference: {},
      title: null,
      contentHash: null,
      retrievedAt: FIXED_DATE_A,
      createdAt: FIXED_DATE_B,
      savedAt: null,
      bodyText: null,
      bodyTextFetchedAt: null,
      publishedAt: null,
      qualityTier: "standard",
    });
    expect(r.title).toBeNull();
    expect(r.content_hash).toBeNull();
  });

  describe("Phase 1 — saved_at field", () => {
    it("serializes saved_at to ISO string when the row is pinned", () => {
      const r = formatSourceForApi({
        id: "id",
        workspaceId: "ws",
        type: "user_input",
        reference: {},
        title: null,
        contentHash: null,
        retrievedAt: FIXED_DATE_A,
        createdAt: FIXED_DATE_B,
        savedAt: FIXED_DATE_C,
        bodyText: null,
        bodyTextFetchedAt: null,
        publishedAt: null,
        qualityTier: "standard",
      });
      expect(r.saved_at).toBe("2026-05-19T09:00:00.000Z");
      expect(typeof r.saved_at).toBe("string");
    });

    it("returns null saved_at when the row is unpinned", () => {
      const r = formatSourceForApi({
        id: "id",
        workspaceId: "ws",
        type: "user_input",
        reference: {},
        title: null,
        contentHash: null,
        retrievedAt: FIXED_DATE_A,
        createdAt: FIXED_DATE_B,
        savedAt: null,
        bodyText: null,
        bodyTextFetchedAt: null,
        publishedAt: null,
        qualityTier: "standard",
      });
      expect(r.saved_at).toBeNull();
    });
  });

  describe("Phase 1.5 — body_text field", () => {
    it("passes through the snapshot text verbatim when present", () => {
      const body = "# Q1 revenue\n\nThe company posted ₹120Cr in Q1 FY26.";
      const r = formatSourceForApi({
        id: "id",
        workspaceId: "ws",
        type: "web_url",
        reference: { url: "https://example.com/q1" },
        title: "Q1 release",
        contentHash: "h1",
        retrievedAt: FIXED_DATE_A,
        createdAt: FIXED_DATE_B,
        savedAt: null,
        bodyText: body,
        bodyTextFetchedAt: null,
        publishedAt: null,
        qualityTier: "standard",
      });
      expect(r.body_text).toBe(body);
    });

    it("returns the body_text_fetched_at ISO string when set (Phase 1.7 backfill)", () => {
      const r = formatSourceForApi({
        id: "id",
        workspaceId: "ws",
        type: "web_url",
        reference: { url: "https://example.com/q1" },
        title: "Q1",
        contentHash: "h1",
        retrievedAt: FIXED_DATE_A,
        createdAt: FIXED_DATE_B,
        savedAt: null,
        bodyText: "scraped body",
        bodyTextFetchedAt: FIXED_DATE_C,
        publishedAt: null,
        qualityTier: "standard",
      });
      expect(r.body_text_fetched_at).toBe("2026-05-19T09:00:00.000Z");
    });

    it("returns null body_text_fetched_at when the row was captured at scrape time", () => {
      const r = formatSourceForApi({
        id: "id",
        workspaceId: "ws",
        type: "web_url",
        reference: { url: "https://example.com/q1" },
        title: "Q1",
        contentHash: "h1",
        retrievedAt: FIXED_DATE_A,
        createdAt: FIXED_DATE_B,
        savedAt: null,
        bodyText: "eager scrape body",
        bodyTextFetchedAt: null,
        publishedAt: null,
        qualityTier: "standard",
      });
      expect(r.body_text_fetched_at).toBeNull();
    });

    it("returns null body_text when no snapshot was captured", () => {
      const r = formatSourceForApi({
        id: "id",
        workspaceId: "ws",
        type: "pdf_region",
        reference: { documentId: "doc-1", page: 4 },
        title: null,
        contentHash: null,
        retrievedAt: FIXED_DATE_A,
        createdAt: FIXED_DATE_B,
        savedAt: null,
        bodyText: null,
        bodyTextFetchedAt: null,
        publishedAt: null,
        qualityTier: "standard",
      });
      expect(r.body_text).toBeNull();
    });
  });

  describe("preserves the reference jsonb shape per source type", () => {
    const baseRow = {
      id: "id",
      workspaceId: "ws",
      title: null,
      contentHash: null,
      retrievedAt: FIXED_DATE_A,
      createdAt: FIXED_DATE_B,
      savedAt: null,
      bodyText: null,
      bodyTextFetchedAt: null,
      publishedAt: null,
      qualityTier: "standard",
    };

    it("pdf_region: { documentId, page, bbox }", () => {
      const ref = {
        documentId: "doc-1",
        page: 4,
        bbox: { x: 10, y: 20, w: 200, h: 80 },
      };
      const r = formatSourceForApi({ ...baseRow, type: "pdf_region", reference: ref });
      expect(r.reference).toBe(ref);
      expect(r.type).toBe("pdf_region");
    });

    it("web_url: { url, snapshotKey }", () => {
      const ref = {
        url: "https://example.com/article",
        snapshotKey: "scrapes/2026-04/abc123.html",
      };
      const r = formatSourceForApi({ ...baseRow, type: "web_url", reference: ref });
      expect(r.reference).toBe(ref);
      expect(r.type).toBe("web_url");
    });

    it("user_input: { note }", () => {
      const ref = { note: "Analyst's manual estimate based on Q1 board pack" };
      const r = formatSourceForApi({ ...baseRow, type: "user_input", reference: ref });
      expect(r.reference).toBe(ref);
      expect(r.type).toBe("user_input");
    });

    it("extracted_table: { documentId, page, range }", () => {
      const ref = {
        documentId: "doc-2",
        page: 7,
        range: "B3:F18",
      };
      const r = formatSourceForApi({ ...baseRow, type: "extracted_table", reference: ref });
      expect(r.reference).toBe(ref);
      expect(r.type).toBe("extracted_table");
    });
  });
});

/* ── Citation-Parity M2 — POST /sources body schema ────────────── */

describe("createByUrlBodySchema (POST /workspaces/:wsid/sources)", () => {
  it("accepts a valid URL and optional title", () => {
    const parsed = createByUrlBodySchema.parse({
      url: "https://example.com/q1-report",
      title: "Q1 release",
    });
    expect(parsed.url).toBe("https://example.com/q1-report");
    expect(parsed.title).toBe("Q1 release");
  });

  it("accepts URL without title (title is optional)", () => {
    const parsed = createByUrlBodySchema.parse({ url: "https://example.com" });
    expect(parsed.url).toBe("https://example.com");
    expect(parsed.title).toBeUndefined();
  });

  it("accepts the address of an image Moe read (opened as the image reader's text)", () => {
    const url =
      "attachment://3f1e0c1a-1111-4111-8111-111111111111/3f1e0c1a-2222-4111-8111-111111111111/1";
    expect(createByUrlBodySchema.parse({ url }).url).toBe(url);
  });

  it("rejects relative paths (URL validation)", () => {
    expect(() => createByUrlBodySchema.parse({ url: "/foo/bar" })).toThrow();
  });

  it("rejects empty URL strings", () => {
    expect(() => createByUrlBodySchema.parse({ url: "" })).toThrow();
  });

  it("rejects URLs longer than 2048 chars", () => {
    const longPath = "x".repeat(2050);
    expect(() => createByUrlBodySchema.parse({ url: `https://example.com/${longPath}` })).toThrow();
  });

  it("rejects empty titles (when provided)", () => {
    expect(() => createByUrlBodySchema.parse({ url: "https://example.com", title: "" })).toThrow();
  });

  it("rejects titles longer than 500 chars", () => {
    expect(() =>
      createByUrlBodySchema.parse({ url: "https://example.com", title: "x".repeat(501) })
    ).toThrow();
  });
});
