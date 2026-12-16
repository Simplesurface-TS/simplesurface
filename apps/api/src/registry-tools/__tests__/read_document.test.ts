/**
 * read_document — explicit-target resolution (PR D, CEO-questions 2026-07-09).
 *
 * The tool used to SILENTLY default to the workspace's first doc by position
 * when no document_id was given — routinely the WRONG doc in a multi-doc
 * workspace. It now resolves an EXPLICIT target only:
 *   input.document_id → context.triggerDocumentId → context.activeDocumentId,
 * and FAILS LOUDLY (`read_document_no_target`) when none is present.
 *
 * The no-target guard throws BEFORE any DB call, so these run without a real
 * DB. (The file transitively imports the drizzle DB layer, so this suite is
 * CI-only — the Windows box's require(esm) cycle can't load it locally.)
 */
import { describe, expect, it } from "vitest";
import readDocumentTool from "../read_document.js";

const baseCtx = {
  logger: { info: () => {}, warn: () => {}, error: () => {} },
  // Present so the earlier `!db` guard passes; never queried — the no-target
  // guard throws first, and the with-target cases fail on this stub *after*
  // clearing the guard, which is exactly what we assert.
  db: {} as never,
  userId: "u1",
  workspaceId: "w1",
};

async function messageFrom(input: unknown, ctx: unknown): Promise<string> {
  try {
    await readDocumentTool.execute(input as never, ctx as never);
    return "__resolved__";
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/**
 * A minimal Drizzle-shaped stub that resolves the `withRLS` transaction
 * wrapper and the exact `tx.select({...}).from(...).where(...).limit(1)`
 * chain read_document.ts uses, returning `docRow` (or `[]` when undefined
 * — "not found"). Just enough surface for these tests; not a general
 * Drizzle mock.
 */
function makeMockDb(
  docRow: Record<string, unknown> | undefined,
  onWhere?: (cond: unknown) => void
) {
  const tx = {
    execute: async () => undefined,
    select: () => ({
      from: () => ({
        where: (cond: unknown) => {
          onWhere?.(cond);
          return { limit: async () => (docRow ? [docRow] : []) };
        },
      }),
    }),
  };
  return {
    transaction: async (fn: (tx: unknown) => unknown) => fn(tx),
  } as never;
}

/**
 * Recursively walk a Drizzle `SQL` condition tree (e.g. the return of
 * `and(eq(a, b), eq(c, d))`) and collect every literal param value it
 * binds. Drizzle's SQL chunks carry a back-reference to their source
 * `PgTable` (`node.queryChunks[].table`), which is circular — a
 * `seen` guard is required, `JSON.stringify` alone throws on it.
 */
function extractParamValues(node: unknown, seen = new Set<unknown>()): unknown[] {
  const out: unknown[] = [];
  if (!node || typeof node !== "object" || seen.has(node)) return out;
  seen.add(node);
  const obj = node as { value?: unknown; queryChunks?: unknown[] };
  if (typeof obj.value === "string" || typeof obj.value === "number") {
    out.push(obj.value);
  }
  if (Array.isArray(obj.queryChunks)) {
    for (const chunk of obj.queryChunks) out.push(...extractParamValues(chunk, seen));
  }
  return out;
}

describe("read_document — explicit target, never a positional guess", () => {
  it("fails loudly when there is no target at all", async () => {
    const msg = await messageFrom({}, baseCtx);
    expect(msg).toMatch(/read_document_no_target/);
  });

  it("clears the no-target guard when the model passes document_id", async () => {
    const msg = await messageFrom({ document_id: "11111111-1111-1111-1111-111111111111" }, baseCtx);
    expect(msg).not.toMatch(/read_document_no_target/);
  });

  it("clears the no-target guard from an explicit triggerDocumentId", async () => {
    const msg = await messageFrom({}, { ...baseCtx, triggerDocumentId: "doc-trigger" });
    expect(msg).not.toMatch(/read_document_no_target/);
  });

  it("falls back to the active tab (activeDocumentId) rather than failing", async () => {
    const msg = await messageFrom({}, { ...baseCtx, activeDocumentId: "doc-active" });
    expect(msg).not.toMatch(/read_document_no_target/);
  });

  // FIXES-AUDIT-2026-07-10 PR 3 — the resolution precedence
  // (document_id > triggerDocumentId > activeDocumentId) was never
  // actually pinned: all three fixtures fail identically on the DB stub,
  // so swapping the priority in the source would still pass every test
  // above. These assert on WHICH id reaches the DB query.
  describe("resolution precedence (document_id > triggerDocumentId > activeDocumentId)", () => {
    it("prefers an explicit document_id over triggerDocumentId and activeDocumentId", async () => {
      let queriedValues: unknown[] = [];
      const db = makeMockDb(undefined, (cond) => {
        queriedValues = extractParamValues(cond);
      });
      await messageFrom(
        { document_id: "explicit-id" },
        { ...baseCtx, db, triggerDocumentId: "trigger-id", activeDocumentId: "active-id" }
      );
      expect(queriedValues).toContain("explicit-id");
      expect(queriedValues).not.toContain("trigger-id");
      expect(queriedValues).not.toContain("active-id");
    });

    it("prefers triggerDocumentId over activeDocumentId when document_id is absent", async () => {
      let queriedValues: unknown[] = [];
      const db = makeMockDb(undefined, (cond) => {
        queriedValues = extractParamValues(cond);
      });
      await messageFrom(
        {},
        { ...baseCtx, db, triggerDocumentId: "trigger-id", activeDocumentId: "active-id" }
      );
      expect(queriedValues).toContain("trigger-id");
      expect(queriedValues).not.toContain("active-id");
    });
  });

  describe("format honesty (FIXES-AUDIT-2026-07-10 PR 3)", () => {
    it("fallback-resolved non-docx target fails loudly instead of silently returning empty content", async () => {
      const db = makeMockDb({
        id: "doc-pdf-1",
        title: "10-K Filing",
        format: "pdf",
        fileId: "gcs-file-1",
        storagePath: "workspaces/w1/gcs-file-1.pdf",
        workspaceId: "w1",
      });
      const msg = await messageFrom({}, { ...baseCtx, db, activeDocumentId: "doc-pdf-1" });
      expect(msg).toMatch(/read_document_wrong_format/);
      // Wave 1 — says plainly that this tool reads DOCX files only; never points at a tool live Moe doesn't have.
      expect(msg).toMatch(/DOCX files only/);
      expect(msg).not.toMatch(/read_pdf/);
    });

    it('explicit document_id on a non-docx target returns content:"" with a warning, not a throw', async () => {
      const db = makeMockDb({
        id: "doc-pdf-1",
        title: "10-K Filing",
        format: "pdf",
        fileId: "gcs-file-1",
        storagePath: "workspaces/w1/gcs-file-1.pdf",
        workspaceId: "w1",
      });
      const result = await readDocumentTool.execute(
        { document_id: "doc-pdf-1" } as never,
        { ...baseCtx, db } as never
      );
      expect(result.output.content).toBe("");
      expect(result.output.warning).toMatch(/not_a_docx/);
      expect(result.output.warning).toMatch(/DOCX files only/);
      expect(result.output.warning).not.toMatch(/read_pdf/);
    });

    it("a fallback-resolved PDF with no file_id on record tells the analyst, never prints the literal 'null'", async () => {
      const db = makeMockDb({
        id: "doc-pdf-2",
        title: "Untracked Filing",
        format: "pdf",
        fileId: null,
        storagePath: null,
        workspaceId: "w1",
      });
      const msg = await messageFrom({}, { ...baseCtx, db, activeDocumentId: "doc-pdf-2" });
      expect(msg).toMatch(/read_document_wrong_format/);
      expect(msg).toMatch(/tell the analyst/i);
      expect(msg).not.toMatch(/\bnull\b/);
    });

    it("a docx target with extraction unavailable in this environment surfaces a warning, not silence", async () => {
      // GCS isn't configured in the test environment (no GCS_BUCKET_NAME /
      // K_SERVICE), so the bytes are looked up in the local file store,
      // where this file isn't — the same code path a real missing object
      // or extraction failure surfaces a warning through.
      const db = makeMockDb({
        id: "doc-docx-1",
        title: "Deal Memo",
        format: "docx",
        fileId: "gcs-file-2",
        storagePath: "workspaces/w1/gcs-file-2.docx",
        workspaceId: "w1",
      });
      const result = await readDocumentTool.execute(
        { document_id: "doc-docx-1" } as never,
        { ...baseCtx, db } as never
      );
      expect(result.output.content).toBe("");
      expect(result.output.warning).toBeTruthy();
    });
  });
});
