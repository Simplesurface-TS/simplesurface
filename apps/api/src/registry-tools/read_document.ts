import { eq, and } from "drizzle-orm";
import {
  readDocumentInputSchema,
  MOE_TOOL_DESCRIPTIONS,
  type ReadDocumentInput,
} from "@simplesurface/shared";
import type { ToolExecutionContext } from "@simplesurface/registry";
import { documents as documentsTable } from "../db/schema.js";
import { withRLS } from "../db/with-rls.js";
import type { Database } from "../db/index.js";
import { addSpanAttributes } from "../lib/telemetry-helpers.js";
import { capForClaude } from "../lib/context-budget.js";
import { getFile } from "../lib/file-store.js";

/**
 * Moe's `read_document` tool. Lifted verbatim from Sprint-2
 * dispatchTool (case "read_document"). Resolves the target doc
 * (explicit id, or the workspace's active one), downloads the DOCX
 * from GCS, and extracts to HTML via mammoth for Claude's context.
 * Word (.docx) only: a PDF/XLSX/PPTX/image/other target either fails loudly
 * (fallback-resolved target — never silently guess AND silently fail)
 * or returns content:"" with an explicit `warning` field (explicit
 * document_id — the model asked for this doc by name, so we tell it
 * why nothing came back instead of pretending the doc is empty).
 */
