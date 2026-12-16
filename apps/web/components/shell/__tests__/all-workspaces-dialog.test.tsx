// @vitest-environment jsdom

/**
 * Home v3 round 2 — "All workspaces" (from the top-bar switcher). Everything the old sidebar workspace list did:
 * every active workspace by folder; Open, Rename, Duplicate, Move to folder (a new folder too), Archive, Delete;
 * folder Rename and Delete; New folder; the "Moe is working here" mark.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type * as SimplesurfaceUi from "@simplesurface/ui";

const { routerPush, pathname, apiFetchImpl, toastMock } = vi.hoisted(() => ({
  routerPush: vi.fn(),
  pathname: { current: "/workspace/a" },
  apiFetchImpl: vi.fn(),
  toastMock: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: routerPush, replace: vi.fn(), back: vi.fn() }),
  usePathname: () => pathname.current,
}));
vi.mock("@/lib/api", () => ({
  ApiUnreachableError: class extends Error {},
  apiFetch: (path: string, init?: RequestInit) => apiFetchImpl(path, init),
  apiUploadFile: vi.fn(),
}));
vi.mock("@simplesurface/ui", async () => {
  const actual = await vi.importActual<typeof SimplesurfaceUi>("@simplesurface/ui");
  return { ...actual, toast: toastMock };
});

import { AllWorkspacesDialog, groupWorkspacesByFolder } from "../all-workspaces-dialog";
import { useCommandsStore } from "@/lib/commands-store";
import { SWITCHER_COPY, WORKSPACE_ACTION_COPY as COPY } from "@/lib/home/home-copy";
import type { Workspace, WorkspaceFolder } from "@simplesurface/shared";

const ws = (id: string, name: string, extra: Partial<Workspace> = {}): Workspace => ({
  id,
  name,
  description: null,
  ownerId: "u1",
  createdAt: "2026-10-01T00:00:00Z",
  updatedAt: "2026-10-01T00:00:00Z",
  status: "active",
  folderId: null,
  position: 0,
  ...extra,
});
const folder = (id: string, name: string, position = 0): WorkspaceFolder => ({
  id,
  userId: "u1",
  name,
  position,
  createdAt: "2026-10-01T00:00:00Z",
  updatedAt: "2026-10-01T00:00:00Z",
});

const WORKSPACES = [
  ws("a", "Kerala ports", { folderId: "f1", position: 0 }),
  ws("b", "Coffee prices", { position: 0 }),
  ws("c", "Heat pumps", {
    position: 1,
    latestRun: { status: "running", lastMessageAt: new Date().toISOString() },
  }),
  ws("z", "Old work", { status: "archived" }),
];
const FOLDERS = [folder("f1", "Clients", 0), folder("f2", "Empty folder", 1)];

function routeApi() {
  apiFetchImpl.mockImplementation(async (path: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (path === "/workspaces" && method === "GET") return WORKSPACES;
    if (path === "/folders" && method === "GET") return FOLDERS;
    if (path === "/folders" && method === "POST") return folder("f-new", "Shipping", 2);
    if (path.endsWith("/duplicate")) return ws("copy", "Coffee prices (copy)");
    return {};
  });
}
const calls = (method: string, path: string) =>
  apiFetchImpl.mock.calls.filter(([p, i]) => p === path && (i?.method ?? "GET") === method);

beforeEach(() => {
  routerPush.mockReset();
  toastMock.mockReset();
  apiFetchImpl.mockReset();
  routeApi();
  pathname.current = "/workspace/a";
  useCommandsStore.getState().reset();
});
afterEach(cleanup);

async function renderOpen() {
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  render(<AllWorkspacesDialog open onOpenChange={vi.fn()} />);
  await screen.findByText("Coffee prices");
  return user;
}
async function rowAction(user: ReturnType<typeof userEvent.setup>, name: string, item: string) {
  await user.click(screen.getByRole("button", { name: COPY.rowActions(name) }));
  await user.click(await screen.findByRole("menuitem", { name: item }));
}

describe("groupWorkspacesByFolder — order (reordering by hand dropped: most recent first, folders A–Z)", () => {
  it("lists workspaces by most recent use within each group, whatever their stored positions", () => {
    const list = [
      ws("old", "Old", { position: 0, lastActivityAt: "2026-10-01T00:00:00Z" }),
      ws("new", "New", { position: 2, lastActivityAt: "2026-10-21T00:00:00Z" }),
      ws("mid", "Mid", { position: 1, lastActivityAt: "2026-10-10T00:00:00Z" }),
    ];
    expect(groupWorkspacesByFolder(list, [])[0]!.workspaces.map((w) => w.id)).toEqual([
      "new",
      "mid",
      "old",
    ]);
  });

  it("lists folders A–Z, case-insensitive and number-aware, whatever their stored positions", () => {
    const folders = [
      folder("f1", "client 10", 0),
      folder("f2", "Archive", 3),
      folder("f3", "Client 2", 1),
      folder("f4", "beta", 2),
    ];
    expect(groupWorkspacesByFolder([], folders).map((g) => g.folder?.name ?? null)).toEqual([
      "Archive",
      "beta",
      "Client 2",
      "client 10",
    ]);
  });

  it("folders in order (empty ones too), then the workspaces in no folder; archived left out", () => {
    const groups = groupWorkspacesByFolder(WORKSPACES, [FOLDERS[1]!, FOLDERS[0]!]);
    expect(groups.map((g) => [g.folder?.name ?? null, g.workspaces.map((w) => w.name)])).toEqual([
      ["Clients", ["Kerala ports"]],
      ["Empty folder", []],
      [null, ["Coffee prices", "Heat pumps"]],
    ]);
  });
});

describe("AllWorkspacesDialog", () => {
  it("lists every active workspace by folder, marks the open one and where Moe is working", async () => {
    await renderOpen();
    const groups = screen.getAllByTestId("all-workspaces-group");
    expect(groups.map((g) => g.getAttribute("aria-label"))).toEqual([
      "Clients",
      "Empty folder",
      COPY.noFolder,
    ]);
    expect(within(groups[0]!).getByText("Kerala ports")).toBeDefined();
    expect(within(groups[0]!).getByText(COPY.current)).toBeDefined();
    expect(screen.queryByText("Old work")).toBeNull();
    const heat = screen.getByText("Heat pumps").closest("li")!;
    expect(within(heat).getByTestId("switcher-working")).toBeDefined();
  });

  it("opens a workspace", async () => {
    const user = await renderOpen();
    await user.click(screen.getByText("Coffee prices"));
    expect(routerPush).toHaveBeenCalledWith("/workspace/b");
  });

  it("renames a workspace in our own dialog", async () => {
    const user = await renderOpen();
    await rowAction(user, "Coffee prices", COPY.renameItem);
    const input = await screen.findByTestId("rename-workspace-dialog-input");
    await user.clear(input);
    await user.type(input, "Coffee futures{Enter}");
    await waitFor(() => expect(calls("PATCH", "/workspaces/b")).toHaveLength(1));
    expect(JSON.parse(calls("PATCH", "/workspaces/b")[0]![1].body)).toEqual({
      name: "Coffee futures",
    });
  });

  it("duplicates a workspace and opens the copy", async () => {
    const user = await renderOpen();
    await rowAction(user, "Coffee prices", COPY.duplicate);
    await waitFor(() => expect(routerPush).toHaveBeenCalledWith("/workspace/copy"));
    expect(calls("POST", "/workspaces/b/duplicate")).toHaveLength(1);
  });

  it("moves a workspace into a folder (the same reorder call the drag used)", async () => {
    const user = await renderOpen();
    await rowAction(user, "Coffee prices", COPY.moveToFolder);
    const picker = await screen.findByTestId("move-to-folder-dialog");
    await user.click(within(picker).getByRole("button", { name: "Clients" }));
    await waitFor(() => expect(calls("POST", "/workspaces/reorder")).toHaveLength(1));
    expect(JSON.parse(calls("POST", "/workspaces/reorder")[0]![1].body)).toEqual({
      orderedIds: ["a", "b"],
      folderId: "f1",
    });
    expect(toastMock).toHaveBeenCalledWith(COPY.moved("Coffee prices", "Clients"));
  });

  it("moves a workspace out of its folder", async () => {
    const user = await renderOpen();
    await rowAction(user, "Kerala ports", COPY.moveToFolder);
    const picker = await screen.findByTestId("move-to-folder-dialog");
    await user.click(within(picker).getByRole("button", { name: COPY.noFolder }));
    await waitFor(() => expect(calls("POST", "/workspaces/reorder")).toHaveLength(1));
    expect(JSON.parse(calls("POST", "/workspaces/reorder")[0]![1].body)).toEqual({
      orderedIds: ["b", "c", "a"],
      folderId: null,
    });
    expect(toastMock).toHaveBeenCalledWith(COPY.movedOut("Kerala ports"));
  });

  it("moves a workspace into a new folder", async () => {
    const user = await renderOpen();
    await rowAction(user, "Coffee prices", COPY.moveToFolder);
    const picker = await screen.findByTestId("move-to-folder-dialog");
    await user.click(within(picker).getByRole("button", { name: `${COPY.newFolder}…` }));
    await user.type(await screen.findByTestId("new-folder-name-input"), "Shipping");
    await user.click(screen.getByTestId("new-folder-submit"));
    await waitFor(() => expect(calls("POST", "/workspaces/reorder")).toHaveLength(1));
    expect(JSON.parse(calls("POST", "/folders")[0]![1].body)).toEqual({ name: "Shipping" });
    expect(JSON.parse(calls("POST", "/workspaces/reorder")[0]![1].body)).toEqual({
      orderedIds: ["b"],
      folderId: "f-new",
    });
  });

  it("archives a workspace", async () => {
    const user = await renderOpen();
    await rowAction(user, "Coffee prices", COPY.archive);
    await waitFor(() => expect(calls("PATCH", "/workspaces/b/archive")).toHaveLength(1));
    expect(toastMock).toHaveBeenCalledWith(
      COPY.archived("Coffee prices"),
      expect.objectContaining({ action: expect.objectContaining({ label: COPY.undo }) })
    );
    // Another workspace: you stay where you are.
    expect(routerPush).not.toHaveBeenCalledWith("/dashboard");
  });

  it("archiving the open workspace goes Home, as Delete does", async () => {
    const user = await renderOpen();
    await rowAction(user, "Kerala ports", COPY.archive);
    await waitFor(() => expect(calls("PATCH", "/workspaces/a/archive")).toHaveLength(1));
    await waitFor(() => expect(routerPush).toHaveBeenCalledWith("/dashboard"));
  });

  it("deletes a workspace only after our own confirm; another workspace leaves you where you are", async () => {
    const user = await renderOpen();
    await rowAction(user, "Coffee prices", COPY.deleteItem);
    const confirm = await screen.findByTestId("delete-workspace-confirm");
    expect(calls("DELETE", "/workspaces/b")).toHaveLength(0);
    await user.click(within(confirm).getByTestId("delete-workspace-confirm-confirm"));
    await waitFor(() => expect(calls("DELETE", "/workspaces/b")).toHaveLength(1));
    expect(routerPush).not.toHaveBeenCalledWith("/dashboard");
  });

  it("deleting the open workspace goes Home", async () => {
    const user = await renderOpen();
    await rowAction(user, "Kerala ports", COPY.deleteItem);
    await user.click(await screen.findByTestId("delete-workspace-confirm-confirm"));
    await waitFor(() => expect(routerPush).toHaveBeenCalledWith("/dashboard"));
  });

  it("renames and deletes a folder", async () => {
    const user = await renderOpen();
    await user.click(screen.getByRole("button", { name: COPY.folderActions("Clients") }));
    await user.click(await screen.findByRole("menuitem", { name: COPY.renameFolder }));
    const input = await screen.findByTestId("rename-folder-dialog-input");
    await user.clear(input);
    await user.type(input, "Key clients{Enter}");
    await waitFor(() => expect(calls("PATCH", "/folders/f1")).toHaveLength(1));

    await user.click(screen.getByRole("button", { name: COPY.folderActions("Clients") }));
    await user.click(await screen.findByRole("menuitem", { name: COPY.deleteFolder }));
    await user.click(await screen.findByTestId("delete-folder-confirm-confirm"));
    await waitFor(() => expect(calls("DELETE", "/folders/f1")).toHaveLength(1));
  });

  it("makes a new folder from the header", async () => {
    const user = await renderOpen();
    await user.click(screen.getByTestId("all-workspaces-new-folder"));
    await user.type(await screen.findByTestId("new-folder-name-input"), "Shipping");
    await user.click(screen.getByTestId("new-folder-submit"));
    await waitFor(() => expect(calls("POST", "/folders")).toHaveLength(1));
    expect(calls("POST", "/workspaces/reorder")).toHaveLength(0);
  });

  it("a failed action says so in plain words", async () => {
    apiFetchImpl.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === "/workspaces/b/archive")
        throw Object.assign(new Error("HTTP 500"), { status: 500 });
      if (path === "/workspaces" && !init?.method) return WORKSPACES;
      if (path === "/folders" && !init?.method) return FOLDERS;
      return {};
    });
    const user = await renderOpen();
    await rowAction(user, "Coffee prices", COPY.archive);
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(COPY.failed("archive the workspace"))
    );
  });

  it("a list that failed to load says so and offers Try again (the old sidebar's Retry)", async () => {
    let fail = true;
    apiFetchImpl.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === "/workspaces" && !init?.method) {
        if (fail) throw new Error("HTTP 500");
        return WORKSPACES;
      }
      if (path === "/folders" && !init?.method) return FOLDERS;
      return {};
    });
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<AllWorkspacesDialog open onOpenChange={vi.fn()} />);
    await screen.findByText(SWITCHER_COPY.loadFailed);
    fail = false;
    await user.click(screen.getByRole("button", { name: SWITCHER_COPY.tryAgain }));
    expect(await screen.findByText("Coffee prices")).toBeDefined();
  });

  it("after Rename closes, focus goes back to the row's ⋯ that opened it (review N-5)", async () => {
    const user = await renderOpen();
    const opener = screen.getByRole("button", { name: COPY.rowActions("Coffee prices") });
    await user.click(opener);
    await user.click(await screen.findByRole("menuitem", { name: COPY.renameItem }));
    await screen.findByTestId("rename-workspace-dialog-input");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByTestId("rename-workspace-dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it("after New folder closes, focus goes back to the New folder button, inside the dialog (walk H5)", async () => {
    const user = await renderOpen();
    const opener = screen.getByTestId("all-workspaces-new-folder");
    await user.click(opener);
    await screen.findByTestId("new-folder-name-input");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByTestId("new-folder-dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it("a refresh that fails keeps the list and shows a quiet Couldn't refresh line with Try again (walk H8)", async () => {
    const user = await renderOpen();
    apiFetchImpl.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === "/workspaces" && !init?.method) throw new Error("Couldn't reach Simplesurface.");
      if (path === "/folders" && !init?.method) return FOLDERS;
      return {};
    });
    await act(async () => {
      await useCommandsStore.getState().invalidateWorkspaces();
    });
    expect(screen.getByText("Coffee prices")).toBeDefined();
    const line = screen.getByTestId("all-workspaces-refresh-failed");
    expect(line.textContent).toContain(SWITCHER_COPY.refreshFailed);
    expect(screen.queryByText(SWITCHER_COPY.loadFailed)).toBeNull();
    routeApi();
    await user.click(within(line).getByRole("button", { name: SWITCHER_COPY.tryAgain }));
    await waitFor(() => expect(screen.queryByTestId("all-workspaces-refresh-failed")).toBeNull());
    expect(screen.getByText("Coffee prices")).toBeDefined();
  });
});

describe("collaboration — the people marker and by-line on shared workspaces (real people, K3)", () => {
  const withCollab = (collab: boolean) => {
    const base = apiFetchImpl.getMockImplementation()!;
    apiFetchImpl.mockImplementation(async (path: string, init?: RequestInit) =>
      path === "/workspaces" && (init?.method ?? "GET") === "GET"
        ? WORKSPACES.map((w, i) => ({
            ...w,
            features: { collab },
            // The first is someone else's, shared with you; the rest are yours alone.
            ...(collab
              ? i === 0
                ? { role: "editor", people: { count: 2, ownerName: "Priya Rao" } }
                : { role: "owner", people: { count: 1, ownerName: "Me" } }
              : {}),
          }))
        : path === "/workspaces/collab-lines"
          ? { lines: {} }
          : base(path, init)
    );
  };

  it("adds nothing while the switch is off", async () => {
    withCollab(false);
    await renderOpen();
    expect(document.querySelectorAll('[data-testid^="collab-"]')).toHaveLength(0);
  });

  it("with the switch on: only the shared workspace's row carries them", async () => {
    withCollab(true);
    await renderOpen();
    expect(await screen.findAllByTestId("collab-row-marks")).toHaveLength(1);
    expect(screen.getByTestId("collab-byline").textContent).toBe("Priya's");
  });
});
