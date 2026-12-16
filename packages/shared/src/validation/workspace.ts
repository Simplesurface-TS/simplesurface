import { z } from "zod";

export const createWorkspaceSchema = z.object({
  name: z
    .string()
    .min(1, "Workspace name is required")
    .max(255, "Workspace name must be less than 255 characters"),
  description: z
    .string()
    .max(2000, "Description must be less than 2000 characters")
    .nullable()
    .optional(),
});

export const updateWorkspaceSchema = z.object({
  name: z
    .string()
    .min(1, "Workspace name is required")
    .max(255, "Workspace name must be less than 255 characters")
    .optional(),
  description: z
    .string()
    .max(2000, "Description must be less than 2000 characters")
    .nullable()
    .optional(),
  /**
   * Looks (S4): the look new decks in this workspace are drawn in when the analyst picks none and Moe suggests none
   * (a look's id; null clears it). The server refuses an id it does not offer (400 `unknown_look`).
   */
  defaultLook: z.string().min(1).max(40).nullable().optional(),
});

/**
 * Sprint 17.4.1 — POST /workspaces/reorder body shape.
 *
 * The dnd-kit sidebar sends the FULL ordered list of the user's
 * workspace ids after a drag. The server overwrites
 * `workspace_members.position` for that user with the array index of
 * each id (so id at index 0 → position 0, etc.). Workspaces the user
 * has access to but doesn't include in the array are NOT touched —
 * lets the client send a partial known-state update without nuking
 * the server's record of unrelated rows. (In practice the sidebar
 * always sends the full list it rendered.)
 *
 * Validation: distinct ids, non-empty array, max 500 (a soft ceiling
 * — 500 workspaces per user is already comically beyond v1's UX
 * target, so cap and reject anything larger as malformed).
 */
export const reorderWorkspacesSchema = z.object({
  orderedIds: z
    .array(z.string().uuid({ message: "Each id must be a UUID" }))
    .min(1, "orderedIds must contain at least one id")
    .max(500, "orderedIds is capped at 500 ids per request")
    .refine((ids) => new Set(ids).size === ids.length, {
      message: "orderedIds must not contain duplicates",
    }),
});

export type CreateWorkspaceInput = z.infer<typeof createWorkspaceSchema>;
export type UpdateWorkspaceInput = z.infer<typeof updateWorkspaceSchema>;
export type ReorderWorkspacesInput = z.infer<typeof reorderWorkspacesSchema>;
