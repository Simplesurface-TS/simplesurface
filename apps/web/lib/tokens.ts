/**
 * Design tokens for the Blitz web UI.
 *
 * Keep this module small and free of side effects so it can be
 * imported anywhere (client or server components) without pulling
 * in React or styling. Numeric tokens are plain numbers; CSS
 * surface colors and shadows remain in globals.css as CSS custom
 * properties so they respond to light/dark mode at runtime.
 *
 * The canonical sources of truth:
 *   - Colors / shadows / fonts: CSS variables in styles/globals.css
 *   - Icon sizing / z-index / durations: this file
 *
 * To add a new token, put it here AND document where it's used so
 * later refactors don't have to hunt.
 */

/**
 * Icon sizes in px. Used wherever `<Lucide size={n} />` is called
 * so scale stays consistent across every button and header.
 *
 *   sm: dense inline contexts (tag pills, table-cell chevrons, kbd keys)
 *   md: standard button icons (block-shell floating panel, sidebar items)
 *   lg: header icons, palette items
 *   xl: hero icons (empty states, modals)
 */
export const ICON_SIZE = {
  sm: 12,
  md: 14,
  lg: 16,
  xl: 20,
} as const;

export type IconSize = keyof typeof ICON_SIZE;

/**
 * Z-index scale. Having numeric tokens beats reaching for `z-50`
 * in Tailwind without context — it's easy to accidentally stack
 * a tooltip above a modal. Keep this list monotonically ordered.
 */
export const Z = {
  base: 0,
  /** Canvas chrome that sits just above the ReactFlow pane. */
  canvasChrome: 10,
  /** Block-frame hover toolbar — above its own block. */
  blockToolbar: 20,
  /** Floating palette above the canvas. */
  palette: 30,
  /** Popovers, tooltips, context menus. */
  popover: 40,
  /** Modal dialogs — above all canvas chrome. */
  modal: 60,
  /** Toast notifications — always on top. */
  toast: 80,
} as const;

/**
 * Animation durations in ms. Pair with `transition-duration` classes
 * or inline style. Keep this short list; durations above 300ms feel
 * sluggish in a productivity tool.
 */
export const DURATION = {
  /** Micro interactions: hover tint, focus ring. */
  fast: 120,
  /** Standard transitions: panel slide, dropdown open. */
  base: 200,
  /** Emphatic transitions: modal enter, sheet slide. */
  slow: 300,
} as const;
