// @vitest-environment jsdom

/**
 * Edit → Publish on the bench page itself, routes mocked by path: in Build the drafts bar and tray show from GET /keys;
 * Open goes to the node's Slots tab with the key's editor open; the dock's marker follows its Draft | Live toggle; the
 * page still renders (read-only) when the content routes are not on the server.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ContentKeysResponse } from "@simplesurface/shared";

const { apiFetchImpl } = vi.hoisted(() => ({ apiFetchImpl: vi.fn() }));

vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, init?: unknown) => apiFetchImpl(path, init),
  apiDownloadDocument: vi.fn(),
  apiGetSimpleDoc: vi.fn(),
  ApiUnreachableError: class extends Error {},
}));
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true }),
}));
vi.mock("@/lib/moe-run", () => ({ runMoe: vi.fn() }));
vi.mock("@/components/workspace/moe-prompt-lazy", () => ({
  MoePrompt: () => <div data-testid="real-chat" />,
}));
vi.mock("@xyflow/react", async (importActual) =>
  (await import("../../bench-next/__tests__/xyflow-mock")).xyflowStandIn(await importActual())
);

import { contentModeOf } from "@/lib/moe-bench-dock";
import MoeBenchPage from "../page";
import { installFlowShims } from "./dom-shims";

const ROLE = "prompt:agent.MOE_ROLE";

const KEYS: ContentKeysResponse = {
  liveVersion: 41,
  storeOn: true,
  canPublish: true,
  keys: [
    {
      key: ROLE,
      kind: "prompt",
      label: "Moe's role (research loop)",
      value: "text",
      slots: [{ nodeId: "skill.role", slotId: "prompt:moe-role" }],
      default: "You are Moe.",
      live: null,
      liveHash: "h",
      liveVersion: 41,
      defaultDrift: false,
      draft: {
        value: "You are Moe.\nSay first what you could not find.",
        baseVersion: 41,
        baseHash: null,
        changedLive: false,
        tests: [],
        updatedAt: "2026-10-20T10:00:00.000Z",
      },
    },
  ],
};

function routes(keys: ContentKeysResponse | "missing") {
  apiFetchImpl.mockImplementation((path: string) => {
    if (path.startsWith("/admin/moe/bench/content/keys"))
      return keys === "missing"
        ? Promise.reject(Object.assign(new Error("not_found"), { status: 404 }))
        : Promise.resolve(keys);
    if (path.startsWith("/admin/moe/bench/runs"))
      return Promise.resolve({ traceOn: true, runs: [] });
    return Promise.reject(new Error(`unexpected ${path}`));
  });
}

const build = () => fireEvent.click(screen.getByRole("button", { name: "Build" }));

beforeEach(() => {
  installFlowShims();
  apiFetchImpl.mockReset();
  window.localStorage.clear();
});
afterEach(() => cleanup());

// The whole bench page (React Flow map, inspector, dock) mounts in jsdom here: ~2-4 s a test locally, but twice as
// slow again on a loaded shared CI runner (CI 39780995303 / 39785222221 timed out at 15 s), so these get 60 s each,
// as vitest.config.ts asks for genuinely heavy tests.
describe("Edit → Publish on the bench page", { timeout: 60_000 }, () => {
  it("shows the drafts bar and tray in Build, and Open opens the key's editor on its node", async () => {
    routes(KEYS);
    render(<MoeBenchPage />);
    // Watch has no Build controls.
    await waitFor(() =>
      expect(apiFetchImpl).toHaveBeenCalledWith("/admin/moe/bench/content/keys", undefined)
    );
    expect(screen.queryByTestId("drafts-bar")).toBeNull();
    build();
    const bar = await screen.findByTestId("drafts-bar");
    expect(bar.textContent).toContain("1 draft change");
    // Untested: Publish is off.
    expect((within(bar).getByTestId("publish-open") as HTMLButtonElement).disabled).toBe(true);
    const tray = screen.getByTestId("drafts-tray");
    expect(tray.textContent).toContain("Only your docked chat uses them while Draft is on");
    fireEvent.click(within(tray).getByRole("button", { name: "Open" }));
    const editor = await screen.findByTestId("content-editor");
    expect(editor.getAttribute("data-key")).toBe(ROLE);
    expect(screen.getByTestId("node-inspector").textContent).toContain("skill.role");
  });

  it("the dock's workspace runs on drafts while its toggle says Draft", async () => {
    window.localStorage.setItem(
      "moe-bench-dock",
      JSON.stringify({ open: true, workspaceId: "ws-dock", workspaceName: "bench dock x" })
    );
    routes(KEYS);
    render(<MoeBenchPage />);
    const line = await screen.findByTestId("dock-content");
    await waitFor(() => expect(line.getAttribute("data-mode")).toBe("draft"));
    expect(contentModeOf("ws-dock")).toBe("draft");
    fireEvent.click(within(line).getByRole("button", { name: "Live" }));
    await waitFor(() => expect(contentModeOf("ws-dock")).toBe("live"));
    expect(line.textContent).toContain("Live · v41");
  });

  it("stays read-only when the content routes are not on the server", async () => {
    routes("missing");
    render(<MoeBenchPage />);
    build();
    expect(await screen.findByText(/content store routes are not on this server/)).toBeTruthy();
    expect(screen.queryByTestId("drafts-tray")).toBeNull();
  });

  it("says when the store is off", async () => {
    routes({ ...KEYS, storeOn: false });
    render(<MoeBenchPage />);
    build();
    expect((await screen.findAllByTestId("store-off"))[0]!.textContent).toContain(
      "MOE_CONTENT_STORE=0"
    );
  });
});

describe("after a refused publish (B1)", { timeout: 60_000 }, () => {
  it("409 → close → Publish stays off → Review → keep the draft on the new live → Publish on again", async () => {
    let moved = false;
    let rebased = false;
    const tested = [{ id: "fills", ok: true, why: "fills every variable" }];
    const keys = (): ContentKeysResponse => ({
      ...KEYS,
      liveVersion: moved ? 42 : 41,
      keys: KEYS.keys.map((k) => ({
        ...k,
        liveVersion: moved ? 42 : 41,
        draft: { ...k.draft!, tests: tested, changedLive: moved && !rebased },
      })),
    });
    apiFetchImpl.mockImplementation((path: string, init?: { method?: string; body?: string }) => {
      if (path === "/admin/moe/bench/content/keys") return Promise.resolve(keys());
      if (path === "/admin/moe/bench/content/publish") {
        moved = true; // someone else published v42 first
        return Promise.reject(
          Object.assign(new Error("version_moved"), {
            status: 409,
            body: { error: "version_moved", liveVersion: 42, conflicts: [ROLE] },
          })
        );
      }
      if (path.startsWith("/admin/moe/bench/content/versions/diff"))
        return Promise.resolve({ a: 41, b: 42, keys: [] });
      if (
        path === `/admin/moe/bench/content/drafts/${encodeURIComponent(ROLE)}` &&
        init?.method === "PUT"
      ) {
        // Saving again moves the draft's base onto the new live.
        rebased = true;
        return Promise.resolve({ key: ROLE, ...keys().keys[0]!.draft! });
      }
      if (path.startsWith("/admin/moe/bench/runs"))
        return Promise.resolve({ traceOn: true, runs: [] });
      return Promise.reject(new Error(`unexpected ${path}`));
    });
    render(<MoeBenchPage />);
    build();
    const publish = await screen.findByTestId("publish-open");
    await waitFor(() => expect((publish as HTMLButtonElement).disabled).toBe(false));

    fireEvent.click(publish);
    fireEvent.click(await screen.findByTestId("publish-confirm"));
    expect((await screen.findByTestId("publish-failed")).textContent).toContain(
      "Someone else published v42 first"
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    // Closed: the tray's Publish does not turn straight back on.
    await waitFor(() =>
      expect(screen.getByTestId("publish-open").getAttribute("data-block")).toBe("review")
    );
    expect((screen.getByTestId("publish-open") as HTMLButtonElement).disabled).toBe(true);
    const review = screen.getByTestId("tray-review");
    expect(review.textContent).toContain("Live changed since your draft · Review");

    // Review opens the editor on base, live and draft; keeping the draft re-saves it on the new live.
    fireEvent.click(within(review).getByRole("button", { name: "Review" }));
    expect(await screen.findByTestId("content-review")).toBeTruthy();
    fireEvent.click(screen.getByTestId("keep-draft"));
    await waitFor(() =>
      expect((screen.getByTestId("publish-open") as HTMLButtonElement).disabled).toBe(false)
    );
  });
});
