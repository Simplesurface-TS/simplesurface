// @vitest-environment jsdom

/**
 * AppSidebar, Home v3 round 2: inside a workspace it lists ONLY that workspace's documents and files
 * (WorkspaceDocumentsPanel). The list of every workspace, its folders and colour dots are gone (they moved to the
 * top-bar switcher's "All workspaces"); the bin and the balance / Add funds footer stay. Files dropped from the
 * computer anywhere on the sidebar join the open workspace.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const { mockAuthState, creditsImpl, apiFetchImpl, uploadMock, pathname, docsPanelProps } =
  vi.hoisted(() => ({
    // Launch A-N5: a company's admin gets Add funds for the company's balance.
    mockAuthState: { isLoaded: true, isSignedIn: true, orgRole: undefined as string | undefined },
    creditsImpl: { current: null as Promise<unknown> | null },
    apiFetchImpl: vi.fn(),
    uploadMock: vi.fn(async (_files: File[], _workspaceId?: string) => {}),
    pathname: { current: "/workspace/w1" },
    docsPanelProps: { last: null as null | { workspaceId: string; isActiveWorkspace: boolean } },
  }));

vi.mock("@clerk/nextjs", () => ({ useAuth: () => mockAuthState }));
vi.mock("next/navigation", () => ({
  usePathname: () => pathname.current,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}));
vi.mock("@/lib/api", () => ({
  apiFetch: (path: string) => {
    if (path === "/user/credits") {
      return creditsImpl.current ?? Promise.resolve({ provisioned: false, prices: {}, recent: [] });
    }
    return apiFetchImpl(path);
  },
  getImpersonateToken: () => null,
  setImpersonateToken: () => {},
}));
vi.mock("../workspace-documents-panel", () => ({
  WorkspaceDocumentsPanel: (props: { workspaceId: string; isActiveWorkspace: boolean }) => {
    docsPanelProps.last = props;
    return <div data-testid="documents-panel-stub">{props.workspaceId}</div>;
  },
}));
vi.mock("@/lib/workspace-upload", () => ({
  uploadFilesToWorkspace: (files: File[], workspaceId?: string) => uploadMock(files, workspaceId),
}));

import { AppSidebar, workspaceIdFromPath } from "../app-sidebar";
import { useWorkspaceStore } from "@/lib/workspace-store";

beforeEach(() => {
  creditsImpl.current = null;
  mockAuthState.orgRole = undefined;
  apiFetchImpl.mockReset();
  apiFetchImpl.mockResolvedValue([]);
  uploadMock.mockClear();
  pathname.current = "/workspace/w1";
  docsPanelProps.last = null;
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  useWorkspaceStore.setState({
    sidebarCollapsed: false,
    fullScreenEditor: false,
    recentlyDeletedOpen: false,
    activeWorkspace: { id: "w1", name: "Kerala ports" },
  });
});
afterEach(() => {
  cleanup();
});

const filesDrag = (files: File[], types = ["Files"]) => ({ dataTransfer: { types, files } });

describe("AppSidebar — only the open workspace", () => {
  it("lists the open workspace's documents and files, by the id in the URL", () => {
    render(<AppSidebar />);
    expect(screen.getByTestId("documents-panel-stub").textContent).toBe("w1");
    expect(docsPanelProps.last).toEqual({ workspaceId: "w1", isActiveWorkspace: true });
    expect(screen.getByTestId("sidebar-workspace-title-name").textContent).toBe("Kerala ports");
  });

  it("a brand-new workspace not yet in any list still shows its documents (the id comes from the URL)", () => {
    pathname.current = "/workspace/brand-new";
    useWorkspaceStore.setState({ activeWorkspace: null });
    render(<AppSidebar />);
    expect(screen.getByTestId("documents-panel-stub").textContent).toBe("brand-new");
  });

  it("has no list of workspaces, no folders, no colour dots, no new-workspace or new-folder buttons", () => {
    render(<AppSidebar />);
    expect(screen.queryAllByTestId("workspace-nav-item")).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "New folder" })).toBeNull();
    expect(screen.queryByRole("button", { name: "New workspace" })).toBeNull();
    expect(screen.queryByText("Drop workspaces here")).toBeNull();
    expect(document.querySelector(".bg-semantic-info, .bg-semantic-success")).toBeNull();
  });

  it("asks for neither the workspace list nor the folders (the switcher owns those)", async () => {
    render(<AppSidebar />);
    await new Promise((r) => setTimeout(r, 10));
    const paths = apiFetchImpl.mock.calls.map((c) => c[0]);
    expect(paths).not.toContain("/workspaces");
    expect(paths).not.toContain("/folders");
  });

  // Rewritten on purpose (12 Nov): the rail also carries the foot's Help, Send feedback and light/dark, as icons.
  it("folded, it shows the rail with the expand button, the foot's three icons and the bin", () => {
    useWorkspaceStore.setState({ sidebarCollapsed: true });
    render(<AppSidebar />);
    expect(screen.queryByTestId("documents-panel-stub")).toBeNull();
    expect(screen.getByRole("button", { name: "Expand sidebar" })).toBeDefined();
    const rail = screen.getByTestId("sidebar-foot-rail");
    expect(within(rail).getByRole("link", { name: "Help" }).getAttribute("href")).toBe("/help");
    expect(within(rail).getByRole("button", { name: "Send feedback" })).toBeDefined();
    expect(within(rail).getByTestId("sidebar-foot-theme")).toBeDefined();
    expect(within(rail).getByTestId("sidebar-recently-deleted-toggle")).toBeDefined();
    expect(screen.queryByTestId("sidebar-foot-row")).toBeNull();
  });

  it("parses the workspace id from the path", () => {
    expect(workspaceIdFromPath("/workspace/abc")).toBe("abc");
    expect(workspaceIdFromPath("/workspace/abc/x")).toBe("abc");
    expect(workspaceIdFromPath("/dashboard")).toBeNull();
    expect(workspaceIdFromPath(null)).toBeNull();
  });
});

describe("AppSidebar — files dropped from the computer", () => {
  it("highlights while files are dragged over it and adds them to the open workspace on drop", async () => {
    render(<AppSidebar />);
    const panel = screen.getByTestId("sidebar-panel");
    const file = new File(["x"], "Freight.pdf");
    fireEvent.dragEnter(panel, filesDrag([file]));
    expect(screen.getByTestId("sidebar-drop-highlight").textContent).toBe(
      "Drop to add to Kerala ports"
    );
    // Crossing a child doesn't flicker it off.
    fireEvent.dragEnter(screen.getByTestId("documents-panel-stub"), filesDrag([file]));
    fireEvent.dragLeave(panel, filesDrag([file]));
    expect(screen.getByTestId("sidebar-drop-highlight")).toBeDefined();
    fireEvent.drop(screen.getByTestId("documents-panel-stub"), filesDrag([file]));
    expect(screen.queryByTestId("sidebar-drop-highlight")).toBeNull();
    // Into the workspace in the URL, even before its documents have loaded (review N-8).
    await waitFor(() => expect(uploadMock).toHaveBeenCalledWith([file], "w1"));
  });

  it("a drag with no files (text, a link) doesn't light it up and isn't uploaded", () => {
    render(<AppSidebar />);
    const panel = screen.getByTestId("sidebar-panel");
    const drag = filesDrag([], ["text/plain"]);
    fireEvent.dragEnter(panel, drag);
    expect(screen.queryByTestId("sidebar-drop-highlight")).toBeNull();
    fireEvent.drop(panel, drag);
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it("a drag that ends elsewhere (Esc, outside the window) clears the highlight", () => {
    render(<AppSidebar />);
    fireEvent.dragEnter(screen.getByTestId("sidebar-panel"), filesDrag([]));
    expect(screen.getByTestId("sidebar-drop-highlight")).toBeDefined();
    fireEvent(window, new Event("dragend"));
    expect(screen.queryByTestId("sidebar-drop-highlight")).toBeNull();
  });
});

describe("AppSidebar — S4 (D16): hidden in full-screen", () => {
  it("renders nothing when fullScreenEditor=true, and leaves the analyst's fold alone", () => {
    useWorkspaceStore.setState({ fullScreenEditor: true, sidebarCollapsed: false });
    const { container } = render(<AppSidebar />);
    expect(container.querySelector("aside")).toBeNull();
    expect(useWorkspaceStore.getState().sidebarCollapsed).toBe(false);
  });

  it("renders its landmark outside full-screen", () => {
    render(<AppSidebar />);
    expect(screen.getByRole("complementary", { name: "Workspace documents" })).toBeDefined();
  });
});

describe("AppSidebar — footer", () => {
  it("expanded: the bin (icon only), no lockup, no Skills, Studio or Settings entries", () => {
    render(<AppSidebar />);
    expect(screen.getByTestId("sidebar-recently-deleted-toggle")).toBeDefined();
    expect(screen.getByLabelText(/Recently deleted documents/i)).toBeDefined();
    expect(screen.queryByText(/^Recently deleted$/)).toBeNull();
    expect(screen.queryByLabelText("Simplesurface")).toBeNull();
    expect(screen.queryByTestId("sidebar-skills-toggle")).toBeNull();
    expect(screen.queryByTestId("sidebar-studio-link")).toBeNull();
    expect(screen.queryByTestId("sidebar-settings-link")).toBeNull();
  });

  // 12 Nov (decluttering the top bar): Help · Send feedback · light/dark, one quiet row at the foot, with the bin.
  it("expanded: one foot row with Help (a new tab), Send feedback, the light/dark switch and the bin", async () => {
    const { useFeedbackStore } = await import("@/lib/comms");
    useWorkspaceStore.setState({ darkMode: false });
    render(<AppSidebar />);
    const row = screen.getByTestId("sidebar-foot-row");
    const help = within(row).getByRole("link", { name: "Help" });
    expect(help.getAttribute("href")).toBe("/help");
    expect(help.getAttribute("target")).toBe("_blank");
    expect(within(row).getByTestId("sidebar-recently-deleted-toggle")).toBeDefined();
    fireEvent.click(within(row).getByRole("button", { name: "Send feedback" }));
    expect(useFeedbackStore.getState().open).toBe(true);
    fireEvent.click(within(row).getByRole("button", { name: "Switch to dark mode" }));
    expect(useWorkspaceStore.getState().darkMode).toBe(true);
    expect(within(row).getByRole("button", { name: "Switch to light mode" })).toBeDefined();
    useWorkspaceStore.setState({ darkMode: false });
    useFeedbackStore.setState({ open: false });
  });

  it("the bin opens this workspace's recently deleted documents", async () => {
    apiFetchImpl.mockResolvedValue({ documents: [], files: [] });
    render(<AppSidebar />);
    fireEvent.click(screen.getByTestId("sidebar-recently-deleted-toggle"));
    expect(screen.getByRole("dialog", { name: "Recently deleted" })).toBeDefined();
  });
});

describe("AppSidebar — Add funds only once the account is known to pay for itself (re-walk N1)", () => {
  it("is not shown while the balance is still loading", () => {
    creditsImpl.current = new Promise(() => {});
    render(<AppSidebar />);
    expect(screen.queryByTestId("topup-open")).toBeNull();
  });

  it("is never shown to an org member", async () => {
    creditsImpl.current = Promise.resolve({ provisioned: true, scope: "org", balance: 50 });
    render(<AppSidebar />);
    await new Promise((r) => setTimeout(r, 10));
    expect(screen.queryByTestId("topup-open")).toBeNull();
  });

  it("is shown once the account is known to be the analyst's own", async () => {
    creditsImpl.current = Promise.resolve({ provisioned: true, scope: "user", balance: 50 });
    render(<AppSidebar />);
    await waitFor(() => screen.getByTestId("topup-open"));
  });
});

describe("AppSidebar — company balance Add funds (launch A-N5)", () => {
  it("a company's admin gets Add funds for the company's balance, even before it is set up", async () => {
    mockAuthState.orgRole = "org:admin";
    creditsImpl.current = Promise.resolve({ provisioned: false, scope: "org", orgRole: "admin" });
    render(<AppSidebar />);
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Add funds to your company's balance" })
      ).toBeDefined()
    );
  });

  it("a member of a company gets no Add funds", async () => {
    mockAuthState.orgRole = "org:member";
    creditsImpl.current = Promise.resolve({ provisioned: false, scope: "org", orgRole: "member" });
    render(<AppSidebar />);
    await new Promise((r) => setTimeout(r, 10));
    expect(screen.queryByTestId("topup-open")).toBeNull();
  });
});

describe("K1 collaboration — the people marker on the title row", () => {
  it("is absent while the switch is off, and the title row is unchanged", async () => {
    const { collabIds, collabSwitch } = await import("@/lib/collab/__tests__/collab-test-utils");
    collabSwitch(false);
    render(<AppSidebar />);
    expect(collabIds()).toEqual([]);
    collabSwitch(false);
  });

  it("shows with the switch on and more than one person; not in a solo workspace", async () => {
    const { collabSwitch, WS_ID } = await import("@/lib/collab/__tests__/collab-test-utils");
    // The open workspace's real people (K3): the count on its workspace-list row.
    pathname.current = `/workspace/${WS_ID}`;
    collabSwitch(true);
    render(<AppSidebar />);
    expect(screen.getByTestId("collab-people-marker").textContent).toBe("4");
    cleanup();
    collabSwitch(true, "solo");
    render(<AppSidebar />);
    expect(screen.queryByTestId("collab-people-marker")).toBeNull();
    collabSwitch(false);
  });
});
