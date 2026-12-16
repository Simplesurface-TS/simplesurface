/**
 * Looks S7: a template already in the workspace (.pptx/.potx) read into a workspace look (`ws-<uuid>`). The one path
 * for both callers: the looks route (POST /workspaces/:id/looks/from-template, the gallery's "Use my template") and a
 * deck card offered in the chat when the analyst attached the template there (template-in-chat.ts). Each gives back
 * what the route always sent: the status and the body.
 *
 * Under the caller's RLS view: only an owner or editor of the workspace reads a template into a look, and only a
 * document of that workspace is read.
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import type { Database } from "../db/index.js";
import { withRLS } from "../db/with-rls.js";
import { documents } from "../db/schema.js";
import { getWorkspaceRole, type WorkspaceRole } from "../lib/authz.js";
import { getFile } from "../lib/file-store.js";
import {
  distinctLookName,
  loadWorkspaceLooks,
  saveWorkspaceLook,
  summaryOf,
  updateWorkspaceLook,
  type WorkspaceLook,
} from "./bench/workspace-looks.js";
import type { LookSummary } from "./bench/looks.js";
import {
  encodeLogo,
  lookCheckProblems,
  templateToLook,
  type ContrastFix,
  type FontMap,
} from "../template-reader/template-to-look.js";

/** The largest template read (a template is masters, layouts and a few pictures). */
export const MAX_TEMPLATE_BYTES = 50 * 1024 * 1024;
/** Most looks a workspace keeps. */
export const MAX_WORKSPACE_LOOKS = 50;

const TEMPLATE_MIME = new Set([
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.openxmlformats-officedocument.presentationml.template",
]);

/** True for a .pptx or .potx document (its format, MIME type or name). */
export function isTemplateDocument(doc: { format: string; mimeType: string; title: string }) {
  return (
    doc.format === "pptx" || TEMPLATE_MIME.has(doc.mimeType) || /\.(pptx|potx)$/i.test(doc.title)
  );
}

const canEdit = (role: WorkspaceRole | null) => role === "owner" || role === "editor";

/** What reading a template found, as the route sends it. */
export type TemplateChecks = {
  contrastFixes: ContrastFix[];
  fonts: FontMap[];
  logo: boolean;
  source: ReturnType<typeof templateToLook>["source"];
};

export type TemplateImport =
  | {
      ok: true;
      status: 201;
      /**
       * `updated`: the template already had a look here (read from this same file), now read again in place under its
       * id (no second look of the same name); decks made in it keep the look they were made with.
       */
      body: { look: LookSummary; checks: TemplateChecks; updated: boolean };
      /** The look as saved (with its logo), for a caller that uses it at once. */
      saved: WorkspaceLook;
    }
  | {
      ok: false;
      status: 400 | 403 | 404 | 409 | 413 | 422;
      body: { error: string; message?: string; problems?: string[] };
    };

const no = (
  status: Extract<TemplateImport, { ok: false }>["status"],
  body: Extract<TemplateImport, { ok: false }>["body"]
): TemplateImport => ({ ok: false, status, body });

/**
 * Whether a look read again from its template may replace the one read before, in place. A deck made in a workspace
 * look keeps the look's record (and its logo, when it had one) in its kit; but a deck whose kit froze no logo still draws
 * the look's logo as the workspace has it now (look-logo.ts lookLogoHtml, for decks made before logos were frozen), so
 * a look whose logo changes would change those decks on their next change. That one is kept as it was, and the template
 * read again becomes a look of its own, named apart ("Acme (2)").
 */
export function canReadAgainInPlace(before: Pick<WorkspaceLook, "logo">, logo: string | null) {
  return (before.logo ?? null) === (logo ?? null);
}

/**
 * The look this file was read into before, to be read again in place: the look read from this very document, else the
 * newest read from another document of the workspace with the same bytes (`sameFile`). The gallery's "Upload a
 * template" stores each upload as a new document, so the same file uploaded again has a new id (staging rewalk 2,
 * 27 Nov: re-importing Orchid and Plum made "(2)" copies). `looks` is newest first, as loadWorkspaceLooks gives it.
 */
export function lookOfSameFile<L extends Pick<WorkspaceLook, "sourceDocumentId">>(
  looks: readonly L[],
  documentId: string,
  sameFile: ReadonlySet<string>
): L | null {
  return (
    looks.find((l) => l.sourceDocumentId === documentId) ??
    looks.find((l) => !!l.sourceDocumentId && sameFile.has(l.sourceDocumentId)) ??
    null
  );
}

