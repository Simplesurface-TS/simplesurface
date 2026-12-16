# ADR-0008: Design system contract + accessibility commitment

- **Status**: accepted
- **Date**: 2026-04-15
- **Author**: CTPO

## Context

Blitz's visual identity is the Broadsheet design language — warm
paper, dark ink, amber accents, Instrument Serif headlines. The
token system has been built out in `apps/web/styles/globals.css`
with both light and dark mode values for every color variable.
The dark mode toggle is wired in the topbar and persists via
local storage.

What we've been missing:

1. **A documented contract.** Component authors don't have a
   one-pager telling them what tokens exist, when to use which,
   and what's forbidden (raw hex, ad-hoc rgba).
2. **Lint enforcement of basic accessibility.** Up until now,
   nothing caught missing alt text, click handlers on
   non-interactive elements, or other low-hanging a11y bugs.
3. **A path to WCAG 2.1 AA.** The user-facing commitment is to
   ship a product that's usable on a screen reader, with keyboard
   nav, with sufficient color contrast. There's no plan that gets
   us from "it kind of works" to "compliant."

## Decision

Three commitments captured here:

1. **Design tokens are the only source of color, spacing,
   typography.** Components `style={{}}` props reference
   `var(--color-*)`, `var(--font-*)`, etc. Raw hex values, raw
   `rgba(...)`, and raw pixel values for spacing scale tokens
   are forbidden in component code. PR reviewers reject inline
   hex; `eslint-plugin-no-color-literals` is a future addition
   to enforce this in lint.
2. **`eslint-plugin-jsx-a11y` runs on every PR.** Recommended
   rule set is on. Specific rules tuned in `eslint.config.mjs`
   based on our existing patterns (e.g. `no-autofocus` is "warn"
   not "error" because we use it legitimately in a few inline-
   edit flows we'll migrate over time).
3. **WCAG 2.1 AA is the launch bar.** Before we open Blitz to
   external users, we run an axe-core audit (manual via
   browser plugin + automated via Playwright) and resolve all
   level-A and level-AA violations. Tracked as a launch checklist
   item, not a per-feature gate, because most a11y work happens
   in component refactors rather than feature commits.

Dark mode is feature-complete from a code perspective: the token
system has light + dark values for every variable, every component
references the variables, the toggle persists. Visual fidelity
in dark mode is a manual-review-with-screenshots exercise, not
something we automate today.

## Rationale

- **Tokens > inline values.** Tokens give us dark mode for free,
  give us future themes for free (high-contrast mode, brand
  customisation), and let designers iterate on the palette
  without grepping the codebase.
- **Lint catches the biggest a11y category cheaply.** Most
  accessibility bugs are mechanical — missing alt, wrong role,
  no keyboard handler. jsx-a11y's recommended rules catch ~70%
  of them at lint time. The expensive 30% is real screen-reader
  testing, which lives at the launch-checklist level.
- **WCAG 2.1 AA is the right bar.** AAA is overkill for an
  internal tool. A is too lax. AA is the standard most enterprise
  buyers expect and what an analyst with a vision impairment
  needs.
- **Defer Lighthouse / axe-in-CI.** We could wire axe-core into
  Playwright on every PR. We're deferring because the per-PR
  signal is noisy on a UI that's still rapidly evolving — every
  legitimate refactor would generate spurious a11y diffs. Better
  to do periodic axe sweeps and treat each round as a focused
  cleanup pass.

## Consequences

- New components inherit the token contract by convention. No
  net-new hex values may land in `apps/web/components/`.
- jsx-a11y warnings appear in the per-PR lint output. PR authors
  fix the easy ones; complex ones go on the a11y backlog.
- Adding a new color requires editing `globals.css` (light + dark
  values both required). Reviewer checklist item.
- Future ADR will document: keyboard navigation patterns
  (modal focus traps, canvas keyboard shortcuts, palette nav),
  screen reader announcements for live regions (Moe activity,
  save status), and the a11y CI plan once the warning baseline
  is clean enough to ratchet to errors.

## Alternatives considered

- **Tailwind with the design tokens baked in.** Already done —
  Tailwind utility classes resolve to `var(--color-*)` because
  we use Tailwind v4's `@theme` directive. The remaining concern
  is `style={{}}` inline hex values, which Tailwind doesn't help
  with; that's why the contract above is needed.
- **Design tokens as TypeScript constants.** Rejected. CSS
  variables compose better with the dark mode mechanism (`.dark`
  class swap) and don't require a JS rebuild to retheme.
- **WCAG 2.1 AAA.** Rejected for now. The cost (e.g. 7:1 contrast
  ratios on every text + background pair) would force the
  Broadsheet palette into harsher colors that lose the warm-paper
  feel. AA is the right balance.
- **Per-PR axe-core gate.** Deferred. We'll revisit when the
  warning baseline is clean and the UI has stabilised enough that
  the gate adds signal not noise.

## References

- `apps/web/styles/globals.css` (token system, light + dark)
- `eslint.config.mjs` (jsx-a11y rules)
- `apps/web/components/workspace/topbar.tsx` (dark mode toggle)
- Future: `docs/runbooks/accessibility-audit.md` (axe-core
  procedure, lands with first formal audit)
