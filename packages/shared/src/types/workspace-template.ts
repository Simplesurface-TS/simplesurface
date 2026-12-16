export interface WorkspaceTemplateSummary {
  id: string;
  name: string;
  description: string | null;
  category: string | null;
  sortOrder: number;
  isActive: boolean;
  sourceWorkspaceId: string;
  sourceWorkspaceName: string | null;
  documentCount: number;
  chatCount: number;
  publishedAt: string;
  updatedAt: string;
}

export interface WorkspaceTemplateListResponse {
  templates: WorkspaceTemplateSummary[];
}

export interface WorkspaceTemplateInstantiationResponse {
  workspace: {
    id: string;
    name: string;
    description: string | null;
  };
  activeDocumentId: string | null;
  hasDocuments: boolean;
  clonedRunCount: number;
}

export interface WorkspaceTemplateCandidate {
  id: string;
  name: string;
  description: string | null;
  updatedAt: string;
  documentCount: number;
  chatCount: number;
  existingTemplateId: string | null;
}

export interface WorkspaceTemplateCandidateListResponse {
  workspaces: WorkspaceTemplateCandidate[];
}