async function execute(
  input: ReadDocumentInput,
  context: ToolExecutionContext
): Promise<{
  output: {
    document_id: string;
    title: string;
    content: string;
    content_length: number;
    warning?: string;
  };
  resultForClaude: {
    document_id: string;
    title: string;
    content: string;
    content_length: number;
    warning?: string;
  };
}> {
  const db = context.db as Database | undefined;
  if (!db) throw new Error("read_document_requires_db_in_context");
  if (!context.userId) throw new Error("read_document_requires_userId_in_context");
  if (!context.workspaceId) throw new Error("read_document_requires_workspaceId_in_context");
  const userId = context.userId;
  const workspaceId = context.workspaceId;
  const orgId = context.orgId ?? null;

  // Resolve the target document by an EXPLICIT signal, never by guessing.
  // Order (CEO-questions 2026-07-09): the model's explicit `document_id`, then
  // the analyst's @-Documents mention / trigger (`triggerDocumentId`), then the
  // analyst's currently-open tab (`activeDocumentId`). If none is present we
  // FAIL LOUDLY rather than silently defaulting to the workspace's first doc
  // by position — that "first doc" default routinely read the WRONG document
  // in a multi-doc workspace.
  const targetId =
    input.document_id ?? context.triggerDocumentId ?? context.activeDocumentId ?? null;
  if (!targetId) {
    throw new Error(
      "read_document_no_target: no document_id was given and no document is in scope " +
        "(no active tab or @-mention). Ask the analyst which document to read, or have " +
        "them open/mention one — do not guess."
    );
  }
  // Whether the target came from the model's own explicit `document_id`
  // (it named this doc on purpose) vs. an implicit fallback signal (we
  // guessed it from the analyst's mention/tab). Used below.
  const resolvedExplicitly = input.document_id != null;

  // Sprint 12.5h: storage_path now lives on `documents` (the `files`
  // table was retired in migration 0017). Single SELECT pulls
  // everything we need in one round-trip. `format` added (FIXES-AUDIT
  // 2026-07-10 PR 3) — this tool only extracts docx; every other format
  // needs to be told apart before we pretend to read it.
  const [doc] = await withRLS(db, { userId, orgId }, (tx) =>
    tx
      .select({
        id: documentsTable.id,
        title: documentsTable.title,
        format: documentsTable.format,
        fileId: documentsTable.fileId,
        storagePath: documentsTable.storagePath,
        workspaceId: documentsTable.workspaceId,
      })
      .from(documentsTable)
      .where(and(eq(documentsTable.id, targetId), eq(documentsTable.workspaceId, workspaceId)))
      .limit(1)
  );

  if (!doc) {
    throw new Error("document_not_found_for_workspace");
  }

  // FIXES-AUDIT-2026-07-10 PR 3 — Fallback honesty: a target resolved from
  // triggerDocumentId/activeDocumentId (never named explicitly by the
  // model) that turns out not to be a Word doc must fail LOUDLY, the same
  // way an absent target does above — silently attempting DOCX extraction
  // on a PDF/XLSX/PPTX and returning content:"" is exactly the "answers
  // from thin air" failure mode this tool exists to prevent. An EXPLICIT
  // document_id gets the softer treatment below (a `warning` field) — the
  // model asked for this doc by name, so tell it why nothing came back
  // instead of refusing outright.
  if (!resolvedExplicitly && doc.format !== "docx") {
    throw new Error(
      `read_document_wrong_format: the in-scope document ("${doc.title}") is a ${doc.format} file, ` +
        "not a DOCX document. This tool reads DOCX files only. Tell the analyst it could not be " +
        "read this way — do not guess its contents."
    );
  }

  // Pass 29: fetch DOCX bytes from GCS and extract them as HTML via
  // mammoth. Handles the cases:
  //
  //   1. doc.format isn't docx      → never a docx; return empty + a warning
  //   2. doc.storagePath is null    → never saved; return empty
  //   3. GCS 404                    → log + return empty
  //   4. extract throws             → log + return empty
  //
  // "Empty" still lets Claude see the document title + id, which is enough
  // to propose edits or ask the analyst to paste — but ONLY when paired
  // with the `warning` field below (FIXES-AUDIT PR 3): before this fix the
  // reason was logged server-side only, so the model had no way to tell
  // "empty because nothing's there" from "empty because we can't read this
  // format" and would answer as if it had read the doc.
  let serialized = "";
  let extractWarnings: string[] = [];
  if (doc.format !== "docx") {
    extractWarnings = [
      `not_a_docx: this document is format="${doc.format}"; this tool reads DOCX files only. ` +
        "Tell the analyst it could not be read this way rather than guessing its contents.",
    ];
  } else if (doc.storagePath) {
    try {
      // GCS when deployed; the local file store in local dev (lib/file-store.ts).
      const buffer = await getFile(doc.storagePath);
      if (buffer) {
        const { extractDocxToHtml } = await import("../lib/docx-extract.js");
        const extracted = await extractDocxToHtml(buffer);
        serialized = extracted.html;
        extractWarnings = extracted.warnings;
      } else {
        extractWarnings = ["file_not_in_storage"];
      }
    } catch (err) {
      extractWarnings = [
        `docx_extract_failed: ${err instanceof Error ? err.message : String(err)}`,
      ];
    }
  }

  if (extractWarnings.length > 0) {
    context.logger.info("moe.read_document.extract_warnings", { warnings: extractWarnings });
  }

  const warning = extractWarnings.length > 0 ? extractWarnings.join("; ") : undefined;

  const output = {
    document_id: doc.id,
    title: doc.title,
    content: serialized,
    content_length: serialized.length,
    ...(warning ? { warning } : {}),
  };

  addSpanAttributes({
    "moe.read_document.title": doc.title,
    "moe.read_document.content_length": output.content_length,
  });

  // Inc 8.6b — a long DOCX→HTML extraction is the most likely context
  // overflow (analysts read long source docs before asking). Cap the
  // MODEL's copy with a visible marker so it asks for a narrower section
  // rather than 400ing the run; `output` keeps the full content.
  const cappedContent = capForClaude(serialized);
  const resultForClaude =
    cappedContent === serialized ? output : { ...output, content: cappedContent };

  return { output, resultForClaude };
}

export default {
  name: "read_document",
  description: MOE_TOOL_DESCRIPTIONS.read_document,
  schema: readDocumentInputSchema,
  execute,
  metadata: {
    requires_network: false,
    idempotent: true,
  },
};
