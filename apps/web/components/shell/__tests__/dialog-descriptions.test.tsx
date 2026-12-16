// @vitest-environment jsdom

/**
 * Walk H6 — Radix warns "Missing `Description` or `aria-describedby={undefined}` for {DialogContent}" when a
 * dialog points aria-describedby at a description that isn't there. Each of our Home v3 dialogs either has a
 * description or says it has none.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => "/workspace/w1",
}));
vi.mock("@/lib/api", () => ({
  ApiUnreachableError: class extends Error {},
  // Each list in the shape its route answers with: /workspace-templates is { templates }, the others a plain list.
  apiFetch: vi.fn(async (path: string) =>
    path === "/workspace-templates" ? { templates: [] } : []
  ),
  apiUploadFile: vi.fn(),
}));

import { NameDialog } from "../name-dialog";
import { NewFolderDialog } from "../new-folder-dialog";
import { MoveDocumentDialog } from "../move-document-dialog";
import { AllWorkspacesDialog } from "../all-workspaces-dialog";
import { ArchivedDialog, BinDialog, TemplatesDialog } from "../workspace-library-dialogs";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";

let warn: ReturnType<typeof vi.spyOn>;
const missingDescription = () =>
  warn.mock.calls.filter(([m]) => String(m).includes("Missing `Description`"));

beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  warn.mockRestore();
});

const noop = () => {};

describe("dialog descriptions (walk H6)", () => {
  const cases: [string, () => React.ReactElement][] = [
    [
      "Rename",
      () => (
        <NameDialog
          open
          onOpenChange={noop}
          title="Rename workspace"
          label="Workspace name"
          initialName="Kerala"
          onSave={noop}
        />
      ),
    ],
    ["New folder", () => <NewFolderDialog open onOpenChange={noop} onCreate={noop} />],
    [
      "Confirm without a description",
      () => (
        <ConfirmDialog open title="Delete" confirmLabel="Delete" onConfirm={noop} onCancel={noop} />
      ),
    ],
    [
      "Confirm with a description",
      () => (
        <ConfirmDialog
          open
          title="Delete"
          description="It goes for good."
          confirmLabel="Delete"
          onConfirm={noop}
          onCancel={noop}
        />
      ),
    ],
    [
      "Move to…",
      () => (
        <MoveDocumentDialog
          doc={{ documentId: "d1", sourceWorkspaceId: "w1", title: "a.pdf" }}
          onClose={noop}
        />
      ),
    ],
    ["All workspaces", () => <AllWorkspacesDialog open onOpenChange={noop} />],
    ["Templates", () => <TemplatesDialog open onOpenChange={noop} />],
    ["Archived", () => <ArchivedDialog open onOpenChange={noop} />],
    ["Bin", () => <BinDialog open onOpenChange={noop} initialWorkspaceId={null} />],
  ];

  for (const [name, el] of cases) {
    it(`${name}: no missing-description warning`, async () => {
      render(el());
      await new Promise((r) => setTimeout(r, 0));
      expect(missingDescription()).toEqual([]);
    });
  }
});
