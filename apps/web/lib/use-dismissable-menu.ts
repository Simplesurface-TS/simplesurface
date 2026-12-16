"use client";

/**
 * Outside-click dismissal for hand-rolled dropdowns / popovers.
 *
 * Why this hook exists (Sprint 12.5d/e):
 *
 *   The naive pattern for a self-managed menu is to attach a global
 *   `mousedown` listener that calls `onClose()`, then add
 *   `onMouseDown={(e) => e.stopPropagation()}` to the menu div so
 *   clicks INSIDE the menu don't trigger the closer. That works for
 *   pre-React-17 (synthetic and native bubble in lock-step) but
 *   breaks in React 17+:
 *
 *     1. user mousedowns on a menu item
 *     2. native event fires on the item, bubbles toward document
 *     3. React's listener (at root) catches and dispatches the
 *        synthetic event tree; `stopPropagation` halts the SYNTHETIC
 *        event there, but the NATIVE event keeps bubbling
 *     4. document.mousedown fires → onClose() → menu unmounts
 *     5. the click event never reaches the menu item's onClick — the
 *        button is gone before click resolves
 *
 *   Symptom: menu visibly closes, no toast, no API call, no console
 *   error. Caught Sprint 12.5d (`c6e2062` hotfix) by user-reported
 *   "New Word doesn't work" + a curl smoke that proved the API was
 *   fine. The hotfix added `e.nativeEvent.stopImmediatePropagation()`
 *   alongside the synthetic `stopPropagation()` — works, but the
 *   ceremony has to live on every menu wrapper and one missed file
 *   silently breaks production.
 *
 *   Sprint 12.5e replaces the ceremony with this hook. Instead of
 *   trying to halt the propagation cascade, the closer asks "was the
 *   click inside any of my registered surfaces?" via `Node.contains`.
 *   No stopPropagation, no native-vs-synthetic ordering concerns.
 *
 * Usage:
 *
 *   const menuRef = useRef<HTMLDivElement>(null);
 *   const triggerRef = useRef<HTMLButtonElement>(null);
 *   useDismissableMenu({
 *     open,
 *     onDismiss: () => setOpen(false),
 *     contentRef: menuRef,
 *     triggerRef,            // optional
 *   });
 *
 *   <button ref={triggerRef} onClick={() => setOpen((v) => !v)}>…</button>
 *   {open && <div ref={menuRef} role="menu">…</div>}
 *
 * `triggerRef` is optional but recommended: without it, clicking the
 * trigger button while the menu is open hits the document closer
 * (because the button is "outside" the menu content), runs onClose,
 * THEN the toggle's onClick fires and re-opens — visible flicker.
 * Including the trigger ref makes the trigger count as "inside" so
 * the closer is a no-op there and the React click handler owns the
 * state flip.
 *
 * Listens on `mousedown` (not `click`) intentionally: matches the
 * React 17+ ordering issue this hook is built to dodge, and more
 * importantly fires earlier than `click`, so a click that started
 * outside but ended inside (drag-select edge case) doesn't keep the
 * menu open spuriously.
 *
 * Escape key support: also dismisses on Escape, since every menu
 * surface in Blitz follows the convention. Mirrors what Radix
 * dropdowns do; users expect it.
 */

import { useEffect, type RefObject } from "react";

export interface UseDismissableMenuOptions {
  /** Whether the menu is currently open. The hook is a no-op when false. */
  open: boolean;
  /** Called on outside mousedown OR Escape keydown. */
  onDismiss: () => void;
  /** Required. Ref to the menu / popover content. */
  contentRef: RefObject<HTMLElement | null>;
  /**
   * Optional. Ref to the toggle button that opens the menu. When
   * provided, clicks on it are also treated as "inside" so the
   * closer doesn't fight the React onClick that flips state.
   */
  triggerRef?: RefObject<HTMLElement | null>;
}

export function useDismissableMenu({
  open,
  onDismiss,
  contentRef,
  triggerRef,
}: UseDismissableMenuOptions): void {
  useEffect(() => {
    if (!open) return;

    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      // "Inside" = inside content, OR inside the trigger if one was
      // registered. Both refs are checked because the trigger lives
      // outside the menu content but should still count as a safe
      // click destination.
      if (contentRef.current?.contains(target)) return;
      if (triggerRef?.current?.contains(target)) return;
      onDismiss();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onDismiss();
    };

    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, onDismiss, contentRef, triggerRef]);
}
