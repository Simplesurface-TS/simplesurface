// @vitest-environment jsdom

/**
 * Issue #28 — canvas paste stealing a paste meant for the document.
 *
 * `activePane` (canvas-area.tsx / doc-panel.tsx) was only ever set by
 * pointerdown-capture on each pane's OUTER wrapper. A click landing INSIDE
 * the OnlyOffice iframe's own nested document never bubbles a pointerdown
 * out to that wrapper listener — cross-frame events don't cross the frame
 * boundary — so `activePane` silently stayed "canvas" even though the
 * document panel was what the user visibly clicked into, and canvas's
 * global paste listener won every paste meant for the document.
 *
 * onlyoffice-editor.tsx now also tracks `window`'s `blur` event: when it
 * fires and the PARENT document's `document.activeElement` is this
 * instance's iframe, that's real evidence focus moved into the iframe
 * (browsers set the parent's activeElement to the <iframe> element itself
 * when focus lands inside it) — independent of whether a pointerdown ever
 * bubbled anywhere. These tests pin that behavior directly, without relying
 * on canvas-area.tsx's paste handler (covered separately in
 * canvas-area.test.tsx's existing docHasFocus-gated paste tests).
 *
 * Does NOT mock HTMLIFrameElement.prototype.focus (unlike
 * onlyoffice-focus-restore.test.tsx) — real jsdom focus() is what makes
 * `document.activeElement` actually become the iframe for these tests to
 * observe.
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

beforeEach(() => {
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
  delete (window as { DocsAPI?: unknown }).DocsAPI;
  useWorkspaceStore.setState({
    docPanelOpen: false,
    canvasVisible: true,
    fullScreenEditor: false,
    activePane: "canvas",
  });
});

async function renderEditor() {
  const result = render(
    <OnlyOfficeEditor fileId="doc-1" fileName="Test.docx" workspaceId="ws-1" isHidden={false} />
  );
  await waitFor(() => {
    expect(document.querySelector("iframe")).not.toBeNull();
  });
  return result;
}

describe("OnlyOfficeEditor — activePane tracks real iframe focus (#28)", () => {
  it('flips activePane to "doc" when window blurs with the iframe as document.activeElement', async () => {
    useWorkspaceStore.setState({
      docPanelOpen: true,
      canvasVisible: true,
      fullScreenEditor: false,
      activePane: "canvas",
    });
    await renderEditor();

    const iframe = document.querySelector("iframe")!;
    act(() => {
      iframe.focus();
      window.dispatchEvent(new Event("blur"));
    });

    await waitFor(() => {
      expect(useWorkspaceStore.getState().activePane).toBe("doc");
    });
  });

  it("does NOT flip activePane when window blurs but focus landed elsewhere (not this iframe)", async () => {
    useWorkspaceStore.setState({
      docPanelOpen: true,
      canvasVisible: true,
      fullScreenEditor: false,
      activePane: "canvas",
    });
    await renderEditor();

    // Focus something that isn't the OnlyOffice iframe (simulates a blur
    // caused by, say, a native browser dialog or an unrelated input),
    // then dispatch blur — activePane must stay put.
    const decoy = document.createElement("input");
    document.body.appendChild(decoy);
    act(() => {
      decoy.focus();
      window.dispatchEvent(new Event("blur"));
    });

    await waitFor(() => {
      // waitFor needs an assertion that can settle; assert the decoy is
      // indeed focused (proves the blur fired and was processed) then check
      // activePane was untouched.
      expect(document.activeElement).toBe(decoy);
    });
    expect(useWorkspaceStore.getState().activePane).toBe("canvas");
    decoy.remove();
  });

  it('a subsequent real canvas click still flips activePane back to "canvas" (symmetric)', async () => {
    useWorkspaceStore.setState({
      docPanelOpen: true,
      canvasVisible: true,
      fullScreenEditor: false,
      activePane: "canvas",
    });
    await renderEditor();

    const iframe = document.querySelector("iframe")!;
    act(() => {
      iframe.focus();
      window.dispatchEvent(new Event("blur"));
    });
    await waitFor(() => {
      expect(useWorkspaceStore.getState().activePane).toBe("doc");
    });

    // canvas-area.tsx's own canvas-root pointerdown-capture handler is the
    // reverse-direction mechanism (same-document event, no frame boundary
    // to cross) — simulate what it does directly, since this test only
    // mounts OnlyOfficeEditor, not the full canvas tree.
    act(() => {
      useWorkspaceStore.getState().setActivePane("canvas");
    });
    expect(useWorkspaceStore.getState().activePane).toBe("canvas");
  });
});

/**
 * Issue #28 follow-up — found via live verification against a real
 * OnlyOffice DocumentServer: `document.getElementById(containerId)`
 * reliably returns null once the REAL SDK has initialized. It takes the
 * container by id ONCE at construction, then REPLACES that element with
 * its own markup (confirmed live: zero elements anywhere on the page had
 * an id containing "onlyoffice-container" once a real doc had loaded).
 * The fake DocEditor above (APPENDS inside the container, preserving its
 * id) does not replicate this, which is why the getElementById-based
 * version of this fix shipped and passed tests without ever working past
 * initial mount against a real editor. This fake replicates the real
 * behavior — remove the id-bearing container, insert the iframe as its
 * sibling instead — to lock the wrapperRef-based fix against regressing
 * back to a getElementById lookup.
 */
