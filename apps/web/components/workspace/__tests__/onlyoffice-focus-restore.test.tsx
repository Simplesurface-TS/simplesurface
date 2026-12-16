// @vitest-environment jsdom

/**
 * FIXES-AUDIT-2026-07-10 PR 6 — #651 focus-restore pinning.
 *
 * onlyoffice-editor.tsx:612-623 (Sprint 3 F-2 / PR C) focuses the
 * DocsAPI-injected iframe whenever the mount is BOTH the active tab
 * (`!isHidden`) AND the doc panel is foreground (`docPanelForeground`,
 * derived from `useWorkspaceStore((s) => s.docPanelOpen)`). Un-tested since
 * it shipped. This pins the guard: neither half of the condition alone is
 * enough, and the positive case actually focuses the iframe.
 *
 * `window.DocsAPI` is faked so `loadOnlyOfficeScript` resolves immediately
 * (it already short-circuits when `window.DocsAPI` exists — no real
 * <script> network load happens in jsdom). The fake `DocEditor` injects a
 * real <iframe> into the container div so the effect's
 * `container.querySelector("iframe")` finds something real to spy on.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    apiFetch: vi.fn().mockResolvedValue({
      documentServerUrl: "https://oo.test",
      config: {},
    }),
  };
});

import { OnlyOfficeEditor } from "../onlyoffice-editor";
import { useWorkspaceStore } from "@/lib/workspace-store";

let focusSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  focusSpy = vi.spyOn(HTMLIFrameElement.prototype, "focus").mockImplementation(() => {});
  // Fake DocsAPI — loadOnlyOfficeScript short-circuits (onlyoffice-editor.tsx
  // ~L167: `if (window.DocsAPI) { resolve(); return; }`), so no real
  // <script> network load is attempted. The fake DocEditor injects a real
  // <iframe> child into its container, mirroring what the real SDK does,
  // so the focus-restore effect has something to find + focus.
  window.DocsAPI = {
    DocEditor: class {
      constructor(containerId: string) {
        const container = document.getElementById(containerId);
        const iframe = document.createElement("iframe");
        container?.appendChild(iframe);
      }
      destroyEditor() {}
    },
  };
});

afterEach(() => {
  cleanup();
  focusSpy.mockRestore();
  delete (window as { DocsAPI?: unknown }).DocsAPI;
  useWorkspaceStore.setState({ docPanelOpen: false });
});

async function renderEditor(isHidden: boolean) {
  const result = render(
    <OnlyOfficeEditor fileId="doc-1" fileName="Test.docx" workspaceId="ws-1" isHidden={isHidden} />
  );
  // Let the config fetch resolve, the editor mount, and the rAF-deferred
  // focus effect run.
  await waitFor(() => {
    expect(document.querySelector("iframe")).not.toBeNull();
  });
  await act(async () => {
    await new Promise((r) => requestAnimationFrame(r));
  });
  return result;
}

describe("OnlyOfficeEditor — focus restoration guard (#651, FIXES-AUDIT PR 6)", () => {
  it("does NOT focus the iframe when isHidden is true, even if the doc panel is foreground", async () => {
    // A tab that starts hidden runs no editor, so there is no iframe to
    // focus at all (onlyoffice-hidden-tabs.test.tsx). The case left to
    // guard is a tab that was shown and has just been hidden: it keeps
    // its iframe for HIDDEN_EDITOR_RELEASE_MS, and must not take focus
    // in that window when the panel comes forward.
    useWorkspaceStore.setState({ docPanelOpen: false });
    const { rerender } = await renderEditor(false);
    rerender(
      <OnlyOfficeEditor fileId="doc-1" fileName="Test.docx" workspaceId="ws-1" isHidden={true} />
    );
    act(() => {
      useWorkspaceStore.setState({ docPanelOpen: true, activePane: "doc" });
    });
    await act(async () => {
      await new Promise((r) => requestAnimationFrame(r));
    });
    expect(document.querySelector("iframe")).not.toBeNull();
    expect(focusSpy).not.toHaveBeenCalled();
  });

  it("does NOT focus the iframe when the doc panel is backgrounded, even if this tab is active", async () => {
    useWorkspaceStore.setState({ docPanelOpen: false });
    await renderEditor(false);
    expect(focusSpy).not.toHaveBeenCalled();
  });

  it("focuses the iframe when active (!isHidden) AND the doc panel is foreground", async () => {
    // Sprint M3-C — every REAL code path that flips docPanelOpen true
    // (openTab/activateTab/toggleDocPanel/setDocPanelOpen) also claims
    // activePane:"doc" in the same set() call (see workspace-store.ts);
    // this test drives a bare setState, which bypasses those actions,
    // so it sets activePane explicitly to stay faithful to what a real
    // "open the doc" action produces rather than relying on whatever
    // canvasVisible happens to default to.
    useWorkspaceStore.setState({ docPanelOpen: true, activePane: "doc" });
    await renderEditor(false);
    await waitFor(() => {
      expect(focusSpy).toHaveBeenCalledOnce();
    });
  });
});

/**
 * Sprint M3-C (Bundle F) — side-by-side residual + visibilitychange +
 * resize-from-zero. Extends the #651 pinning above for the three gaps
 * ROADMAP-COVERAGE-AUDIT-2026-07-10.md's Bundle F called out as still
 * open: canvas+doc both visible doesn't re-focus on a canvas→doc click,
 * returning to the browser tab doesn't re-focus, and a container
 * measured at 0×0 doesn't re-focus once it gets real layout.
 */
