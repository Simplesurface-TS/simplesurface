// @vitest-environment jsdom

/**
 * The dock's workspace control and payloads shown as text.
 *   - Lists only "bench " workspaces, newest first, with the current one's counts; picking one switches the dock and is
 *     remembered; "Fresh bench workspace" makes `bench <date time>`; rename keeps the prefix.
 *   - A workspace with files says so, and links to a fresh one.
 *   - A payload object is key and value: strings keep real line breaks, nested objects stay collapsed JSON.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const { apiFetchImpl } = vi.hoisted(() => ({ apiFetchImpl: vi.fn() }));

vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, init?: unknown) => apiFetchImpl(path, init),
  apiDownloadDocument: vi.fn(),
  ApiUnreachableError: class extends Error {},
}));
vi.mock("@/lib/moe-run", () => ({ runMoe: vi.fn() }));
vi.mock("@/components/workspace/moe-prompt-lazy", () => ({
  MoePrompt: ({ workspaceId }: { workspaceId: string }) => (
    <div data-testid="real-chat">{workspaceId}</div>
  ),
}));

import { BenchDock, useBenchDock } from "../bench-dock";
import { freshBenchName, withBenchPrefix } from "@/lib/moe-bench/bench-api";
import { ValueView } from "../record-views";

function Dock() {
  const dock = useBenchDock();
  return <BenchDock dock={dock} />;
}

const ws = (id: string, name: string, createdAt: string) => ({
  id,
  name,
  createdAt,
  updatedAt: createdAt,
  description: null,
  ownerId: "u",
});

function serve(files: number) {
  apiFetchImpl.mockImplementation((path: string, init?: { method?: string; body?: string }) => {
    if (path === "/workspaces" && init?.method === "POST") return Promise.resolve({ id: "ws-new" });
    if (path === "/workspaces")
      return Promise.resolve([
        ws("a", "bench old", "2026-01-01T00:00:00Z"),
        ws("b", "My project", "2026-03-01T00:00:00Z"),
        ws("c", "bench newer", "2026-02-01T00:00:00Z"),
      ]);
    if (path.endsWith("/documents"))
      return Promise.resolve(Array.from({ length: files }, (_, i) => ({ id: `d${i}` })));
    if (path.includes("/moe/runs")) return Promise.resolve({ runs: [{}, {}], side_threads: {} });
    if (init?.method === "PATCH") return Promise.resolve({});
    return Promise.resolve({});
  });
}

beforeEach(() => {
  apiFetchImpl.mockReset();
  window.localStorage.clear();
  window.localStorage.setItem(
    "moe-bench-dock",
    JSON.stringify({ open: true, workspaceId: "c", workspaceName: "bench newer" })
  );
});
afterEach(cleanup);

describe("the workspace control", () => {
  it("shows the counts and lists bench workspaces newest first; picking one switches and is remembered", async () => {
    serve(0);
    render(<Dock />);
    expect((await screen.findByTestId("dock-workspace-counts")).textContent).toBe(
      "0 files · 2 chats/runs"
    );
    expect(screen.queryByTestId("dock-workspace-notice")).toBeNull();
    fireEvent.click(screen.getByLabelText("Choose a bench workspace"));
    const items = await screen.findAllByRole("menuitemradio");
    expect(items.map((i) => i.textContent)).toEqual(["bench newer", "bench old"]);
    fireEvent.click(items[1]!);
    await waitFor(() => expect(screen.getByTestId("real-chat").textContent).toBe("a"));
    expect(JSON.parse(window.localStorage.getItem("moe-bench-dock")!)).toMatchObject({
      workspaceId: "a",
      workspaceName: "bench old",
    });
  });

  it("makes a fresh bench workspace from the menu and switches to it", async () => {
    serve(0);
    render(<Dock />);
    fireEvent.click(await screen.findByLabelText("Choose a bench workspace"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Fresh bench workspace" }));
    await waitFor(() => expect(screen.getByTestId("real-chat").textContent).toBe("ws-new"));
    const post = apiFetchImpl.mock.calls.find((c) => c[1]?.method === "POST")!;
    expect((JSON.parse(post[1].body) as { name: string }).name).toMatch(
      /^bench \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/
    );
  });

  it("says when the workspace holds files, and links to a fresh one", async () => {
    serve(3);
    render(<Dock />);
    const notice = await screen.findByTestId("dock-workspace-notice");
    expect(notice.textContent).toContain("This bench workspace has 3 files Moe will see.");
    fireEvent.click(notice.querySelector("button")!);
    await waitFor(() => expect(screen.getByTestId("real-chat").textContent).toBe("ws-new"));
  });

  it("renames, keeping the bench prefix", async () => {
    serve(0);
    render(<Dock />);
    fireEvent.click(await screen.findByLabelText("Rename this bench workspace"));
    fireEvent.change(screen.getByLabelText("Rename this bench workspace"), {
      target: { value: "bench   brief check" },
    });
    fireEvent.click(screen.getByText("Save"));
    await waitFor(() => expect(screen.getByText("bench brief check")).toBeTruthy());
    const patch = apiFetchImpl.mock.calls.find((c) => c[1]?.method === "PATCH")!;
    expect(patch[0]).toBe("/workspaces/c");
    expect(withBenchPrefix("Bench x")).toBe("bench x");
    expect(withBenchPrefix("  ")).toBeNull();
    expect(freshBenchName(new Date(2026, 9, 21, 9, 5))).toBe("bench 2026-10-21 09:05");
  });
});

describe("a payload as text", () => {
  it("shows strings with real line breaks, keeps nested objects collapsed, and copies the raw JSON", async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: write },
      configurable: true,
    });
    const value = { text: 'line one\nline "two"', n: 3, nested: { deep: "x\ny" } };
    render(<ValueView value={value} />);
    const pre = screen.getByText(/line one/);
    expect(pre.textContent).toBe('line one\nline "two"');
    expect(
      screen
        .getByText(/nested/)
        .closest("details")!
        .querySelector("pre")
    ).toBeNull();
    fireEvent.click(screen.getByText("Copy JSON"));
    await waitFor(() => expect(write).toHaveBeenCalledWith(JSON.stringify(value, null, 2)));
  });
});
