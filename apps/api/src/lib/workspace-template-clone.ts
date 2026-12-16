import { randomUUID } from "node:crypto";
import path from "node:path";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import {
  canvasStates,
  documents,
  images,
  moeCitations,
  moeMessages,
  moeRuns,
  moeSourceFigures,
  moeSources,
  pdfExtractions,
  workspaceMembers,
  workspaceSources,
  workspaceTemplates,
  workspaces,
} from "../db/schema.js";
import type { Database } from "../db/index.js";
import { carryKit } from "../simpleslides/store.js";
import { BUCKET_NAME, imageGcsPath, useGCS } from "./image-storage.js";

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

/** K4 — the copied canvas is its new owner's: every block names them as its maker (a Moe block's asker included). */
function ownedBy(blocks: unknown, userId: string): JsonValue {
  if (!Array.isArray(blocks)) return [];
  return blocks.map((b) =>
    b && typeof b === "object" ? { ...(b as object), author: userId } : b
  ) as JsonValue;
}

export interface InstantiateWorkspaceTemplateInput {
  templateId: string;
  userId: string;
  orgId: string;
  allowInactive?: boolean;
  overrideName?: string;
  overrideDescription?: string | null;
}

export interface InstantiateWorkspaceTemplateResult {
  workspace: {
    id: string;
    name: string;
    description: string | null;
  };
  activeDocumentId: string | null;
  hasDocuments: boolean;
  clonedRunCount: number;
}

export interface CloneWorkspaceFromSourceInput {
  sourceWorkspaceId: string;
  userId: string;
  orgId: string;
  name?: string;
  description?: string | null;
  markRunsAsTemplate?: boolean;
}

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export function remapTemplateJson(
  value: unknown,
  replacements: ReadonlyMap<string, string>
): unknown {
  if (typeof value === "string") {
    return replacements.get(value) ?? value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => remapTemplateJson(item, replacements));
  }
  if (value && typeof value === "object") {
    const next: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      next[key] = remapTemplateJson(child, replacements);
    }
    return next;
  }
  return value;
}

async function copyGcsObject(
  sourcePath: string | null | undefined,
  destinationPath: string | null
) {
  if (!sourcePath || !destinationPath || !useGCS) return;
  const { Storage } = await import("@google-cloud/storage");
  const storage = new Storage();
  const bucket = storage.bucket(BUCKET_NAME);
  await bucket.file(sourcePath).copy(bucket.file(destinationPath));
}

function cloneDocumentPath(
  workspaceId: string,
  documentId: string,
  storagePath: string | null
): string | null {
  if (!storagePath) return null;
  const basename = path.posix.basename(storagePath);
  return `workspaces/${workspaceId}/template-documents/${documentId}/${basename}`;
}

function clonePdfExtractionPath(
  workspaceId: string,
  extractionId: string,
  storagePath: string | null
): string | null {
  if (!storagePath) return null;
  const extension = path.posix.extname(storagePath) || ".png";
  return `workspaces/${workspaceId}/extracted-regions/${extractionId}${extension}`;
}

export async function instantiateWorkspaceTemplate(
  db: Database,
  input: InstantiateWorkspaceTemplateInput
): Promise<InstantiateWorkspaceTemplateResult | null> {
  return db.transaction(async (tx) => {
    const [template] = await tx
      .select({
        id: workspaceTemplates.id,
        name: workspaceTemplates.name,
        description: workspaceTemplates.description,
        sourceWorkspaceId: workspaceTemplates.sourceWorkspaceId,
        sourceName: workspaces.name,
        sourceDescription: workspaces.description,
      })
      .from(workspaceTemplates)
      .innerJoin(workspaces, eq(workspaces.id, workspaceTemplates.sourceWorkspaceId))
      .where(
        input.allowInactive
          ? eq(workspaceTemplates.id, input.templateId)
          : and(eq(workspaceTemplates.id, input.templateId), eq(workspaceTemplates.isActive, true))
      )
      .limit(1);

    if (!template) return null;

    return cloneWorkspaceFromSourceTx(tx, {
      sourceWorkspaceId: template.sourceWorkspaceId,
      userId: input.userId,
      orgId: input.orgId,
      name: input.overrideName ?? template.name ?? template.sourceName ?? "Untitled",
      description:
        input.overrideDescription !== undefined
          ? input.overrideDescription
          : (template.description ?? template.sourceDescription ?? null),
      markRunsAsTemplate: true,
    });
  });
}

