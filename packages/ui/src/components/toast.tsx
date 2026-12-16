"use client";

import { Toaster as SonnerToaster } from "sonner";

/**
 * Toast styling used to be four hard-coded light-theme hex values
 * (`#1A1A1A` on `#FFF8F0`, no border, no shadow). In dark mode the page
 * background is `#1c1a17`, so a borderless near-black toast sat on a
 * near-black page and was effectively invisible — and an error read
 * exactly like a success.
 *
 * The fill now comes from the theme's own variables, so it inverts with
 * the theme (dark chip in light mode, light chip in dark mode), and a 1px
 * parchment rim keeps the edge readable either way. `toast.error(...)`
 * additionally gets a semantic-error bar down its leading edge, so the
 * two kinds of message are told apart without reading them.
 *
 * Plain CSS rather than utility classes on purpose: sonner injects its own
 * `[data-sonner-toast]` rules, and an attribute selector of equal
 * specificity would make the winner depend on stylesheet order.
 */
const TOAST_CSS = `
[data-sonner-toaster] [data-sonner-toast] {
  background: var(--color-ink-black, #1a1a1a);
  color: var(--color-paper-white, #fff8f0);
  border: 1px solid var(--color-paper-parchment, #ded4c2);
  border-radius: 4px;
  box-shadow: none;
  font-family: "Inter", "Helvetica Neue", sans-serif;
  font-size: 13px;
}
[data-sonner-toaster] [data-sonner-toast][data-type="error"] {
  border-left: 3px solid var(--color-semantic-error, #b85c5c);
}
[data-sonner-toaster] [data-sonner-toast][data-type="success"] {
  border-left: 3px solid var(--color-semantic-success, #5b8c5a);
}
`;

function Toaster() {
  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: TOAST_CSS }} />
      <SonnerToaster position="bottom-center" />
    </>
  );
}

export { Toaster };
export { toast } from "sonner";