describe("OnlyOfficeEditor — activePane tracking survives the real SDK's container replacement (#28 follow-up)", () => {
  beforeEach(() => {
    window.DocsAPI = {
      DocEditor: class {
        constructor(containerId: string) {
          const container = document.getElementById(containerId);
          const parent = container?.parentElement;
          const iframe = document.createElement("iframe");
          if (parent) {
            parent.insertBefore(iframe, container ?? null);
            container?.remove();
          }
        }
        destroyEditor() {}
      },
    };
  });

  afterEach(() => {
    cleanup();
    delete (window as { DocsAPI?: unknown }).DocsAPI;
    useWorkspaceStore.setState({
      docPanelOpen: false,
      canvasVisible: true,
      fullScreenEditor: false,
      activePane: "canvas",
    });
  });

  it('still flips activePane to "doc" on real iframe focus even though the id-bearing container is gone', async () => {
    useWorkspaceStore.setState({
      docPanelOpen: true,
      canvasVisible: true,
      fullScreenEditor: false,
      activePane: "canvas",
    });
    await renderEditor();

    // Confirm this test actually replicates the real bug's precondition —
    // no element anywhere carries an id containing "onlyoffice-container".
    const stale = Array.from(document.querySelectorAll("[id]")).some((el) =>
      el.id.includes("onlyoffice-container")
    );
    expect(stale).toBe(false);

    const iframe = document.querySelector("iframe")!;
    act(() => {
      iframe.focus();
      window.dispatchEvent(new Event("blur"));
    });

    await waitFor(() => {
      expect(useWorkspaceStore.getState().activePane).toBe("doc");
    });
  });

  // A prior merge silently resurrected the old getElementById-based blur
  // effect alongside the wrapperRef-based fix — both registered their own
  // "blur" listener on window, and the stale one was a no-op against the
  // real SDK's container-replacement DOM (asserted above) so this class of
  // bug is invisible to a behavioral assertion alone. Pin the listener
  // count directly so a reintroduced duplicate effect fails loudly here
  // instead of only surfacing via live production verification again.
  it("registers exactly one window blur listener (locks against the duplicate-effect merge artifact)", async () => {
    const addSpy = vi.spyOn(window, "addEventListener");
    const removeSpy = vi.spyOn(window, "removeEventListener");
    useWorkspaceStore.setState({
      docPanelOpen: true,
      canvasVisible: true,
      fullScreenEditor: false,
      activePane: "canvas",
    });
    const { unmount } = await renderEditor();

    const blurAddCount = addSpy.mock.calls.filter(([type]) => type === "blur").length;
    expect(blurAddCount).toBe(1);

    unmount();
    const blurRemoveCount = removeSpy.mock.calls.filter(([type]) => type === "blur").length;
    expect(blurRemoveCount).toBe(1);

    addSpy.mockRestore();
    removeSpy.mockRestore();
  });
});
