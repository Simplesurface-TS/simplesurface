import { z } from "zod";

export const workspaceTemplateMetadataSchema = z.object({
  name: z.string().trim().min(1, "Template name is required").max(255),
  description: z.string().trim().max(1000).nullable().optional(),
  category: z.string().trim().max(100).nullable().optional(),
  sortOrder: z.coerce.number().int().min(0).max(100000).optional(),
  isActive: z.boolean().optional(),
});

export const createWorkspaceTemplateSchema = workspaceTemplateMetadataSchema.extend({
  sourceWorkspaceId: z.string().uuid(),
});

export const updateWorkspaceTemplateSchema = workspaceTemplateMetadataSchema.partial().extend({
  sourceWorkspaceId: z.string().uuid().optional(),
});

export type CreateWorkspaceTemplateInput = z.infer<typeof createWorkspaceTemplateSchema>;
export type UpdateWorkspaceTemplateInput = z.infer<typeof updateWorkspaceTemplateSchema>;