describe("OnlyOfficeEditor — Sprint M3-C residuals (Bundle F)", () => {
  afterEach(() => {
    useWorkspaceStore.setState({
      canvasVisible: true,
      fullScreenEditor: false,
      activePane: "canvas",
    });
  });

  it("does NOT focus when side-by-side (canvas + doc both visible) and canvas is the active pane", async () => {
    useWorkspaceStore.setState({
      docPanelOpen: true,
      canvasVisible: true,
      fullScreenEditor: false,
      activePane: "canvas",
    });
    await renderEditor(false);
    expect(focusSpy).not.toHaveBeenCalled();
  });

  it('focuses once activePane flips to "doc" while side-by-side', async () => {
    useWorkspaceStore.setState({
      docPanelOpen: true,
      canvasVisible: true,
      fullScreenEditor: false,
      activePane: "canvas",
    });
    await renderEditor(false);
    expect(focusSpy).not.toHaveBeenCalled();

    act(() => {
      useWorkspaceStore.setState({ activePane: "doc" });
    });
    await waitFor(() => {
      expect(focusSpy).toHaveBeenCalledOnce();
    });
  });

  it("skips the side-by-side gate once fullScreenEditor collapses the split", async () => {
    // Entering the app's full-screen editor mode always makes the doc
    // the sole visible pane regardless of activePane — sharingRow goes
    // false, so the side-by-side gate is bypassed entirely.
    useWorkspaceStore.setState({
      docPanelOpen: true,
      canvasVisible: true,
      fullScreenEditor: true,
      activePane: "canvas",
    });
    await renderEditor(false);
    await waitFor(() => {
      expect(focusSpy).toHaveBeenCalledOnce();
    });
  });

  it("refocuses on visibilitychange (browser-tab return) when it should have focus", async () => {
    useWorkspaceStore.setState({
      docPanelOpen: true,
      canvasVisible: false,
      fullScreenEditor: false,
      activePane: "canvas",
    });
    await renderEditor(false);
    await waitFor(() => expect(focusSpy).toHaveBeenCalledOnce());
    focusSpy.mockClear();

    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });

    expect(focusSpy).toHaveBeenCalledOnce();
  });

  it("does NOT refocus on visibilitychange when it shouldn't have focus (backgrounded doc panel)", async () => {
    useWorkspaceStore.setState({ docPanelOpen: false });
    await renderEditor(false);
    focusSpy.mockClear();

    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });

    expect(focusSpy).not.toHaveBeenCalled();
  });

  it("refocuses when the container's box goes from 0×0 to non-empty (resize-from-zero)", async () => {
    let observedCallback: ResizeObserverCallback | null = null;
    let observedTarget: Element | null = null;
    const originalResizeObserver = globalThis.ResizeObserver;
    class FakeResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        observedCallback = cb;
      }
      observe(target: Element) {
        observedTarget = target;
      }
      unobserve() {}
      disconnect() {}
    }
    globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;

    try {
      useWorkspaceStore.setState({
        docPanelOpen: true,
        canvasVisible: false,
        fullScreenEditor: false,
        activePane: "canvas",
      });
      await renderEditor(false);
      await waitFor(() => expect(focusSpy).toHaveBeenCalledOnce());
      focusSpy.mockClear();

      expect(observedCallback).not.toBeNull();
      expect(observedTarget).not.toBeNull();

      // Zero-size frame — should NOT trigger a focus attempt.
      act(() => {
        observedCallback?.(
          [{ contentRect: { width: 0, height: 0 } } as ResizeObserverEntry],
          {} as ResizeObserver
        );
      });
      expect(focusSpy).not.toHaveBeenCalled();

      // Transition to non-empty — should trigger a focus attempt.
      act(() => {
        observedCallback?.(
          [{ contentRect: { width: 480, height: 600 } } as ResizeObserverEntry],
          {} as ResizeObserver
        );
      });
      expect(focusSpy).toHaveBeenCalledOnce();
    } finally {
      globalThis.ResizeObserver = originalResizeObserver;
    }
  });
});
