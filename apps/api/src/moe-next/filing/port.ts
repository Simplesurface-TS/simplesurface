/**
 * Filing — what the engine needs from the document side (DocPort: load, write sections or blocks, create, discard), plus a simple.doc created
 * from Markdown (the plan drafted from the aim) and an undo that removes exactly one filing's blocks.
 * In-process implementation: routes/moe/file-doc-port.ts. Tests pass a fake.
 */
import type { DocMap, InverseOp, SimpleDocJSON } from "@simplesurface/simpledoc";
import type { SimpleDocSectionsRequest, SimpleDocSectionsResponse } from "@simplesurface/shared";

/** `line`: words for Moe and the analyst when the refusal has them (K7: someone else has the simpledoc checked out). */
export type PortError = { ok: false; status: number; error: string; line?: string };

/** The foundation's simple.doc functions, called in-process (see routes/moe/update-doc-port.ts). */
export interface DocPort {
  /** The document as Moe may read it: JSON + its map + the sections the analyst edited since Moe wrote them. */
  load(documentId: string): Promise<
    | {
        ok: true;
        workspaceId: string;
        title: string;
        json: SimpleDocJSON;
        map: DocMap;
        analystEdited: string[];
      }
    | PortError
  >;
  applySections(
    documentId: string,
    body: SimpleDocSectionsRequest
  ): Promise<{ ok: true; response: SimpleDocSectionsResponse } | PortError>;
  /** Soft-deletes a document this update created when filling it failed (it goes to Recently deleted). */
  discardSimpleDoc(documentId: string): Promise<void>;
  /** A new, empty simple.doc in the workspace, created the way the app creates one. */
  createSimpleDoc(
    workspaceId: string,
    title: string
  ): Promise<{ ok: true; documentId: string } | PortError>;
}

/** What an undo does, decided by code from the stored filing (engine.ts undoPlan). */
export type FilingUndoPlan = {
  filingId: string;
  /** An edit of the simpledoc (edit_simpledoc): its inverse ops, in order, in place of removing marked blocks. */
  inverse?: InverseOp[];
  /** Planned parts this filing filled: their placeholder goes back when the part is empty again. */
  placeholders: { sid: string; markdown: string }[];
  /** Sources this filing added: removed from the list unless remaining text still cites them (never renumbered). */
  sourceNs?: number[];
  /** Card headlines this filing gave parts it did not create: taken off if they are still as written. */
  headlines?: { sid: string; headline: string }[];
  /** A figure the analyst had answered "incoming" for: swap the sentence back if it is still as written. */
  figure: { sid: string; before: string; after: string } | null;
  /** Figures answered "incoming" after the first one, when a filing held more than one clash: swapped back the same way. */
  figures?: { sid: string; before: string; after: string }[];
};

export type UndoOutcome =
  | { ok: true; removed: number; restored: string[]; versionId: string | null }
  | { ok: false; status: number; error: string; reason?: string };

export interface FilingPort extends DocPort {
  /** A simple.doc with this Markdown as its content, in the workspace, the way the app creates one. */
  createSimpleDocFromMarkdown(
    workspaceId: string,
    title: string,
    markdown: string
  ): Promise<{ ok: true; documentId: string } | PortError>;
  /**
   * Removes the blocks carrying the filing's id, puts placeholders back and reverts an answered figure, in one
   * write (a version is saved first). `reason` is set when the figure's sentence changed since (nothing is written).
   */
  undoFiling(documentId: string, plan: FilingUndoPlan): Promise<UndoOutcome>;
}
