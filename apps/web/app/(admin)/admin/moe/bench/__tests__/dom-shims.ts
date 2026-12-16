/**
 * What React Flow needs of the DOM that jsdom does not have: a ResizeObserver that never fires (the map gives every
 * node explicit width and height, so nothing waits on a measurement). Install before rendering the Map tab.
 */
export function installFlowShims(): void {
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  }
  if (typeof globalThis.DOMMatrixReadOnly === "undefined") {
    globalThis.DOMMatrixReadOnly = class {
      m22 = 1;
    } as unknown as typeof DOMMatrixReadOnly;
  }
}
