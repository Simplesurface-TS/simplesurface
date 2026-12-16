import type { FastifyInstance } from "fastify";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { WorkspaceTemplateSummary } from "@simplesurface/shared";
import { documents, moeModels, moeRuns, workspaceTemplates, workspaces } from "../db/schema.js";
import { MODEL_REGISTRY } from "./model-registry.js";
import { isModelExposable, isUserSelectableChatModel } from "../providers/provider-for-model.js";

export interface UserVisibleModel {
  id: string;
  displayName: string;
  provider: string;
  isDefault: boolean;
  supportsVision: boolean;
  contextWindow: number;
}

interface ListUserVisibleModelsOptions {
  ignoreProviderKeyCheck?: boolean;
}

async function countTemplateDocuments(fastify: FastifyInstance, workspaceId: string) {
  const [row] = await fastify.adminDb
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(documents)
    .where(and(eq(documents.workspaceId, workspaceId), isNull(documents.deletedAt)));
  return row?.count ?? 0;
}

async function countTemplateChats(fastify: FastifyInstance, workspaceId: string) {
  const [row] = await fastify.adminDb
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(moeRuns)
    .where(and(eq(moeRuns.workspaceId, workspaceId), isNull(moeRuns.deletedAt)));
  return row?.count ?? 0;
}

export async function listUserVisibleModels(
  fastify: FastifyInstance,
  options: ListUserVisibleModelsOptions = {}
): Promise<UserVisibleModel[]> {
  const deltas = await fastify.db
    .select({
      modelId: moeModels.modelId,
      isDefault: moeModels.isDefault,
      sortOrder: moeModels.sortOrder,
    })
    .from(moeModels)
    .where(and(eq(moeModels.enabled, true), eq(moeModels.userVisible, true)))
    .orderBy(asc(moeModels.sortOrder), asc(moeModels.modelId));

  const models: UserVisibleModel[] = [];
  for (const d of deltas) {
    if (!isUserSelectableChatModel(d.modelId)) continue;
    if (!options.ignoreProviderKeyCheck && !isModelExposable(d.modelId)) continue;
    const cat = MODEL_REGISTRY[d.modelId];
    models.push({
      id: d.modelId,
      displayName: cat.displayName,
      provider: cat.provider,
      isDefault: d.isDefault,
      supportsVision: cat.supportsVision,
      contextWindow: cat.contextWindow,
    });
  }
  return models;
}

export async function listWorkspaceTemplateSummaries(
  fastify: FastifyInstance
): Promise<WorkspaceTemplateSummary[]> {
  const rows = await fastify.adminDb
    .select({
      id: workspaceTemplates.id,
      name: workspaceTemplates.name,
      description: workspaceTemplates.description,
      category: workspaceTemplates.category,
      sortOrder: workspaceTemplates.sortOrder,
      isActive: workspaceTemplates.isActive,
      sourceWorkspaceId: workspaceTemplates.sourceWorkspaceId,
      sourceWorkspaceName: workspaces.name,
      publishedAt: workspaceTemplates.publishedAt,
      updatedAt: workspaceTemplates.updatedAt,
    })
    .from(workspaceTemplates)
    .innerJoin(workspaces, eq(workspaces.id, workspaceTemplates.sourceWorkspaceId))
    .where(eq(workspaceTemplates.isActive, true))
    .orderBy(asc(workspaceTemplates.sortOrder), asc(workspaceTemplates.name));

  return Promise.all(
    rows.map(async (row) => ({
      ...row,
      sourceWorkspaceName: row.sourceWorkspaceName ?? null,
      documentCount: await countTemplateDocuments(fastify, row.sourceWorkspaceId),
      chatCount: await countTemplateChats(fastify, row.sourceWorkspaceId),
      publishedAt: row.publishedAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }))
  );
}
