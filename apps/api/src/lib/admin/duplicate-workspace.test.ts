import { beforeEach, describe, expect, it, vi } from "vitest";

import { cloneWorkspaceFromSource } from "../workspace-template-clone.js";
import { duplicateWorkspaceForUser } from "./duplicate-workspace.js";

vi.mock("../../db/index.js", () => ({
  adminDb: { kind: "admin-db" },
}));

vi.mock("../workspace-template-clone.js", () => ({
  cloneWorkspaceFromSource: vi.fn(),
}));

describe("duplicateWorkspaceForUser", () => {
  beforeEach(() => {
    vi.mocked(cloneWorkspaceFromSource).mockReset();
  });

  it("clones directly from the source workspace without using template provenance", async () => {
    vi.mocked(cloneWorkspaceFromSource).mockResolvedValue({
      workspace: {
        id: "copy-ws",
        name: "Source Copy",
        description: "Source description",
      },
      activeDocumentId: null,
      hasDocuments: false,
      clonedRunCount: 0,
    });

    await duplicateWorkspaceForUser({
      sourceWorkspaceId: "source-ws",
      sourceName: "Source",
      sourceDescription: "Source description",
      userId: "user-1",
      orgId: "org-1",
    });

    expect(cloneWorkspaceFromSource).toHaveBeenCalledWith(
      { kind: "admin-db" },
      {
        sourceWorkspaceId: "source-ws",
        userId: "user-1",
        orgId: "org-1",
        name: "Source Copy",
        description: "Source description",
        markRunsAsTemplate: false,
      }
    );
  });
});
