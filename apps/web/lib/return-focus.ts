/**
 * Review N-5 — dialogs opened from a menu or from state have no trigger for Radix to give focus back to, so
 * after they close focus fell to <body>. Pass the element that opened them; on close it gets focus again.
 */
export function returnFocusOnClose(getElement: (() => HTMLElement | null | undefined) | undefined) {
  return (event: Event) => {
    const el = getElement?.();
    if (!el || !el.isConnected) return;
    event.preventDefault();
    el.focus();
  };
}
