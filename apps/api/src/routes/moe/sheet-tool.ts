/**
 * The chat shell of edit_simplesheet (sheets/tool.ts): binds the tool to this turn's workspace, check-out, Stop and
 * chat. Offered only with setting:sheets.simplesheets on; off, the turn has no such tool and names none.
 *
 *   find / load   a document of this workspace, read under the caller's RLS; whether it is a simplesheet
 *   current       the simplesheet the analyst means when Moe names none: the one this chat made most recently (its
 *                 newest made spreadsheet job's file, still a simplesheet and not deleted), else the one open beside
 *                 the chat
 *   lease         K7: Moe writes under the asker's check-out (taken for the turn when free), never over someone else's
 *   run           the engine in the file box (sheets/engine-ops.ts)
 *   save          the one file lifecycle (lib/collab/file-save.ts): the copy before kept, the change a "moe" version
 *   file          the line under the answer, with Undo (a filing, as Moe's simpledoc changes)
 */
import type { FastifyInstance } from "fastify";
import { and, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import type { Filing } from "@simplesurface/shared";
import { documents, fileJobs, simplesheets } from "../../db/schema.js";
import { withRLS } from "../../db/with-rls.js";
import { getFile } from "../../lib/file-store.js";
import { saveFileVersion } from "../../lib/collab/file-save.js";
import { boxFromEnv } from "../../file-maker/box.js";
import { documentUrl } from "../../moe-next/evidence.js";
import { EMPTY_INTERNALS, type StoredFiling } from "../../moe-next/filing/engine.js";
import { boxSheetRunner, type SheetRunner } from "../../sheets/engine-ops.js";
import { simplesheetTool, type SimplesheetTool } from "../../sheets/tool.js";
import { appendFiling, newEditId } from "./file-store.js";
import type { TurnOwner } from "./persistence.js";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function sheetToolFor(
  fastify: FastifyInstance,
  input: {
    userId: string;
    orgId: string | null;
    workspaceId: string;
    runId: string;
    roundId?: string;
    /** K7: null when Moe may write, else the line saying who holds it (createTurnLeases().take). */
    lease: (documentId: string) => Promise<string | null>;
    /** H4: the turn's guard; throws once the turn was stopped. */
    guard: () => Promise<void>;
    /** Shows the change's line under this turn's answer. */
    emit: (filing: Filing) => void;
    /** Tests run the engine without a box. */
    runner?: SheetRunner;
    /** The document open beside the chat (the doc panel open), if any. */
    openDocumentId?: string | null;
  }
): SimplesheetTool {
  const ctx = { userId: input.userId, orgId: input.orgId };
  return simplesheetTool({
    async find(ref) {
      const raw = ref.trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, "");
      const id = raw.toLowerCase().startsWith(documentUrl(""))
        ? (raw.slice(documentUrl("").length).split(/[/?#\s]/)[0] ?? "")
        : raw;
      return withRLS(fastify.db, ctx, async (tx) => {
        const [row] = await tx
          .select({ id: documents.id, title: documents.title, sheet: simplesheets.documentId })
          .from(documents)
          .leftJoin(simplesheets, eq(simplesheets.documentId, documents.id))
          .where(
            and(
              eq(documents.workspaceId, input.workspaceId),
              isNull(documents.deletedAt),
              UUID.test(id)
                ? eq(documents.id, id)
                : sql`lower(trim(${documents.title})) = ${raw.toLowerCase()}`
            )
          )
          // Two files of one name: the simplesheet first, then the newest (never whichever the database returns).
          .orderBy(sql`${simplesheets.documentId} is null`, desc(documents.createdAt))
          .limit(1);
        return row ? { documentId: row.id, name: row.title, simplesheet: !!row.sheet } : null;
      });
    },
    async current() {
      return withRLS(fastify.db, ctx, async (tx) => {
        // The newest spreadsheet this chat made that is still a simplesheet in the workspace.
        const [made] = await tx
          .select({ id: documents.id, title: documents.title })
          .from(fileJobs)
          .innerJoin(documents, eq(documents.id, fileJobs.resultDocumentId))
          .innerJoin(simplesheets, eq(simplesheets.documentId, documents.id))
          .where(
            and(
              eq(fileJobs.threadId, input.runId),
              eq(fileJobs.kind, "job"),
              eq(fileJobs.status, "done"),
              isNotNull(fileJobs.resultDocumentId),
              eq(documents.workspaceId, input.workspaceId),
              isNull(documents.deletedAt)
            )
          )
          .orderBy(desc(fileJobs.finishedAt))
          .limit(1);
        if (made) return { documentId: made.id, name: made.title };
        const open = input.openDocumentId;
        if (!open || !UUID.test(open)) return null;
        const [beside] = await tx
          .select({ id: documents.id, title: documents.title })
          .from(documents)
          .innerJoin(simplesheets, eq(simplesheets.documentId, documents.id))
          .where(
            and(
              eq(documents.id, open),
              eq(documents.workspaceId, input.workspaceId),
              isNull(documents.deletedAt)
            )
          )
          .limit(1);
        return beside ? { documentId: beside.id, name: beside.title } : null;
      });
    },
    async load(documentId) {
      const row = await withRLS(fastify.db, ctx, async (tx) => {
        const [d] = await tx
          .select({
            version: documents.version,
            storagePath: documents.storagePath,
            sizeBytes: documents.sizeBytes,
            uploadedBy: documents.uploadedBy,
          })
          .from(documents)
          .where(and(eq(documents.id, documentId), isNull(documents.deletedAt)))
          .limit(1);
        return d ?? null;
      });
      const bytes = row?.storagePath ? await getFile(row.storagePath) : null;
      return row && bytes ? { ...row, bytes } : null;
    },
    lease: input.lease,
    canWrite: () =>
      input.guard().then(
        () => true,
        () => false
      ),
    run: input.runner ?? boxSheetRunner(boxFromEnv()),
    save: (documentId, before, bytes, note) =>
      saveFileVersion(fastify, {
        documentId,
        workspaceId: input.workspaceId,
        expect: before.version,
        before,
        bytes,
        mime: XLSX_MIME,
        ext: "xlsx",
        reason: "moe",
        note,
        userId: input.userId,
        replaced: true,
      }),
    async file(change) {
      const filing: Filing = {
        id: newEditId(input.runId),
        threadId: input.runId,
        documentId: change.documentId,
        documentTitle: change.name,
        createdReport: false,
        versionId: null,
        entries: [],
        question: null,
        offPlan: null,
        notAdded: null,
        next: [],
        nudge: null,
        notFiled: null,
        undone: false,
        line: change.line,
        costUsd: 0,
        createdAt: new Date().toISOString(),
      };
      const stored: StoredFiling = {
        filing,
        internals: { ...EMPTY_INTERNALS, sheet: { before: change.before, after: change.after } },
      };
      const owner: TurnOwner | undefined = input.roundId
        ? { roundId: input.roundId, lost: "hide" }
        : undefined;
      await appendFiling(fastify.db, ctx, input.runId, stored, owner);
      input.emit(filing);
      return filing;
    },
  });
}
