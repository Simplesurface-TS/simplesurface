import { adminDb } from "../../db/index.js";
import { cloneWorkspaceFromSource } from "../workspace-template-clone.js";

export interface DuplicateWorkspaceForUserInput {
  sourceWorkspaceId: string;
  sourceName: string;
  sourceDescription: string | null;
  userId: string;
  orgId: string;
}

export function duplicateWorkspaceName(name: string) {
  return `${name || "Untitled"} Copy`;
}

export async function duplicateWorkspaceForUser(input: DuplicateWorkspaceForUserInput) {
  const name = duplicateWorkspaceName(input.sourceName);

  return cloneWorkspaceFromSource(adminDb, {
    sourceWorkspaceId: input.sourceWorkspaceId,
    userId: input.userId,
    orgId: input.orgId,
    name,
    description: input.sourceDescription,
    markRunsAsTemplate: false,
  });
}
