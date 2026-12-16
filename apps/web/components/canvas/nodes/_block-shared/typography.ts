/**
 * Sprint 38A — block typography registry.
 *
 * The eight role-locked text utility classes are defined as plain CSS
 * rules in `apps/web/styles/globals.css` (lines under "Sprint 38A —
 * block design foundation"). Tailwind v4's JIT picks them up the same
 * way it picks up any utility — consumers write `className="text-block-title"`
 * and the rule resolves at build time.
 *
 * This file exposes the role names as a typed registry so 38B and
 * beyond can reference them through the type system instead of free-
 * stringing class names. See the brief table at
 * `sprint-38-block-redesign-brief.md` lines 106-117 for the per-role
 * size/family/usage spec; keep that table, the CSS rules, and this
 * registry in lockstep.
 *
 * Why a TS registry rather than a Tailwind plugin or `tailwind.config`
 * extension:
 *   - The web app is on Tailwind v4 with no `tailwind.config.*` —
 *     theme tokens live in `globals.css` `@theme` blocks already, so
 *     adding the typography utilities there keeps one source of truth
 *     for design tokens.
 *   - A TS plugin file would add a build dependency without buying
 *     anything the CSS rules don't already give us.
 *   - This registry stays additive: lower-friction option per the
 *     38A brief, no new toolchain plumbing.
 */

export const BLOCK_TEXT_ROLES = [
  "text-block-title",
  "text-shell-title",
  "text-block-body",
  "text-block-dense",
  "text-block-num",
  "text-block-eyebrow",
  "text-block-meta",
  "text-block-aside",
] as const;

export type BlockTextRole = (typeof BLOCK_TEXT_ROLES)[number];

/**
 * Per-role spec — kept colocated with the registry so a future
 * non-Tailwind consumer (e.g. a PDF export pipeline) can resolve the
 * same scale from a single place. The CSS rules in `globals.css` are
 * the authoritative source for browser rendering; this map mirrors
 * them for reference / tests / non-CSS contexts.
 */
export interface BlockTextRoleSpec {
  fontFamilyVar: "--font-body" | "--font-display" | "--font-mono" | "--font-italic";
  fontSizePx: number;
  lineHeight: number;
  fontWeight: 400 | 500 | 600;
  italic?: boolean;
  uppercase?: boolean;
  letterSpacingEm?: number;
}

export const BLOCK_TEXT_ROLE_SPEC: Record<BlockTextRole, BlockTextRoleSpec> = {
  "text-block-title": {
    fontFamilyVar: "--font-body",
    fontSizePx: 15,
    lineHeight: 1.3,
    fontWeight: 600,
  },
  "text-shell-title": {
    fontFamilyVar: "--font-display",
    fontSizePx: 16,
    lineHeight: 1.2,
    fontWeight: 400,
  },
  "text-block-body": {
    fontFamilyVar: "--font-body",
    fontSizePx: 14,
    lineHeight: 1.6,
    fontWeight: 400,
  },
  "text-block-dense": {
    fontFamilyVar: "--font-body",
    fontSizePx: 13,
    lineHeight: 1.5,
    fontWeight: 400,
  },
  "text-block-num": {
    fontFamilyVar: "--font-mono",
    fontSizePx: 13,
    lineHeight: 1.5,
    fontWeight: 400,
  },
  "text-block-eyebrow": {
    fontFamilyVar: "--font-body",
    fontSizePx: 10,
    lineHeight: 1,
    fontWeight: 600,
    uppercase: true,
    letterSpacingEm: 0.06,
  },
  "text-block-meta": {
    fontFamilyVar: "--font-mono",
    fontSizePx: 10,
    lineHeight: 1.4,
    fontWeight: 400,
  },
  "text-block-aside": {
    fontFamilyVar: "--font-italic",
    fontSizePx: 13,
    lineHeight: 1.5,
    fontWeight: 400,
    italic: true,
  },
};
