// @vitest-environment jsdom

/**
 * Home v3 — the top-bar workspace switcher and the account menu's
 * balance / Add funds / Bin entries.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type * as SimplesurfaceUi from "@simplesurface/ui";

const toastMock = vi.hoisted(() => vi.fn());
vi.mock("@simplesurface/ui", async () => {
  const actual = await vi.importActual<typeof SimplesurfaceUi>("@simplesurface/ui");
  return { ...actual, toast: toastMock };
});

const { pathname, routerPush, apiFetchImpl, fetchSessions, store, wsStore } = vi.hoisted(() => ({
  pathname: { current: "/dashboard" },
  routerPush: vi.fn(),
  apiFetchImpl: vi.fn(),
  fetchSessions: vi.fn(),
  store: {
    workspaces: [] as {
      id: string;
      name: string;
      updatedAt: string;
      latestRun?: { status: string; lastMessageAt: string } | null;
    }[],
    loadWorkspaces: () => Promise.resolve([]),
    invalidateWorkspaces: vi.fn(() => Promise.resolve()),
    workspacesStatus: "ok",
    folders: [],
    invalidateFolders: vi.fn(() => Promise.resolve()),
  },
  wsStore: {
    activeWorkspace: null as { id: string; name: string } | null,
    setActiveWorkspace: vi.fn(),
  },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: routerPush, replace: vi.fn(), back: vi.fn() }),
  usePathname: () => pathname.current,
}));
vi.mock("@/lib/api", () => ({
  ApiUnreachableError: class ApiUnreachableError extends Error {},
  apiFetch: (path: string, init?: RequestInit) => apiFetchImpl(path, init),
  apiUploadFile: vi.fn(),
}));
vi.mock("@/lib/sessions-api", () => ({ fetchSessions }));
vi.mock("@/lib/commands-store", () => {
  const useCommandsStore = (sel: (s: typeof store) => unknown) => sel(store);
  useCommandsStore.getState = () => store;
  return { useCommandsStore };
});
vi.mock("@/lib/workspace-store", () => {
  const useWorkspaceStore = (sel: (s: typeof wsStore) => unknown) => sel(wsStore);
  useWorkspaceStore.getState = () => wsStore;
  return { useWorkspaceStore, dropWorkspaceLayout: vi.fn() };
});

import { WorkspaceSwitcher, switcherLabel } from "../workspace-switcher";
import { SWITCHER_COPY, WORKSPACE_ACTION_COPY } from "@/lib/home/home-copy";

beforeEach(() => {
  pathname.current = "/dashboard";
  routerPush.mockReset();
  apiFetchImpl.mockReset();
  fetchSessions.mockReset();
  fetchSessions.mockResolvedValue({ runs: [] });
  store.workspaces = [];
  store.invalidateWorkspaces.mockClear();
  wsStore.activeWorkspace = null;
});
afterEach(cleanup);

async function openMenu() {
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  await user.click(screen.getByTestId("workspace-switcher"));
  return user;
}

describe("switcherLabel", () => {
  it("Home on /dashboard, the workspace's name inside one, 'Workspaces' elsewhere", () => {
    expect(switcherLabel("/dashboard", null)).toBe("Home");
    expect(switcherLabel("/workspace/w1", "EV charging India")).toBe("EV charging India");
    expect(switcherLabel("/settings/billing", null)).toBe(SWITCHER_COPY.otherLabel);
  });
});

describe("WorkspaceSwitcher", () => {
  it("lists Home, Find, Recent (newest first), New workspace, From a template, All workspaces, Archived", async () => {
    store.workspaces = [
      { id: "a", name: "Older", updatedAt: "2026-10-01T00:00:00Z" },
      { id: "b", name: "Newer", updatedAt: "2026-10-20T00:00:00Z" },
    ];
    render(<WorkspaceSwitcher onFind={vi.fn()} />);
    expect(screen.getByTestId("workspace-switcher").textContent).toContain("Home");
    await openMenu();
    const items = screen.getAllByRole("menuitem").map((el) => el.textContent?.trim());
    expect(items).toEqual([
      "Home",
      "Find a workspace",
      "Newer",
      "Older",
      "New workspace",
      "From a template…",
      "All workspaces…",
      "Archived",
    ]);
    // On Home there is no open workspace, so no Rename / Archive / Delete.
    expect(screen.queryByTestId("switcher-current-name")).toBeNull();
  });

  it("a long workspace name truncates, with the full name as the tooltip", () => {
    pathname.current = "/workspace/w1";
    const long = "Cold-chain logistics in India and Southeast Asia 2026 to 2030";
    wsStore.activeWorkspace = { id: "w1", name: long };
    render(<WorkspaceSwitcher onFind={vi.fn()} />);
    const trigger = screen.getByTestId("workspace-switcher");
    expect(trigger.getAttribute("title")).toBe(long);
    expect(trigger.className).toContain("min-w-0");
    expect(trigger.querySelector("span")!.className).toContain("truncate");
  });

  it("top bar B: New workspace says so in the name slot straight away, until the new workspace is open", async () => {
    pathname.current = "/workspace/w1";
    wsStore.activeWorkspace = { id: "w1", name: "Q4 plan" };
    let answer: (v: unknown) => void = () => {};
    apiFetchImpl.mockImplementation((path: string, init?: RequestInit) =>
      path === "/workspaces" && init?.method === "POST"
        ? new Promise((resolve) => (answer = resolve))
        : Promise.resolve([])
    );
    const view = render(<WorkspaceSwitcher onFind={vi.fn()} />);
    const user = await openMenu();
    await user.click(screen.getByRole("menuitem", { name: "New workspace" }));
    // The menu has closed; the POST is still out. The slot already says what is happening.
    const trigger = screen.getByTestId("workspace-switcher");
    expect(trigger.textContent).toBe(SWITCHER_COPY.creating);
    expect(trigger.getAttribute("aria-busy")).toBe("true");
    expect(screen.getByTestId("switcher-creating")).toBeTruthy();
    answer({ id: "w2", name: "Untitled" });
    await waitFor(() => expect(routerPush).toHaveBeenCalledWith("/workspace/w2"));
    // Navigating, but the new workspace isn't open yet: still "Creating workspace…".
    expect(trigger.textContent).toBe(SWITCHER_COPY.creating);
    // The new workspace is open: its name shows.
    pathname.current = "/workspace/w2";
    wsStore.activeWorkspace = { id: "w2", name: "Untitled" };
    view.rerender(<WorkspaceSwitcher onFind={vi.fn()} />);
    await waitFor(() => expect(trigger.textContent).toBe("Untitled"));
    expect(trigger.getAttribute("aria-busy")).toBeNull();
  });

  it("top bar B: a failed New workspace puts the name back", async () => {
    pathname.current = "/workspace/w1";
    wsStore.activeWorkspace = { id: "w1", name: "Q4 plan" };
    apiFetchImpl.mockImplementation((path: string, init?: RequestInit) =>
      path === "/workspaces" && init?.method === "POST"
        ? Promise.reject(new Error("Couldn't create the workspace."))
        : Promise.resolve([])
    );
    render(<WorkspaceSwitcher onFind={vi.fn()} />);
    const user = await openMenu();
    await user.click(screen.getByRole("menuitem", { name: "New workspace" }));
    await waitFor(() => expect(toastMock).toHaveBeenCalled());
    expect(screen.getByTestId("workspace-switcher").textContent).toBe("Q4 plan");
  });

  it("a recent workspace navigates there", async () => {
    store.workspaces = [{ id: "a", name: "Coffee", updatedAt: "2026-10-01T00:00:00Z" }];
    render(<WorkspaceSwitcher onFind={vi.fn()} />);
    const user = await openMenu();
    await user.click(screen.getByRole("menuitem", { name: "Coffee" }));
    expect(routerPush).toHaveBeenCalledWith("/workspace/a");
  });

  it("Find a workspace opens the search palette", async () => {
    const onFind = vi.fn();
    render(<WorkspaceSwitcher onFind={onFind} />);
    const user = await openMenu();
    await user.click(screen.getByRole("menuitem", { name: "Find a workspace" }));
    expect(onFind).toHaveBeenCalled();
  });

  it("pulses only where Moe's latest run is live, from the one list (no request per workspace)", async () => {
    const recentIso = new Date().toISOString();
    store.workspaces = [
      {
        id: "live",
        name: "Live one",
        updatedAt: "2026-10-20T00:00:00Z",
        latestRun: { status: "running", lastMessageAt: recentIso },
      },
      {
        id: "idle",
        name: "Idle one",
        updatedAt: "2026-10-19T00:00:00Z",
        latestRun: { status: "completed", lastMessageAt: recentIso },
      },
    ];
    render(<WorkspaceSwitcher onFind={vi.fn()} />);
    await openMenu();
    expect(screen.getAllByTestId("switcher-working")).toHaveLength(1);
    expect(
      screen
        .getByRole("menuitem", { name: /Live one/ })
        .querySelector("[data-testid=switcher-working]")
    ).not.toBeNull();
    expect(store.invalidateWorkspaces).toHaveBeenCalledTimes(1);
    expect(fetchSessions).not.toHaveBeenCalled();
  });

  it("Archived lists archived workspaces with Unarchive (they stay reachable)", async () => {
    apiFetchImpl.mockImplementation(async (path: string) => {
      if (path === "/workspaces?status=archived")
        return [{ id: "z", name: "Old project", updatedAt: "2026-01-01T00:00:00Z" }];
      if (path === "/workspaces/z/unarchive") return {};
      throw new Error(path);
    });
    render(<WorkspaceSwitcher onFind={vi.fn()} />);
    const user = await openMenu();
    await user.click(screen.getByRole("menuitem", { name: "Archived" }));
    await waitFor(() => screen.getByText("Old project"));
    // Walk P2 — a visible close button, besides Esc.
    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Unarchive Old project" }));
    await waitFor(() => expect(screen.queryByText("Old project")).toBeNull());
    expect(apiFetchImpl).toHaveBeenCalledWith("/workspaces/z/unarchive", { method: "PATCH" });
  });

  it("From a template lists templates and starts a workspace from one", async () => {
    apiFetchImpl.mockImplementation(async (path: string) => {
      if (path === "/workspace-templates")
        return { templates: [{ id: "t1", name: "Market Entry & Expansion", category: null }] };
      if (path === "/workspace-templates/t1/instantiate")
        return { workspace: { id: "ws-t" }, activeDocumentId: null, hasDocuments: false };
      throw new Error(path);
    });
    render(<WorkspaceSwitcher onFind={vi.fn()} />);
    const user = await openMenu();
    await user.click(screen.getByRole("menuitem", { name: "From a template…" }));
    await user.click(await screen.findByRole("button", { name: /Market Entry & Expansion/ }));
    await waitFor(() => expect(routerPush).toHaveBeenCalledWith("/workspace/ws-t"));
  });
});

describe("WorkspaceSwitcher — round 2: the open workspace's own actions", () => {
  beforeEach(() => {
    pathname.current = "/workspace/w1";
    wsStore.activeWorkspace = { id: "w1", name: "Kerala ports" };
    store.workspaces = [{ id: "w1", name: "Kerala ports", updatedAt: "2026-10-20T00:00:00Z" }];
    apiFetchImpl.mockResolvedValue({});
  });

  it("under the workspace's name: Rename, Archive, Delete; then the usual items and All workspaces", async () => {
    render(<WorkspaceSwitcher onFind={vi.fn()} />);
    await openMenu();
    expect(screen.getByTestId("switcher-current-name").textContent).toBe("Kerala ports");
    const items = screen.getAllByRole("menuitem").map((el) => el.textContent?.trim());
    expect(items.slice(0, 3)).toEqual([
      SWITCHER_COPY.rename,
      SWITCHER_COPY.archive,
      SWITCHER_COPY.delete,
    ]);
    expect(items).toContain(SWITCHER_COPY.allWorkspacesItem);
  });

  it("Rename opens our dialog and renames; the open workspace's name follows", async () => {
    render(<WorkspaceSwitcher onFind={vi.fn()} />);
    const user = await openMenu();
    await user.click(screen.getByRole("menuitem", { name: SWITCHER_COPY.rename }));
    const input = await screen.findByTestId("rename-workspace-dialog-input");
    await user.clear(input);
    await user.type(input, "Kerala ports 2026{Enter}");
    await waitFor(() =>
      expect(apiFetchImpl).toHaveBeenCalledWith("/workspaces/w1", {
        method: "PATCH",
        body: JSON.stringify({ name: "Kerala ports 2026" }),
      })
    );
    expect(wsStore.setActiveWorkspace).toHaveBeenCalledWith({
      id: "w1",
      name: "Kerala ports 2026",
    });
  });

  it("Archive archives the open workspace and goes Home, like Delete, with an Undo that unarchives (review S-6)", async () => {
    toastMock.mockReset();
    render(<WorkspaceSwitcher onFind={vi.fn()} />);
    const user = await openMenu();
    await user.click(screen.getByRole("menuitem", { name: SWITCHER_COPY.archive }));
    await waitFor(() =>
      expect(apiFetchImpl).toHaveBeenCalledWith("/workspaces/w1/archive", { method: "PATCH" })
    );
    await waitFor(() => expect(routerPush).toHaveBeenCalledWith("/dashboard"));
    const [message, options] = toastMock.mock.calls.find(
      ([m]) => m === WORKSPACE_ACTION_COPY.archived("Kerala ports")
    )!;
    expect(message).toBe("Archived Kerala ports");
    expect(options.action.label).toBe(WORKSPACE_ACTION_COPY.undo);
    // Walk H4 — it stays about 8 s, long enough to reach Undo.
    expect(options.duration).toBe(8000);
    options.action.onClick();
    await waitFor(() =>
      expect(apiFetchImpl).toHaveBeenCalledWith("/workspaces/w1/unarchive", { method: "PATCH" })
    );
  });

  it("Delete asks first in our own dialog, then deletes and goes Home", async () => {
    render(<WorkspaceSwitcher onFind={vi.fn()} />);
    const user = await openMenu();
    await user.click(screen.getByRole("menuitem", { name: SWITCHER_COPY.delete }));
    const confirm = await screen.findByTestId("delete-workspace-confirm");
    expect(confirm.textContent).toContain(WORKSPACE_ACTION_COPY.deleteTitle("Kerala ports"));
    expect(apiFetchImpl).not.toHaveBeenCalledWith("/workspaces/w1", { method: "DELETE" });
    await user.click(screen.getByTestId("delete-workspace-confirm-confirm"));
    await waitFor(() =>
      expect(apiFetchImpl).toHaveBeenCalledWith("/workspaces/w1", { method: "DELETE" })
    );
    expect(routerPush).toHaveBeenCalledWith("/dashboard");
  });

  it("Delete, then Cancel, deletes nothing", async () => {
    render(<WorkspaceSwitcher onFind={vi.fn()} />);
    const user = await openMenu();
    await user.click(screen.getByRole("menuitem", { name: SWITCHER_COPY.delete }));
    await user.click(await screen.findByTestId("delete-workspace-confirm-cancel"));
    expect(apiFetchImpl).not.toHaveBeenCalledWith("/workspaces/w1", { method: "DELETE" });
  });

  it("All workspaces opens the one dialog", async () => {
    render(<WorkspaceSwitcher onFind={vi.fn()} />);
    const user = await openMenu();
    await user.click(screen.getByRole("menuitem", { name: SWITCHER_COPY.allWorkspacesItem }));
    expect(await screen.findByTestId("all-workspaces-dialog")).toBeDefined();
  });

  it("a Recent list that failed to load offers Try again, and the menu stays open", async () => {
    store.workspaces = [];
    (store as { workspacesStatus: string }).workspacesStatus = "error";
    try {
      render(<WorkspaceSwitcher onFind={vi.fn()} />);
      const user = await openMenu();
      expect(screen.getByText(SWITCHER_COPY.loadFailed)).toBeDefined();
      store.invalidateWorkspaces.mockClear();
      await user.click(screen.getByTestId("switcher-retry"));
      expect(store.invalidateWorkspaces).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("switcher-retry")).toBeDefined();
    } finally {
      (store as { workspacesStatus: string }).workspacesStatus = "ok";
    }
  });

  it("the empty Recent text waits for the list: nothing while it loads, 'No workspaces yet' once loaded empty (walk 10 Nov)", async () => {
    store.workspaces = [];
    try {
      for (const status of ["idle", "loading"]) {
        (store as { workspacesStatus: string }).workspacesStatus = status;
        const { unmount } = render(<WorkspaceSwitcher onFind={vi.fn()} />);
        await openMenu();
        expect(screen.queryByText(SWITCHER_COPY.noRecent)).toBeNull();
        unmount();
      }
      (store as { workspacesStatus: string }).workspacesStatus = "ok";
      render(<WorkspaceSwitcher onFind={vi.fn()} />);
      await openMenu();
      expect(screen.getByText(SWITCHER_COPY.noRecent)).toBeDefined();
    } finally {
      (store as { workspacesStatus: string }).workspacesStatus = "ok";
    }
  });

  it("after Rename closes, focus goes back to the switcher button (review N-5)", async () => {
    pathname.current = "/workspace/w1";
    wsStore.activeWorkspace = { id: "w1", name: "Kerala ports" };
    render(<WorkspaceSwitcher onFind={vi.fn()} />);
    const user = await openMenu();
    await user.click(screen.getByRole("menuitem", { name: SWITCHER_COPY.rename }));
    await screen.findByTestId("rename-workspace-dialog-input");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByTestId("rename-workspace-dialog")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByTestId("workspace-switcher"))
    );
  });

  it("after Archived workspaces closes, focus goes back to the switcher button (walk H5)", async () => {
    apiFetchImpl.mockResolvedValue([]);
    render(<WorkspaceSwitcher onFind={vi.fn()} />);
    const user = await openMenu();
    await user.click(screen.getByRole("menuitem", { name: "Archived" }));
    await screen.findByTestId("archived-dialog");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByTestId("archived-dialog")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByTestId("workspace-switcher"))
    );
  });

  it("a refresh that fails keeps Recent and adds a quiet Couldn't refresh line (walk H8)", async () => {
    store.workspaces = [{ id: "a", name: "Coffee", updatedAt: "2026-10-01T00:00:00Z" }];
    (store as { workspacesStatus: string }).workspacesStatus = "error";
    try {
      render(<WorkspaceSwitcher onFind={vi.fn()} />);
      const user = await openMenu();
      expect(screen.getByRole("menuitem", { name: "Coffee" })).toBeDefined();
      const line = screen.getByTestId("switcher-refresh-failed");
      expect(line.textContent).toBe(`${SWITCHER_COPY.refreshFailed}${SWITCHER_COPY.tryAgain}`);
      store.invalidateWorkspaces.mockClear();
      await user.click(line);
      expect(store.invalidateWorkspaces).toHaveBeenCalledTimes(1);
    } finally {
      (store as { workspacesStatus: string }).workspacesStatus = "ok";
    }
  });
});

describe("collaboration — the people marker and the by-line on shared workspaces (real people, K3)", () => {
  const rows = (collab: boolean) => [
    {
      id: "w1",
      name: "EV charging",
      updatedAt: "2026-10-20T00:00:00Z",
      role: "editor",
      features: { collab },
      ...(collab ? { people: { count: 4, ownerName: "Priya Rao" } } : {}),
    },
    {
      id: "w2",
      name: "Other",
      updatedAt: "2026-10-01T00:00:00Z",
      role: "owner",
      features: { collab },
      ...(collab ? { people: { count: 1, ownerName: "Me" } } : {}),
    },
  ];

  it("adds nothing while the switch is off", async () => {
    pathname.current = "/workspace/w1";
    wsStore.activeWorkspace = { id: "w1", name: "EV charging" };
    store.workspaces = rows(false);
    render(<WorkspaceSwitcher onFind={vi.fn()} />);
    await openMenu();
    expect(document.querySelectorAll('[data-testid^="collab-"]')).toHaveLength(0);
  });

  it("with the switch on: a shared workspace carries the marker and Priya's by-line, a solo one nothing", async () => {
    pathname.current = "/workspace/w1";
    wsStore.activeWorkspace = { id: "w1", name: "EV charging" };
    store.workspaces = rows(true);
    render(<WorkspaceSwitcher onFind={vi.fn()} />);
    await openMenu();
    expect(screen.getAllByTestId("collab-row-marks")).toHaveLength(1);
    expect(screen.getByTestId("collab-byline").textContent).toBe("Priya's");
    expect(screen.getByTestId("collab-people-marker").textContent).toBe("4");
  });
});

describe("WorkspaceSwitcher — Looks (S5): the workspace's default look for new decks", () => {
  const looks = [
    { id: "classic", name: "Classic", when: "Most decks.", tags: [], swatches: ["#123456"] },
    { id: "ledger", name: "Ledger", when: "Numbers first.", tags: [], swatches: [] },
  ];
  beforeEach(() => {
    pathname.current = "/workspace/w1";
    wsStore.activeWorkspace = { id: "w1", name: "Kerala ports" };
    store.workspaces = [{ id: "w1", name: "Kerala ports", updatedAt: "2026-10-20T00:00:00Z" }];
    toastMock.mockReset?.();
  });

  it("hidden while the workspace doesn't carry defaultLook (before the API has it)", async () => {
    apiFetchImpl.mockImplementation(async (path: string) =>
      path === "/documents/simpleslides/looks" ? looks : {}
    );
    render(<WorkspaceSwitcher onFind={vi.fn()} />);
    await openMenu();
    await waitFor(() => expect(apiFetchImpl).toHaveBeenCalledWith("/workspaces/w1", undefined));
    expect(screen.queryByTestId("switcher-default-look")).toBeNull();
  });

  it("Default style: Classic opens the gallery; a pick is saved on the workspace", async () => {
    apiFetchImpl.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === "/documents/simpleslides/looks") return looks;
      if (path === "/workspaces/w1" && !init) return { id: "w1", defaultLook: "classic" };
      return {};
    });
    render(<WorkspaceSwitcher onFind={vi.fn()} />);
    const user = await openMenu();
    const item = await screen.findByTestId("switcher-default-look");
    expect(item.textContent).toBe("Default style: Classic");
    await user.click(item);
    const gallery = await screen.findByTestId("workspace-default-look-gallery");
    expect(gallery.textContent).toContain("Default style for new decks");
    await user.click(
      screen
        .getAllByTestId("workspace-default-look-gallery-item")
        .find((b) => b.dataset.look === "ledger")!
    );
    await waitFor(() =>
      expect(apiFetchImpl).toHaveBeenCalledWith("/workspaces/w1", {
        method: "PATCH",
        body: JSON.stringify({ defaultLook: "ledger" }),
      })
    );
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith("New decks in this workspace will use Ledger.")
    );
  });
});
