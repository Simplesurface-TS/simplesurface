// @vitest-environment jsdom

/**
 * Review S-1 — a Home send must reach Moe exactly once, whatever the analyst does while the new workspace loads.
 *
 * Before the fix: Send → Back during the load → Home showed the question again → Send made a SECOND workspace
 * and run, and the first workspace's launch intent stayed armed, so opening it later from Recent sent the
 * question a THIRD time by itself. Now Home records the pending send, disarms it on return, and the next Send
 * goes into the same workspace.
 *
 * Home and the workspace page are both rendered here, in the order the analyst would see them; a "run" is the
 * workspace page handing Moe a pending auto-run.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type * as SimplesurfaceUi from "@simplesurface/ui";

const { apiFetchImpl, router, params, created } = vi.hoisted(() => {
  const push = vi.fn();
  return {
    apiFetchImpl: vi.fn(),
    router: { push, replace: vi.fn(), back: vi.fn() },
    params: { id: "" },
    created: { count: 0 },
  };
});

vi.mock("@clerk/nextjs", () => {
  // Stable objects, as Clerk's hooks are: Home's effects depend on them.
  const auth = { isLoaded: true, isSignedIn: true };
  const user = { user: { firstName: "Joshua" } };
  const org = { isLoaded: true, organization: { id: "org_1" } };
  const orgList = { isLoaded: true, createOrganization: undefined, setActive: undefined };
  return {
    useAuth: () => auth,
    useUser: () => user,
    useOrganization: () => org,
    useOrganizationList: () => orgList,
  };
});
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  useParams: () => params,
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => (params.id ? `/workspace/${params.id}` : "/dashboard"),
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("@/lib/api", () => ({
  ApiUnreachableError: class ApiUnreachableError extends Error {},
  apiFetch: (path: string, init?: RequestInit) => apiFetchImpl(path, init),
  apiUploadFile: vi.fn(),
}));
vi.mock("@simplesurface/ui", async () => {
  const actual = await vi.importActual<typeof SimplesurfaceUi>("@simplesurface/ui");
  return { ...actual, toast: vi.fn() };
});
vi.mock("@xyflow/react", () => ({
  ReactFlowProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/workspace/canvas-area", () => ({ CanvasArea: () => null }));
vi.mock("@/components/workspace/doc-panel-lazy", () => ({ DocPanel: () => null }));
vi.mock("@/components/workspace/moe-panel", () => ({ MoePanel: () => null }));
vi.mock("@/components/workspace/full-page-viewer", () => ({ FullPageViewer: () => null }));
vi.mock("@/components/workspace/status-bar", () => ({ StatusBar: () => null }));
vi.mock("@/components/shell/shortcuts-help-modal", () => ({ ShortcutsHelpModal: () => null }));
vi.mock("@/components/citation/SourcePane", () => ({ SourcePane: () => null }));
vi.mock("@/components/data/simple-data-pane", () => ({ SimpleDataPane: () => null }));
import DashboardPage from "../dashboard/page";
import WorkspacePage from "../workspace/[id]/page";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useCommandsStore } from "@/lib/commands-store";
import { HOME_COPY } from "@/lib/home/home-copy";
import {
  peekWorkspaceLaunchIntent,
  writeWorkspaceLaunchIntent,
} from "@/lib/workspace-launch-intent";
let runs: string[] = [];
let unsubscribe: () => void = () => {};

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  router.push.mockReset();
  params.id = "";
  created.count = 0;
  runs = [];
  useCommandsStore.getState().reset();
  useWorkspaceStore.setState({
    pendingMoeAutoRun: null,
    activeWorkspace: null,
    stagedMoePrompt: null,
    moePanelOpen: false,
  });
  apiFetchImpl.mockImplementation(async (path: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (path === "/workspaces" && method === "POST") {
      created.count += 1;
      return { id: `ws-${created.count}`, name: "x" };
    }
    if (path === "/workspaces" && method === "GET") return [];
    if (/^\/workspaces\/ws-\d+$/.test(path) && method === "GET")
      return { id: path.split("/")[2], name: "Coffee prices" };
    if (/^\/workspaces\/ws-\d+$/.test(path) && method === "PATCH") return {};
    if (path.endsWith("/canvas"))
      return { workspaceId: "x", blocks: [], connections: [], version: 0, updatedAt: null };
    if (path.endsWith("/documents")) return [];
    if (path.startsWith("/moe/suggestions"))
      throw Object.assign(new Error("HTTP 404"), { status: 404 });
    return [];
  });
  // Each pending auto-run the workspace page hands Moe is one run.
  unsubscribe = useWorkspaceStore.subscribe((s, prev) => {
    if (s.pendingMoeAutoRun && s.pendingMoeAutoRun !== prev.pendingMoeAutoRun)
      runs.push(s.pendingMoeAutoRun.prompt);
    // Moe takes it at once, as MoePrompt does.
    if (s.pendingMoeAutoRun)
      queueMicrotask(() => useWorkspaceStore.setState({ pendingMoeAutoRun: null }));
  });
});
afterEach(() => {
  unsubscribe();
  cleanup();
});

async function sendFromHome(text?: string) {
  params.id = "";
  const home = render(<DashboardPage />);
  if (text !== undefined)
    fireEvent.change(screen.getByTestId("home-input"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: HOME_COPY.sendLabel }));
  await waitFor(() => expect(router.push).toHaveBeenCalled());
  const href = router.push.mock.calls.at(-1)![0] as string;
  router.push.mockClear();
  home.unmount(); // the app navigates away
  return href;
}

async function openWorkspace(id: string) {
  params.id = id;
  apiFetchImpl.mockClear();
  const page = render(<WorkspacePage />);
  await waitFor(() =>
    expect(apiFetchImpl.mock.calls.some(([p]) => p === `/workspaces/${id}/documents`)).toBe(true)
  );
  // Let the page load the workspace, canvas and documents and apply its opening layout.
  await new Promise((r) => setTimeout(r, 50));
  page.unmount();
}

describe("Home's chip about a recent workspace (CEO, 22 Oct)", () => {
  it("opens the workspace with Moe's box holding the chip's message, and runs nothing", async () => {
    writeWorkspaceLaunchIntent("ws-7", {
      kind: "moe-prefill",
      prompt: "Make a six-slide PPTX from the coffee price research.",
    });
    await openWorkspace("ws-7");
    const s = useWorkspaceStore.getState();
    expect(s.moePanelOpen).toBe(true);
    expect(s.stagedMoePrompt).toMatchObject({
      prompt: "Make a six-slide PPTX from the coffee price research.",
      append: true,
    });
    expect(runs).toEqual([]);
    expect(peekWorkspaceLaunchIntent("ws-7")).toBeNull();
  });
});

describe("a Home send reaches Moe exactly once (review S-1)", () => {
  it("Back during the load, Send again, then open the first workspace from Recent: one workspace, one run", async () => {
    const first = await sendFromHome("Coffee prices");
    expect(first).toBe("/workspace/ws-1");
    expect(created.count).toBe(1);

    // Back before the workspace page took the question: Home again, question in the box.
    params.id = "";
    const back = render(<DashboardPage />);
    expect((screen.getByTestId("home-input") as HTMLTextAreaElement).value).toBe("Coffee prices");
    // The first workspace can no longer send the question by itself.
    expect(peekWorkspaceLaunchIntent("ws-1")).toBeNull();
    back.unmount();

    // Send again: the same workspace, not a second one.
    const second = await sendFromHome();
    expect(second).toBe("/workspace/ws-1");
    expect(created.count).toBe(1);

    await openWorkspace("ws-1");
    expect(runs).toEqual(["Coffee prices"]);

    // Later, opened from Recent: nothing more is sent.
    await openWorkspace("ws-1");
    expect(runs).toEqual(["Coffee prices"]);
    expect(created.count).toBe(1);
  });

  it("Back during the load, then open the first workspace from Recent without sending: no run by itself", async () => {
    await sendFromHome("Coffee prices");
    params.id = "";
    render(<DashboardPage />).unmount();
    await openWorkspace("ws-1");
    expect(runs).toEqual([]);
    // Having been opened, it is no longer reused: the next Home send makes a new workspace.
    await sendFromHome("Tea prices");
    expect(created.count).toBe(2);
  });

  it("a changed question renames the reused workspace after it", async () => {
    await sendFromHome("Coffee prices");
    params.id = "";
    render(<DashboardPage />).unmount();
    params.id = "";
    const home = render(<DashboardPage />);
    fireEvent.change(screen.getByTestId("home-input"), {
      target: { value: "Tea prices in Assam" },
    });
    fireEvent.click(screen.getByRole("button", { name: HOME_COPY.sendLabel }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/workspace/ws-1"));
    home.unmount();
    expect(created.count).toBe(1);
    expect(apiFetchImpl).toHaveBeenCalledWith("/workspaces/ws-1", {
      method: "PATCH",
      body: JSON.stringify({ name: "Tea prices in Assam" }),
    });
    await openWorkspace("ws-1");
    expect(runs).toEqual(["Tea prices in Assam"]);
  });

  it("an ordinary send that opens normally is one run, and the next send makes a new workspace", async () => {
    await sendFromHome("Coffee prices");
    await openWorkspace("ws-1");
    expect(runs).toEqual(["Coffee prices"]);
    await sendFromHome("Tea prices");
    expect(created.count).toBe(2);
  });

  it("walk F3: an open slower than 20 s still lands with one workspace and one run, the question sent", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    params.id = "";
    const home = render(<DashboardPage />);
    fireEvent.change(screen.getByTestId("home-input"), { target: { value: "Coffee prices" } });
    fireEvent.click(screen.getByRole("button", { name: HOME_COPY.sendLabel }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/workspace/ws-1"));
    act(() => {
      vi.advanceTimersByTime(25_000);
    });
    expect(screen.getByTestId("home-still-opening")).toBeDefined();
    home.unmount(); // the slow navigation lands
    vi.useRealTimers();
    await openWorkspace("ws-1");
    expect(runs).toEqual(["Coffee prices"]);
    expect(created.count).toBe(1);
  });

  it("walk F3: Cancel while it is still opening gives no run, even if the page lands; the next Send reuses it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    params.id = "";
    const home = render(<DashboardPage />);
    fireEvent.change(screen.getByTestId("home-input"), { target: { value: "Coffee prices" } });
    fireEvent.click(screen.getByRole("button", { name: HOME_COPY.sendLabel }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/workspace/ws-1"));
    act(() => {
      vi.advanceTimersByTime(20_000);
    });
    fireEvent.click(screen.getByRole("button", { name: HOME_COPY.cancelOpen }));
    expect(router.replace).toHaveBeenCalledWith("/dashboard");
    expect((screen.getByTestId("home-input") as HTMLTextAreaElement).value).toBe("Coffee prices");
    home.unmount();
    vi.useRealTimers();
    // The superseded navigation lands anyway: the page goes back to Home and nothing runs.
    router.replace.mockClear();
    params.id = "ws-1";
    const late = render(<WorkspacePage />);
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/dashboard"));
    late.unmount();
    expect(runs).toEqual([]);
    // Send again from Home: the same workspace, one run, no bounce.
    router.push.mockClear();
    await sendFromHome();
    expect(created.count).toBe(1);
    router.replace.mockClear();
    await openWorkspace("ws-1");
    expect(router.replace).not.toHaveBeenCalledWith("/dashboard");
    expect(runs).toEqual(["Coffee prices"]);
  });
});
