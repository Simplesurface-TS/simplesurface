import { z } from "zod";

/**
 * Sprint 17.4.2 — workspace folder schemas.
 *
 * Per-user folders that group workspaces in the dnd-kit sidebar.
 * 1-level nesting (Joshua Option B): folders contain workspaces,
 * no folders within folders.
 */

export const createFolderSchema = z.object({
  name: z
    .string()
    .min(1, "Folder name is required")
    .max(255, "Folder name must be less than 255 characters"),
});

export const updateFolderSchema = z.object({
  name: z
    .string()
    .min(1, "Folder name is required")
    .max(255, "Folder name must be less than 255 characters")
    .optional(),
});

/**
 * POST /folders/reorder body — full ordered list of the user's
 * folder ids. Same shape as workspace reorder; same partial-write
 * semantics (only ids in the array are repositioned, others left
 * alone — though in practice the sidebar always sends the full list).
 */
export const reorderFoldersSchema = z.object({
  orderedIds: z
    .array(z.string().uuid({ message: "Each id must be a UUID" }))
    .min(1, "orderedIds must contain at least one id")
    .max(500, "orderedIds is capped at 500 ids per request")
    .refine((ids) => new Set(ids).size === ids.length, {
      message: "orderedIds must not contain duplicates",
    }),
});

/**
 * Sprint 17.4.2 — extended workspace reorder schema with optional
 * folderId scope. When folderId is set, the orderedIds are
 * positioned within that folder AND moved into it (folder_id set
 * to that uuid). When folderId is explicitly null, the orderedIds
 * are positioned at the top level AND removed from any current
 * folder. When folderId is undefined, only positions are updated;
 * existing folder assignments are left alone (back-compat with the
 * 17.4.1 endpoint shape).
 *
 * The undefined/null distinction matters: a client wanting to move
 * workspaces OUT of a folder back to the top level sends
 * `folderId: null` explicitly.
 */
export const reorderWorkspacesV2Schema = z.object({
  orderedIds: z
    .array(z.string().uuid({ message: "Each id must be a UUID" }))
    .min(1, "orderedIds must contain at least one id")
    .max(500, "orderedIds is capped at 500 ids per request")
    .refine((ids) => new Set(ids).size === ids.length, {
      message: "orderedIds must not contain duplicates",
    }),
  folderId: z.string().uuid({ message: "folderId must be a UUID" }).nullable().optional(),
});

export type CreateFolderInput = z.infer<typeof createFolderSchema>;
export type UpdateFolderInput = z.infer<typeof updateFolderSchema>;
export type ReorderFoldersInput = z.infer<typeof reorderFoldersSchema>;
export type ReorderWorkspacesV2Input = z.infer<typeof reorderWorkspacesV2Schema>;