export async function cloneWorkspaceFromSource(
  db: Database,
  input: CloneWorkspaceFromSourceInput
): Promise<InstantiateWorkspaceTemplateResult | null> {
  return db.transaction((tx) => cloneWorkspaceFromSourceTx(tx, input));
}

async function cloneWorkspaceFromSourceTx(
  tx: Transaction,
  input: CloneWorkspaceFromSourceInput
): Promise<InstantiateWorkspaceTemplateResult | null> {
  const [sourceWorkspace] = await tx
    .select({
      id: workspaces.id,
      name: workspaces.name,
      description: workspaces.description,
    })
    .from(workspaces)
    .where(eq(workspaces.id, input.sourceWorkspaceId))
    .limit(1);

  if (!sourceWorkspace) return null;

  const sourceWorkspaceId = sourceWorkspace.id;
  const now = new Date();
  const newWorkspaceId = randomUUID();
  const workspaceName = input.name ?? sourceWorkspace.name ?? "Untitled";
  const workspaceDescription =
    input.description !== undefined ? input.description : (sourceWorkspace.description ?? null);

  await tx.insert(workspaces).values({
    id: newWorkspaceId,
    name: workspaceName,
    description: workspaceDescription,
    ownerId: input.userId,
    orgId: input.orgId,
    createdAt: now,
    updatedAt: now,
  });

  await tx.insert(workspaceMembers).values({
    workspaceId: newWorkspaceId,
    userId: input.userId,
    role: "owner",
    position: 0,
  });

  const replacements = new Map<string, string>([[sourceWorkspaceId, newWorkspaceId]]);
  const documentIdBySource = new Map<string, string>();
  const imageIdBySource = new Map<string, string>();
  const runIdBySource = new Map<string, string>();

  const sourceDocuments = await tx
    .select()
    .from(documents)
    .where(and(eq(documents.workspaceId, sourceWorkspaceId), isNull(documents.deletedAt)))
    .orderBy(asc(documents.position), asc(documents.createdAt));

  for (const doc of sourceDocuments) {
    const newDocId = randomUUID();
    const newFileId = doc.fileId ? randomUUID() : null;
    const newStoragePath = cloneDocumentPath(newWorkspaceId, newDocId, doc.storagePath);
    documentIdBySource.set(doc.id, newDocId);
    replacements.set(doc.id, newDocId);
    if (doc.fileId && newFileId) replacements.set(doc.fileId, newFileId);
    if (doc.storagePath && newStoragePath) replacements.set(doc.storagePath, newStoragePath);
    await copyGcsObject(doc.storagePath, newStoragePath);
    // A simpleslides deck's kit is kept by workspace and id: the clone's deck needs its own to be changed.
    if (doc.format === "simpleslides")
      await carryKit(
        { workspaceId: sourceWorkspaceId, documentId: doc.id },
        { workspaceId: newWorkspaceId, documentId: newDocId },
        doc.storagePath
      );
    await tx.insert(documents).values({
      id: newDocId,
      workspaceId: newWorkspaceId,
      title: doc.title,
      format: doc.format,
      mimeType: doc.mimeType,
      sizeBytes: doc.sizeBytes,
      storagePath: newStoragePath,
      fileId: newFileId,
      uploadedBy: input.userId,
      position: doc.position,
      version: 1,
      createdAt: now,
      updatedAt: now,
      updatedBy: input.userId,
    });
  }

  const sourceWorkspaceSources = await tx
    .select()
    .from(workspaceSources)
    .where(eq(workspaceSources.workspaceId, sourceWorkspaceId))
    .orderBy(asc(workspaceSources.createdAt));

  for (const source of sourceWorkspaceSources) {
    const newSourceId = randomUUID();
    replacements.set(source.id, newSourceId);
    await tx.insert(workspaceSources).values({
      id: newSourceId,
      workspaceId: newWorkspaceId,
      type: source.type,
      reference: remapTemplateJson(source.reference, replacements) as JsonValue,
      title: source.title,
      contentHash: source.contentHash,
      retrievedAt: source.retrievedAt,
      createdAt: source.createdAt,
      savedAt: source.savedAt,
      bodyText: source.bodyText,
      bodyTextFetchedAt: source.bodyTextFetchedAt,
      publishedAt: source.publishedAt,
    });
  }

  const sourceImages = await tx
    .select()
    .from(images)
    .where(eq(images.workspaceId, sourceWorkspaceId))
    .orderBy(asc(images.createdAt));

  for (const image of sourceImages) {
    const newImageId = randomUUID();
    const newGcsPath = imageGcsPath(
      newWorkspaceId,
      newImageId,
      image.mimeType as "image/png" | "image/jpeg" | "image/webp"
    );
    imageIdBySource.set(image.id, newImageId);
    replacements.set(image.id, newImageId);
    replacements.set(image.gcsPath, newGcsPath);
    await copyGcsObject(image.gcsPath, newGcsPath);
    await tx.insert(images).values({
      id: newImageId,
      workspaceId: newWorkspaceId,
      gcsPath: newGcsPath,
      mimeType: image.mimeType,
      sizeBytes: image.sizeBytes,
      widthPx: image.widthPx,
      heightPx: image.heightPx,
      uploadedByUserId: input.userId,
      createdAt: now,
    });
  }

  const sourceExtractions = await tx
    .select()
    .from(pdfExtractions)
    .where(eq(pdfExtractions.workspaceId, sourceWorkspaceId))
    .orderBy(asc(pdfExtractions.extractedAt));

  for (const extraction of sourceExtractions) {
    const documentId = documentIdBySource.get(extraction.documentId);
    if (!documentId) continue;
    const newExtractionId = randomUUID();
    const newGcsPath = clonePdfExtractionPath(newWorkspaceId, newExtractionId, extraction.gcsPath);
    replacements.set(extraction.id, newExtractionId);
    if (extraction.gcsPath && newGcsPath) replacements.set(extraction.gcsPath, newGcsPath);
    await copyGcsObject(extraction.gcsPath, newGcsPath);
    await tx.insert(pdfExtractions).values({
      id: newExtractionId,
      workspaceId: newWorkspaceId,
      documentId,
      pageNumber: extraction.pageNumber,
      bbox: remapTemplateJson(extraction.bbox, replacements) as JsonValue,
      kind: extraction.kind,
      sourceId: extraction.sourceId,
      gcsPath: newGcsPath,
      costUsd: extraction.costUsd,
      extractedBy: input.userId,
      extractedAt: extraction.extractedAt,
    });
  }

  // K4 — one canvas per person: the source workspace's owner's canvas becomes the new owner's.
  const [sourceCanvas] = await tx
    .select({
      blocks: canvasStates.blocks,
      connections: canvasStates.connections,
      viewport: canvasStates.viewport,
    })
    .from(canvasStates)
    .innerJoin(workspaces, eq(workspaces.id, canvasStates.workspaceId))
    .where(
      and(
        eq(canvasStates.workspaceId, sourceWorkspaceId),
        eq(canvasStates.userId, workspaces.ownerId)
      )
    )
    .limit(1);

  if (sourceCanvas) {
    await tx.insert(canvasStates).values({
      workspaceId: newWorkspaceId,
      userId: input.userId,
      blocks: ownedBy(remapTemplateJson(sourceCanvas.blocks, replacements), input.userId),
      connections: remapTemplateJson(sourceCanvas.connections, replacements) as JsonValue,
      viewport: sourceCanvas.viewport,
      version: 1,
      updatedAt: now,
      updatedBy: input.userId,
    });
  }

  const sourceRuns = await tx
    .select()
    .from(moeRuns)
    .where(and(eq(moeRuns.workspaceId, sourceWorkspaceId), isNull(moeRuns.deletedAt)))
    .orderBy(asc(moeRuns.startedAt));

  for (const run of sourceRuns) {
    const newRunId = randomUUID();
    runIdBySource.set(run.id, newRunId);
    replacements.set(run.id, newRunId);
  }

  for (const run of sourceRuns) {
    const newRunId = runIdBySource.get(run.id);
    if (!newRunId) continue;
    await tx.insert(moeRuns).values({
      id: newRunId,
      workspaceId: newWorkspaceId,
      userId: input.userId,
      title: run.title,
      agentId: null,
      modelId: null,
      status: "completed",
      startedAt: run.startedAt,
      endedAt: run.endedAt ?? run.lastMessageAt ?? now,
      lastMessageAt: run.lastMessageAt ?? now,
      totalInputTokens: run.totalInputTokens,
      totalOutputTokens: run.totalOutputTokens,
      totalCacheCreationTokens: run.totalCacheCreationTokens,
      totalCreditsBilled: 0,
      fallbackUsed: run.fallbackUsed,
      stopReason: run.stopReason,
      errorMessage: null,
      lastPersistedFrameId: null,
      templateSourceRunId: input.markRunsAsTemplate ? run.id : null,
      templateImportedAt: input.markRunsAsTemplate ? now : null,
      templateLabelClearedAt: null,
    });
  }

  if (sourceRuns.length > 0) {
    const sourceRunIds = sourceRuns.map((run) => run.id);
    const sourceMessages = await tx
      .select()
      .from(moeMessages)
      // A message a rewind took out of the chat (migration 0122) is not part of the template.
      .where(and(inArray(moeMessages.runId, sourceRunIds), isNull(moeMessages.hiddenAt)))
      .orderBy(asc(moeMessages.runId), asc(moeMessages.sequenceNum));

    for (const message of sourceMessages) {
      const newRunId = runIdBySource.get(message.runId);
      if (!newRunId) continue;
      await tx.insert(moeMessages).values({
        id: randomUUID(),
        runId: newRunId,
        role: message.role,
        segments: remapTemplateJson(message.segments, replacements) as JsonValue,
        toolCalls: remapTemplateJson(message.toolCalls, replacements) as JsonValue,
        sequenceNum: message.sequenceNum,
        createdAt: message.createdAt,
      });
    }

    const sourceMoeSources = await tx
      .select()
      .from(moeSources)
      .where(inArray(moeSources.sessionId, sourceRunIds))
      .orderBy(asc(moeSources.createdAt));

    for (const source of sourceMoeSources) {
      const newRunId = runIdBySource.get(source.sessionId);
      if (!newRunId) continue;
      await tx.insert(moeSources).values({
        id: randomUUID(),
        workspaceId: newWorkspaceId,
        sessionId: newRunId,
        sourceId: source.sourceId,
        url: source.url,
        title: source.title,
        publishedAt: source.publishedAt,
        excerpt: source.excerpt,
        bodyText: source.bodyText,
        readStatus: source.readStatus,
        createdAt: source.createdAt,
      });
    }

    // The figure ledgers go with the source bodies they were read from: the clone's sources hold their figures too.
    const sourceLedgers = await tx
      .select()
      .from(moeSourceFigures)
      .where(inArray(moeSourceFigures.sessionId, sourceRunIds));
    for (const ledger of sourceLedgers) {
      const newRunId = runIdBySource.get(ledger.sessionId);
      if (!newRunId) continue;
      await tx.insert(moeSourceFigures).values({
        id: randomUUID(),
        workspaceId: newWorkspaceId,
        sessionId: newRunId,
        sourceId: ledger.sourceId,
        extractor: ledger.extractor,
        state: ledger.state,
        chars: ledger.chars,
        head: ledger.head,
        figures: ledger.figures,
        createdAt: ledger.createdAt,
      });
    }

    const sourceCitations = await tx
      .select()
      .from(moeCitations)
      .where(inArray(moeCitations.sessionId, sourceRunIds))
      .orderBy(asc(moeCitations.createdAt));

    for (const citation of sourceCitations) {
      const newRunId = runIdBySource.get(citation.sessionId);
      if (!newRunId) continue;
      await tx.insert(moeCitations).values({
        id: randomUUID(),
        workspaceId: newWorkspaceId,
        sessionId: newRunId,
        sourceId: citation.sourceId,
        artifactType: citation.artifactType,
        artifactId: replacements.get(citation.artifactId) ?? citation.artifactId,
        createdAt: citation.createdAt,
      });
    }
  }

  const activeDocumentId =
    sourceDocuments.length > 0 ? (documentIdBySource.get(sourceDocuments[0].id) ?? null) : null;

  return {
    workspace: {
      id: newWorkspaceId,
      name: workspaceName,
      description: workspaceDescription,
    },
    activeDocumentId,
    hasDocuments: sourceDocuments.length > 0,
    clonedRunCount: sourceRuns.length,
  };
}
