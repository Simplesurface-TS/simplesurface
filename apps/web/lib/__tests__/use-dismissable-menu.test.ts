// @vitest-environment jsdom

/**
 * Sprint 12.5e — tests for the useDismissableMenu hook.
 *
 * The whole reason the hook exists is the React-17+ synthetic-vs-
 * native event ordering trap (see use-dismissable-menu.ts header).
 * The most important regression test here is therefore the one that
 * dispatches a NATIVE mousedown event with a target inside the menu
 * content and asserts the closer does NOT fire — that's the exact
 * shape that broke production in Sprint 12.5d.
 *
 * Why this category of bug doesn't surface in vitest's unit tests
 * with @testing-library/user-event was already noted in the 12.5d
 * commit message: user-event simulates clicks at the React-handler
 * level. Here we drop into raw DOM events so the contains-check
 * logic is exercised the same way the real document listener is.
 */

import { describe, expect, it, vi, afterEach } from "vitest";
import { renderHook, cleanup } from "@testing-library/react";
import type { RefObject } from "react";
import { useDismissableMenu } from "../use-dismissable-menu";

/**
 * `React.createRef()` produces a ref with a non-configurable `.current`
 * — fine in real components (React assigns it via the renderer's
 * internal hook), but jsdom can't reach in to set it. The hook only
 * reads `.current`, so a plain object satisfies the contract. Helper
 * keeps the boilerplate out of every test.
 */
function refTo<T extends HTMLElement>(el: T): RefObject<T> {
  return { current: el };
}

afterEach(() => {
  cleanup();
});

/**
 * Build a content + trigger pair attached to document.body so the
 * hook's `contains` checks have real DOM nodes to walk. Returns a
 * teardown to clean up between tests; jsdom doesn't auto-reset
 * document.body across renderHook calls.
 */
function setupDom() {
  const trigger = document.createElement("button");
  trigger.dataset.testid = "trigger";
  document.body.appendChild(trigger);

  const menu = document.createElement("div");
  menu.dataset.testid = "menu";
  const item = document.createElement("button");
  item.dataset.testid = "menu-item";
  menu.appendChild(item);
  document.body.appendChild(menu);

  const outside = document.createElement("button");
  outside.dataset.testid = "outside";
  document.body.appendChild(outside);

  return {
    trigger,
    menu,
    item,
    outside,
    teardown: () => {
      trigger.remove();
      menu.remove();
      outside.remove();
    },
  };
}

describe("useDismissableMenu", () => {
  it("does not attach listeners while open=false (no-op)", () => {
    const onDismiss = vi.fn();
    const { menu, outside, teardown } = setupDom();
    const contentRef = refTo(menu);

    renderHook(() =>
      useDismissableMenu({
        open: false,
        onDismiss,
        contentRef,
      })
    );

    outside.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(onDismiss).not.toHaveBeenCalled();

    teardown();
  });

  it("calls onDismiss when a native mousedown lands outside the menu content", () => {
    const onDismiss = vi.fn();
    const { menu, outside, teardown } = setupDom();
    const contentRef = refTo(menu);

    renderHook(() =>
      useDismissableMenu({
        open: true,
        onDismiss,
        contentRef,
      })
    );

    outside.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(onDismiss).toHaveBeenCalledTimes(1);

    teardown();
  });

  /**
   * THE regression test — exact shape of the Sprint 12.5d production
   * bug. A native mousedown bubbles up from inside the menu content
   * to document. Pre-hook, the closer would fire and tear down the
   * menu before the click reached its handler. With the hook, the
   * contains-check finds the target inside contentRef and the closer
   * is a no-op.
   *
   * If this test ever fails, every hand-rolled menu in the app is
   * silently broken — keep it loud, keep the message explicit.
   */
  it("does NOT call onDismiss when a native mousedown originates inside the menu content (Sprint 12.5d regression guard)", () => {
    const onDismiss = vi.fn();
    const { menu, item, teardown } = setupDom();
    const contentRef = refTo(menu);

    renderHook(() =>
      useDismissableMenu({
        open: true,
        onDismiss,
        contentRef,
      })
    );

    // The exact shape of the production bug: a real native mousedown
    // event with a target deep inside the menu content. The closer
    // must walk up via Node.contains() and conclude "this is inside,
    // do nothing."
    item.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(
      onDismiss,
      "menu must NOT close when the user clicks an item inside it — this is the 12.5d regression"
    ).not.toHaveBeenCalled();

    teardown();
  });

  it("does NOT call onDismiss when mousedown lands on the registered trigger button", () => {
    const onDismiss = vi.fn();
    const { trigger, menu, teardown } = setupDom();
    const contentRef = refTo(menu);
    const triggerRef = refTo(trigger);

    renderHook(() =>
      useDismissableMenu({
        open: true,
        onDismiss,
        contentRef,
        triggerRef,
      })
    );

    // Without triggerRef, this would fire onDismiss (button is
    // outside the menu div); the React onClick handler that flips
    // open=false would then run and re-toggle to true → flicker.
    // With triggerRef, the closer is a no-op here and the React
    // onClick owns the state.
    trigger.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(onDismiss).not.toHaveBeenCalled();

    teardown();
  });

  it("calls onDismiss on Escape keydown while open", () => {
    const onDismiss = vi.fn();
    const { menu, teardown } = setupDom();
    const contentRef = refTo(menu);

    renderHook(() =>
      useDismissableMenu({
        open: true,
        onDismiss,
        contentRef,
      })
    );

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);

    teardown();
  });

  it("ignores other keys", () => {
    const onDismiss = vi.fn();
    const { menu, teardown } = setupDom();
    const contentRef = refTo(menu);

    renderHook(() =>
      useDismissableMenu({
        open: true,
        onDismiss,
        contentRef,
      })
    );

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    expect(onDismiss).not.toHaveBeenCalled();

    teardown();
  });

  it("removes its listeners on unmount and on open=false transition", () => {
    const onDismiss = vi.fn();
    const { menu, outside, teardown } = setupDom();
    const contentRef = refTo(menu);

    const { rerender, unmount } = renderHook(
      ({ open }: { open: boolean }) =>
        useDismissableMenu({
          open,
          onDismiss,
          contentRef,
        }),
      { initialProps: { open: true } }
    );

    // Confirm baseline.
    outside.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    onDismiss.mockClear();

    // Flip to closed → listener should detach.
    rerender({ open: false });
    outside.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(onDismiss).not.toHaveBeenCalled();

    // Re-open + unmount → listener should detach.
    rerender({ open: true });
    unmount();
    outside.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(onDismiss).not.toHaveBeenCalled();

    teardown();
  });
});