/** Reads the workspace's document `documentId` as a template and saves its look (see the head of this file). */
export async function importTemplateLook(
  db: Database,
  who: { userId: string; orgId: string | null },
  workspaceId: string,
  documentId: string,
  log: Pick<FastifyBaseLogger, "warn">
): Promise<TemplateImport> {
  const found = await withRLS(db, who, async (tx) => {
    const role = await getWorkspaceRole(tx, workspaceId, who.userId);
    if (!role) return { error: 404 as const };
    if (!canEdit(role)) return { error: 403 as const };
    const [doc] = await tx
      .select({
        id: documents.id,
        title: documents.title,
        format: documents.format,
        mimeType: documents.mimeType,
        sizeBytes: documents.sizeBytes,
        storagePath: documents.storagePath,
      })
      .from(documents)
      // The document must be this workspace's own: never another workspace's file.
      .where(
        and(
          eq(documents.id, documentId),
          eq(documents.workspaceId, workspaceId),
          isNull(documents.deletedAt)
        )
      )
      .limit(1);
    if (!doc) return { error: "doc" as const };
    const looks = await loadWorkspaceLooks(tx, workspaceId);
    // The other documents looks were read from that are this file's size: maybe the same file uploaded again.
    const others = [
      ...new Set(looks.flatMap((l) => (l.sourceDocumentId ? [l.sourceDocumentId] : []))),
    ].filter((id) => id !== doc.id);
    const sameSize = others.length
      ? await tx
          .select({ id: documents.id, storagePath: documents.storagePath })
          .from(documents)
          .where(
            and(
              inArray(documents.id, others),
              eq(documents.workspaceId, workspaceId),
              eq(documents.sizeBytes, doc.sizeBytes)
            )
          )
      : [];
    return {
      doc,
      count: looks.length,
      had: looks.some((l) => l.sourceDocumentId === doc.id) || sameSize.length > 0,
      sameSize,
    };
  });
  if ("error" in found) {
    if (found.error === 404) return no(404, { error: "workspace_not_found" });
    if (found.error === 403) return no(403, { error: "insufficient_role" });
    return no(404, { error: "document_not_found" });
  }
  const { doc, count, had, sameSize } = found;
  if (!isTemplateDocument(doc) || !doc.storagePath)
    return no(400, {
      error: "not_a_template",
      message: "Pick a PPTX or POTX file.",
    });
  if (doc.sizeBytes > MAX_TEMPLATE_BYTES)
    return no(413, {
      error: "template_too_large",
      message: `A template can be at most ${MAX_TEMPLATE_BYTES / 1024 / 1024} MB.`,
    });
  // Reading a template again replaces its look: it adds none, so the cap is not in its way here (checked again below
  // when it becomes a new look).
  if (!had && count >= MAX_WORKSPACE_LOOKS)
    return no(409, {
      error: "too_many_looks",
      message: `A workspace keeps at most ${MAX_WORKSPACE_LOOKS} styles of its own: delete one first.`,
    });

  const bytes = await getFile(doc.storagePath);
  if (!bytes) return no(404, { error: "document_not_found" });
  if (bytes.length > MAX_TEMPLATE_BYTES) return no(413, { error: "template_too_large" });
  // Which of those hold these very bytes.
  const sameFile = new Set<string>();
  for (const other of sameSize) {
    const theirs = other.storagePath ? await getFile(other.storagePath) : null;
    if (theirs?.equals(bytes)) sameFile.add(other.id);
  }

  let read: ReturnType<typeof templateToLook>;
  try {
    read = templateToLook(new Uint8Array(bytes), doc.title);
  } catch (err) {
    log.warn({ err, documentId }, "looks: template could not be read");
    return no(422, {
      error: "template_unreadable",
      message: "This file could not be read as a template (.pptx or .potx).",
    });
  }
  const problems = lookCheckProblems(read.record);
  if (problems.length) {
    log.warn({ problems, documentId }, "looks: template look fails its checks");
    return no(422, { error: "look_checks_failed", problems });
  }
  const logo = read.logo ? await encodeLogo(read.logo) : null;

  // 27 Nov rewalk: reading the same template again added a second look of the same name each time. The look read from
  // this file before (its newest; lookOfSameFile: this document, or an earlier upload of the same bytes) is replaced in
  // place when its logo is unchanged; any new look never takes a name the workspace already shows ("Acme (2)"). One read
  // per file at a time, so two at once never make two looks of it.
  const out = await withRLS(db, who, async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`workspace-look-source:${workspaceId}:${doc.id}`}))`
    );
    const looks = await loadWorkspaceLooks(tx, workspaceId);
    const read0 = lookOfSameFile(looks, doc.id, sameFile);
    // Only a look whose logo stays the same is replaced (canReadAgainInPlace): else a new look, named apart.
    const before = read0 && canReadAgainInPlace(read0, logo) ? read0 : null;
    const rec = {
      ...read.record,
      name: distinctLookName(
        read.record.name,
        looks.filter((l) => l.id !== before?.id).map((l) => l.rec.name)
      ),
    };
    const again = before
      ? await updateWorkspaceLook(tx, { workspaceId, id: before.id, rec, logo })
      : null;
    if (again) return { saved: again, updated: true };
    // A new look after all (its logo changed): the cap holds for it as for any.
    if (looks.length >= MAX_WORKSPACE_LOOKS) return null;
    return {
      saved: await saveWorkspaceLook(tx, {
        workspaceId,
        rec,
        logo,
        sourceDocumentId: doc.id,
        createdBy: who.userId,
      }),
      updated: false,
    };
  });
  if (!out)
    return no(409, {
      error: "too_many_looks",
      message: `A workspace keeps at most ${MAX_WORKSPACE_LOOKS} styles of its own: delete one first.`,
    });
  const { saved, updated } = out;
  return {
    ok: true,
    status: 201,
    body: {
      updated,
      look: summaryOf(saved.id, saved.rec),
      checks: {
        contrastFixes: read.checks.contrastFixes,
        fonts: read.checks.fonts,
        logo: !!logo,
        source: read.source,
      },
    },
    saved,
  };
}
