# Canvas BlockShell + Unified Chrome Spec — 2026-05-13 (LOCKED)

Status: LOCKED for v1. Authored after Joshua's review of `docs/audit/CANVAS_ARTIFACTS_AUDIT.md` (2026-05-13).

Scope: redesign of the per-block wrapper (BlockShell), the floating action chrome, the context-view popover, the fullscreen expand affordance, and the canvas keyboard surface. Production code is out of scope for this PR.

Anchor read (diagnostic basis): `docs/audit/CANVAS_ARTIFACTS_AUDIT.md`.

---

## 1. Design pillars

Joshua's verbatim brief (preserved):

> "the canvas is where we can shine. So we really want to drive performance and ease (shortcuts are an important consideration). What I would really love: artifacts created through Moe, copy-pasting or creating from scratch — all resemble each other and stay tightly aligned. I think hover items should present outside the block itself — including drag, expand, send to Moe, (delete, archive etc — but don't complicate), and context view (I am sure you understand this one) — will literally all the other information that is not the direct result"

Translated into pillars:

1. **The canvas is where we shine.** Block UX is held to a higher polish bar than the rest of the platform; performance and keyboard ergonomics are first-class, not P2.
2. **One block, one shape.** Every block — AI-generated, pasted, or hand-created — wears the same chrome. No bespoke per-type toolbar contracts. (Resolves cross-cutting B/B10 in the audit.)
3. **The block surface is the artifact, nothing else.** No metadata, source pills, cost rows, or feedback footers inside the block body. (Resolves audit B5/B10.)
4. **Chrome lives outside the block.** All hover-revealed affordances render in a floating panel above the block. Inside the block is content only; the panel is action only; the popover is information only.
5. **Shortcuts are a first-class surface.** Every floating-panel button has a keyboard mirror. The keyboard table is treated as design surface, not an afterthought.
6. **Don't complicate.** Archive, magnetic-snap, side-pane mode, and other "nice but extra" affordances are explicitly deferred. v1 ships the small, fast, predictable shape.

---

## 2. BlockShell component contract

`BlockShell` is the single wrapper every canvas block type uses. It owns the selection outline, hover detection, resize handles, drag-handle routing, the floating action panel, the context-view popover anchor, and the expand-to-fullscreen path. Block-type components render the artifact body only.

### 2.1 Props shape (TypeScript)

```ts
type BlockType =
  | "text"
  | "note"
  | "table"
  | "image"
  | "agent-result"
  | "chart"
  | "group"
  | "research-prompt"
  | "skill-refusal";

type FloatingPanelSlot =
  | "drag" // universal — Grip icon, starts pointer drag
  | "expand" // universal — Maximize2 icon, opens fullscreen modal
  | "moe" // universal — Sparkles icon, Send to Moe
  | "context" // universal — Info icon, opens context-view popover
  | "delete" // universal — Trash2 icon, deletes (with confirm if non-empty)
  | "edit" // per-type — text, note, image alt
  | "regenerate" // per-type — agent-result, chart
  | "fork"; // per-type — any AI-emitted block

interface BlockShellProps {
  blockId: string;
  blockType: BlockType;
  /** Canonical block data, passed through to children via render-prop or shell context. */
  data: BlockData;
  selected: boolean;
  locked: boolean;
  /** Block-specific body. Renders inside the shell; no chrome of its own. */
  children: React.ReactNode;
  /** Per-block-type extra slots appended after the universal set. */
  extraSlots?: FloatingPanelSlot[];
  /** Optional override — research-prompt and skill-refusal opt out of certain slots. */
  hiddenSlots?: FloatingPanelSlot[];
  /** Resize policy — if omitted, defaults are read from a per-blockType registry. */
  resize?:
    | {
        minWidth: number;
        minHeight: number;
        maxWidth?: number;
        maxHeight?: number;
      }
    | false;
  /** Optional Moe-prefill label override; defaults to a per-type label like `Text — "first 28 chars…"` */
  moeLabel?: string;
}
```

`data` is passed through via either a render-prop (`children` as `(ctx) => ReactNode`) or a `BlockShellContext` — the implementer's call; the contract is that the body never reads from the canvas store directly for its OWN block, it reads from the shell context. This is what fixes the BlockFrame:91 selector problem (see Section 9).

### 2.2 Slot system for the floating panel

**Universal slots (every block, in this order, left to right):**

| Slot    | Icon (lucide) | Action                                                    |
| ------- | ------------- | --------------------------------------------------------- |
| drag    | `Grip`        | Pointer-down → drives React Flow node drag                |
| expand  | `Maximize2`   | Opens the fullscreen modal (Section 6)                    |
| moe     | `Sparkles`    | Sends the block to Moe; mirrors today's `askMoe` path     |
| context | `Info`        | Toggles the context-view popover (Section 4)              |
| delete  | `Trash2`      | Deletes the block; confirms if block has children/content |

A thin 1px separator follows the universal set if any per-type extras are present.

**Per-block-type extras (in order):**

| Block type      | Extras appended                            |
| --------------- | ------------------------------------------ |
| text            | `edit`                                     |
| note            | `edit`                                     |
| table           | `edit` (toggles edit-mode — see Section 5) |
| image           | `edit` (edit alt-text)                     |
| agent-result    | `regenerate`, `fork`                       |
| chart           | `regenerate`                               |
| group           | (none)                                     |
| research-prompt | (none — hides `expand`; read-only viewer)  |
| skill-refusal   | (none — hides `expand` AND `moe`)          |

**Archive is intentionally not a slot in v1.** (Joshua: "don't complicate.")

### 2.3 Selection contract

Selection is purely visual + interactive on the shell, not on the inner body:

- **Default:** transparent 1px border, `var(--paper-parchment)`.
- **Hover (not selected):** transparent 1px border + floating chrome panel becomes visible.
- **Selected:** 2px outline using the existing `block-selected` class from `block-card.tsx:69`. Outline draws on `box-shadow: 0 0 0 2px var(--ink-charcoal)` so the block's geometric width/height does not shift on select (resolves audit Section 1.5 layout-shift complaint on agent-result).
- **Selected + hover:** floating panel visible.
- **Locked:** 1px dashed border, `var(--ink-charcoal-40)`. Floating panel still appears; `edit`, `regenerate`, `delete` slots render disabled with a lock tooltip.

Multi-select: rendering rule is unchanged (each block shows its own outline). The floating panel only shows on the most-recently-hovered or single-selected block; multi-select uses the `MultiSelectToolbar` that already exists.

### 2.4 Resize

NodeResizer attaches to `BlockShell`, NOT to the inner body. Single point of resize policy across the entire suite.

- Resize is enabled when `resize !== false` AND `!locked` AND `selected`.
- 4 corner handles + 4 edge handles, 10×10, rendered on selection only (matches today's chart/table behavior).
- Per-blockType defaults (registry inside BlockShell):
  - text: `{ minWidth: 240, minHeight: 48, maxWidth: 720 }`
  - note: `{ minWidth: 200, minHeight: 80 }`
  - table: `{ minWidth: 320, minHeight: 160 }`
  - image: `{ minWidth: 120, minHeight: 80 }` — aspect-ratio locked (Shift to free)
  - agent-result: `{ minWidth: 320, minHeight: 200 }`
  - chart: `{ minWidth: 280, minHeight: 200 }`
  - group: `{ minWidth: 240, minHeight: 120 }`
  - research-prompt: resize disabled
  - skill-refusal: resize disabled

---

## 3. Floating chrome panel — anatomy

The floating panel is the single home for hover/select-time actions. Nothing else floats above blocks; nothing else lives inside them.

### 3.1 Anchor

- **Always above the block.** Vertically offset 8px above the block's top edge. Horizontally centered on the block.
- **Predictability over elegance.** Magnetic-snap-to-corner is explicitly deferred (Section 10).
- **Viewport collision:** if the block's top edge is < 40px from the viewport top after canvas transform, the panel snaps below the block (same 8px offset, same horizontal center). This is the ONLY auto-relocation case in v1.

### 3.2 Visual register

The panel matches the canvas zoom-controls pill exactly. This is a deliberate design-system lock — if zoom-controls drifts, the panel drifts with it.

- Height: `h-7` (28px).
- Border-radius: `rounded-md` (6px).
- Background: `var(--paper-white)`.
- Border: 1px solid `var(--paper-parchment)`.
- Shadow: `var(--shadow-elevation-1)`.
- Padding: `px-1.5 py-0` (6px horizontal, 0 vertical — buttons set their own height).
- Gap between buttons: 2px.
- Separator (between universal and per-type extras): 1px wide, `h-4`, `bg-paper-parchment`, 4px margins.

### 3.3 Visibility

- **Show on:** block hover (anywhere within the block's bounding box) OR block selected.
- **Hide on:** mouse-leave AND deselected, with a **150ms delay**. The delay lets the user cross the 8px gap from block top edge to the panel without flicker.
- The panel itself counts as part of the "hover region" — moving the pointer onto the panel keeps it visible.
- During drag, the panel hides immediately.
- During fullscreen-expand modal, the panel is not rendered.

### 3.4 Button set

Left to right, universal set:

```
[Grip] [Maximize2] [Sparkles] [Info] [Trash2]   |   [extras…]
 drag   expand      moe         ctx    delete       per-type
```

All buttons:

- Wrapper: `w-7 h-7` (28×28px), `flex items-center justify-center`, `rounded`.
- Icon: lucide-react, `size={14}`.
- Hover: `bg-paper-cream` (subtle warm gray hover).
- Active/pressed: `bg-paper-parchment`.
- Disabled (locked): `opacity-50 cursor-not-allowed`, tooltip "Block is locked".
- Tooltip: 250ms hover-open, anchored above the button (so above the panel), single-line.

### 3.5 Drag handle

This is the load-bearing fix for the audit's text/image drag bugs.

- The **Grip button** is the canonical drag handle. Pointer-down on Grip → React Flow node drag.
- The **entire block body** is `nodrag nopan`. Click anywhere inside the block does NOT start a drag.
- This carves up the gesture model cleanly:
  - **Click on block body:** select.
  - **Click on selected block body:** enter edit (per-type semantics).
  - **Pointer-down + drag on Grip:** move the block.
  - **Pointer-down + drag on a resize handle:** resize.
  - **No other drag entry points.**
- Resolves audit Section 1.1 (text drag-region is a thin frame) and Section 1.4 (image click swallows drag).

### 3.6 Keyboard mirror

Every panel button has a keyboard shortcut, active when the block is selected and NOT in edit mode. Full table in Section 7.

---

## 4. Context view popover

The context view is the home for everything that is NOT the artifact: provenance, citations, cost, tags, timestamps, history. Following Joshua's quote: _"context view ... will literally all the other information that is not the direct result"_.

### 4.1 Trigger

- Click the `Info` button on the floating panel.
- Press `Cmd+I` (Mac) / `Ctrl+I` (Win/Linux) when the block is selected.
- Clicking the trigger again, pressing Escape, or clicking outside closes it.

### 4.2 Anchor

- Anchored to the top-right corner of the block, opening down-right.
- If there's < 320px of horizontal space to the right of the block, anchor top-left, open down-left.
- If there's < 480px of vertical space below the block's top edge, anchor bottom-right, open up.
- Width: 320px (fixed).
- Max-height: 480px. Vertical overflow scrolls inside the popover.
- Surface: paper-white bg, paper-parchment 1px border, `shadow-elevation-2`, `rounded-lg`.

A "pop out to side-pane" affordance is explicitly deferred to v2 (Section 10).

### 4.3 Sections (vertical order)

| #   | Section            | Visibility                          | Content                                                                                       |
| --- | ------------------ | ----------------------------------- | --------------------------------------------------------------------------------------------- |
| 1   | Source             | Always                              | AI generated (skill name + run id link) / Pasted (timestamp) / Created manually (author + ts) |
| 2   | Citations          | AI blocks, or any with `sourceIds`  | `[1] [2] …` numbered list with title + URL + favicon. Empty state hidden.                     |
| 3   | Cost & model       | AI blocks only                      | Model id, USD cost, duration (ms→hms), input/output tokens. Hidden for non-AI.                |
| 4   | Generation history | AI blocks with parent runs or forks | Parent run links, regeneration count, fork lineage tree. Hidden if empty.                     |
| 5   | Tags               | Always                              | Existing tag chips: `Draft / Verified / Needs Review / Client-Ready / Stale`. Editable.       |
| 6   | Created / Modified | Always                              | `Created: 2026-05-13 14:32 by Joshua` / `Modified: 2026-05-13 14:50 by Moe`                   |

Section headers: `text-xs uppercase tracking-wide text-ink-charcoal-60`, 12px top padding, 4px bottom.

### 4.4 Close

- Click outside the popover.
- Press Escape (also deselects nothing — Esc on popover only closes popover).
- Click the `Info` button again.

---

## 5. Block surface — what's IN, what's OUT

Per-block-type contract. The "STAYS in block body" column is exhaustive — anything not listed there does NOT belong inside the block body in v1.

| Block           | STAYS in block body                                            | → Floating panel (action)                              | → Context view popover (info)                                                                                                                            |
| --------------- | -------------------------------------------------------------- | ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Text            | Tiptap prose only                                              | drag, expand, moe, delete, edit                        | citations, tags, created/modified, source                                                                                                                |
| Note            | Markdown body, optional todo checkbox                          | drag, expand, moe, delete, edit                        | **category dropdown moves to context view**, source, tags, created/modified                                                                              |
| Table           | Table grid only                                                | drag, expand, moe, delete, edit (toggles edit-mode)    | sources, cost, tags, created/modified. **Edit-mode toggle reveals per-row X / per-col X / add-row / add-col INSIDE the block, only while in edit mode.** |
| Image           | Image + caption (no pencil/alt-toolbar overlay)                | drag, expand, moe, delete, edit (edit alt)             | alt history, source path (gcs), dimensions (WxH), tags, created/modified                                                                                 |
| Agent-result    | Prose + footnote citation refs `[1] [2]` only                  | drag, expand, moe, delete, regenerate, fork            | full citations, query (`Q:` line), cost, model, **USEFUL feedback (thumbs + save)**, narration timeline, refute, tags, created/modified                  |
| Chart           | Chart only (Recharts canvas)                                   | drag, expand, moe, delete, regenerate                  | series data table, source dataset link, cost, model, tags, created/modified                                                                              |
| Group           | Label + child-count glyph (collapsed) / child slots (expanded) | drag, expand, moe, delete                              | child list with per-type counts, tags, created/modified                                                                                                  |
| Research-prompt | Prompt text + status chip                                      | drag, moe, delete (NO expand — read-only viewer)       | run lineage, originating skill, related result blocks                                                                                                    |
| Skill-refusal   | Reason + suggestion buttons                                    | drag, delete (NO expand, NO moe — refusal is terminal) | refusal metadata (skillRunId, skillName, reason, clarification)                                                                                          |

Migration impact (Joshua-visible):

- **Text:** no more separate hover toolbar — same chrome as everything else. Drag works (Grip).
- **Image:** gains the same chrome as text for the first time. Drag works. Pencil dies; alt-edit is in the panel. Lightbox dies; expand opens the fullscreen modal.
- **Agent-result:** loses the always-visible USEFUL footer, cite-pills are still inline (they're part of the artifact's signal), cost row drains to context view. Regenerate moves to the panel.
- **Note:** category dropdown drains to context view. Todo checkbox stays (it's part of the artifact's payload, not metadata).
- **Table:** dense hover surface from the audit (per-row X, per-col X, add-row, add-col) drains behind an "edit mode" toggle. Read-only mode is just a clean grid.

---

## 6. Expand → fullscreen modal

A single shared modal replaces the image lightbox (`ImageLightbox`) and adds the missing fullscreen for table, text, agent-result, chart, group, and note.

### 6.1 Trigger

- Click the `Maximize2` button on the floating panel.
- Press `Cmd+E` / `Ctrl+E` when the block is selected.
- Double-click anywhere inside the block body — fallback path.

### 6.2 Modal

- Position: `fixed`, full viewport minus 80px frame (40px inset each side, top, bottom).
- Background: `var(--paper-cream)`.
- Border: 1px solid `var(--paper-parchment)`.
- Border-radius: `rounded-lg`.
- Shadow: `var(--shadow-elevation-3)`.
- Backdrop: `bg-ink-charcoal/40` behind the modal, click-to-close.

### 6.3 Inside the modal

- The SAME block component renders at full-modal size — no special "expanded variant". The block reads its own `data` from the canvas store via its `blockId` (same path as in-canvas).
- The floating chrome panel is NOT rendered inside the modal.
- A modal header bar (h-10) shows: breadcrumb `Canvas > <block label>`, a `Trash2` quick-delete button (with confirm), and an `X` close button.
- Edits inside the modal write back to the canvas store live — closing the modal returns the user to a canvas where the block already shows the new content.

### 6.4 Close

- Escape key.
- Click the `X` close button.
- Click the backdrop.
- All three paths fire the same close handler; no Esc-traps inside the modal body (e.g. Tiptap captures Esc to exit edit, then the next Esc closes the modal — two-stage same as Section 7).

### 6.5 Research-prompt and skill-refusal

These two block types hide the `expand` slot. Their fullscreen affordance is the chat thread itself (research-prompt) or the originating skill run (skill-refusal). Double-click on these blocks does nothing.

---

## 7. Keyboard surface

All shortcuts are active when at least one block is selected. `Cmd` is Meta on Mac; `Ctrl` on Windows/Linux. Edit mode swallows most shortcuts — see "Edit mode exception" below.

| Shortcut               | Action                                                              |
| ---------------------- | ------------------------------------------------------------------- |
| `Enter` / `Space`      | Enter edit mode on the selected block                               |
| `Escape`               | Two-stage: edit mode → selected (out of edit); selected → deselect  |
| `Cmd+E` / `Ctrl+E`     | Expand to fullscreen modal                                          |
| `Cmd+M` / `Ctrl+M`     | Send to Moe (with feedback chip in Moe panel)                       |
| `Cmd+I` / `Ctrl+I`     | Open context view popover                                           |
| `Cmd+D` / `Ctrl+D`     | Duplicate selected block                                            |
| `Cmd+L` / `Ctrl+L`     | Toggle lock                                                         |
| `Backspace` / `Delete` | Delete selected block(s) (multi-select supported)                   |
| `Tab`                  | Cycle to the next block in z-order                                  |
| `Shift+Tab`            | Previous block in z-order                                           |
| `Cmd+A` / `Ctrl+A`     | Select all blocks                                                   |
| `Cmd+/` / `Ctrl+/`     | Open block-action palette (searchable mirror of the floating panel) |

**Edit-mode exception:** while a block is in edit mode (Tiptap focused, table cell editing, note textarea focused, etc.), only `Escape` is intercepted at the canvas level. Everything else (typing, `Tab` for cell nav, `Cmd+B` for bold, etc.) is passed through to the editor.

**Two-stage Escape:** first Esc exits edit mode but leaves the block selected. Second Esc deselects. This is the canvas-wide pattern (matches what the audit's B3 scenario should have done).

**Cmd+/ palette:** designed in this spec but the implementation ships in a follow-up PR. Stub for now: open a placeholder modal that lists the same actions in a flat list with a search input.

---

## 8. Migration table

Per-block-type touch-cost estimate and who owns the breaking change.

| Block           | Today                                                                                                         | Migrate cost                                                                                                                              | Owner of breaking change                                      |
| --------------- | ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Text            | Has hover toolbar via BlockFrame                                                                              | **S** — drop BlockFrame, wrap in BlockShell, add onDoubleClick fallback                                                                   | Joshua's edit bug resolves                                    |
| Note            | Has hover toolbar via BlockFrame; category dropdown inside header                                             | **S** — drop category from header, expose via context view                                                                                | —                                                             |
| Image           | NO BlockFrame at all                                                                                          | **M** — wrap in BlockShell (NEW chrome surface), retire click→lightbox, add expand button via panel                                       | Joshua's drag bug resolves; Moe push needs attachment payload |
| Table           | Hand-rolled chrome; very dense hover surface                                                                  | **M** — extract per-row X / per-col X / add-row / add-col into edit-mode toggle; re-architecture of hover surfaces; add fullscreen expand | Hover density resolves                                        |
| Agent-result    | Cite-pills inline + USEFUL footer always-visible + Pencil/Regenerate always-visible + cost row always-visible | **L** — drain ~5 chrome surfaces into context view + floating panel. Highest touch-cost.                                                  | The agent-result chrome unification                           |
| Chart           | Has BlockFrame + NodeResizer; cleanest already                                                                | **S** — swap BlockFrame for BlockShell                                                                                                    | —                                                             |
| Group           | NO BlockFrame                                                                                                 | **S** — wrap in BlockShell                                                                                                                | First-time Ask Moe affordance for groups                      |
| Research-prompt | `@deprecated`, NO BlockFrame                                                                                  | **XS** — wrap minimally; read-only viewer mode; hide `expand` slot                                                                        | —                                                             |
| Skill-refusal   | NO BlockFrame                                                                                                 | **XS** — minimal wrap; hide `expand` AND `moe`                                                                                            | —                                                             |

**Sizing legend:** XS = ≤ 1h. S = half a day. M = 1 day. L = 2 days.

**Recommended phasing:**

- Phase 1 (foundational): BlockShell component itself + Chart (cleanest) + Group + Research-prompt + Skill-refusal. These exercise the API but don't carry user-visible debt.
- Phase 2 (Joshua-blocking bugs): Text + Image + Note.
- Phase 3 (heaviest re-architecture): Table + Agent-result.

Phase 1 ships behind a feature flag `canvas.blockShell.v1`; flag flips on at Phase 3 completion.

---

## 9. Performance entanglement

These P2 items from the audit MUST land alongside the BlockShell migration because they are structurally entangled with the wrapper architecture. Joshua's call (in the context section): "any P2 perf fix that's structurally entangled with the BlockShell migration lands AS PART OF the BlockShell work."

**In scope for BlockShell PR(s):**

- **`block-frame.tsx:91` — `useCanvasStore((s) => s.blocks)` selector.** Switch to a per-id memoized selector (`useCanvasStore((s) => s.blocks.find(b => b.id === blockId), shallow)` or a dedicated `useBlock(id)` hook). BlockShell is the single subscriber per block; the block body reads `data` from shell context, not from the store. Net effect: a keystroke in one block re-renders one block, not every block.
- **Note's `useCanvasStore((s) => s.blocks.find(...))` pattern** — same fix; reads from shell context.
- **Agent-result's full-array subscription** — same fix.

**Explicitly OUT of scope for BlockShell PR(s) — separate follow-up PRs:**

- Tiptap `slashCommandExtension` stabilization in text-block (`text-block-node.tsx:170, 188`) — separate PR.
- Table `sortedRows = [...rows].sort(...)` memoization (`table-block-node.tsx:94`) — separate PR.
- Table virtualization for > 50 rows — separate PR (audit P2.3).
- Chart `transposeSeriesForCartesian` memoization — separate PR.
- Note `ReactMarkdown` memoization — separate PR.
- Agent-result static-prose / Tiptap 2-mode pattern — separate PR.

---

## 10. Out-of-scope / explicitly deferred

The following are knowingly deferred. Each has a one-line rationale.

- **Archive functionality.** Joshua: "don't complicate." v1 ships Delete only.
- **Magnetic-snap chrome panel anchor.** Always-above is locked for v1. Magnetic-snap-to-corner is a v2 polish item; the audit shows predictability has higher ROI than elegance right now.
- **Context-view side-pane mode.** Popover is locked for v1. Pop-out-to-side-pane is a v2 affordance; the popover satisfies the discovery use case.
- **Block-action command palette (`Cmd+/`).** Designed in Section 7 but ships as a follow-up PR. v1 stubs to a placeholder.
- **Right-click block menu unification.** The current menu (`Duplicate / Tags / Lock / Send to Document / Delete`) needs separate spec work — Ask Moe is missing, slot order is inconsistent with the floating panel, and Send to Document is an undocumented behavior.
- **Block-to-block linking / data joins.** Not in scope.
- **Per-column drag-resize on tables.** Audit P1.7; separate PR.
- **Image-to-Moe attachment payload wiring** (audit P0.3). BlockShell unblocks this by routing all `moe` clicks through one path, but the actual `MoeAttachmentPayload` plumbing is its own PR.
- **Single-block Moe push token guard** (audit P1.3). Same — BlockShell routes through `askMoe`; the cap lives in `block-context.ts`.

---

## 11. Open questions for follow-up

These are spec author's judgment calls that need user feedback during Phase 2 implementation. None are blockers; pick a reasonable default and surface the choice in the PR description.

1. **Should the floating panel auto-hide when the canvas is scrolling fast?** Trade-off: less visual noise during pan, but the panel disappearing mid-action could be jarring. Default suggestion: hide during active pan/zoom, restore on idle (50ms after last gesture).
2. **What happens when the block is at the top of the viewport and there's no room for the above-anchored panel?** Spec says "snap below" (Section 3.1). Worth confirming this feels right vs. "snap into a corner of the block".
3. **Multi-select: does the panel show "5 blocks selected" with a reduced action set?** Or does it not appear at all and let `MultiSelectToolbar` handle it? Default: panel suppresses on multi-select; existing toolbar wins.
4. **Should `Cmd+E` (expand) toggle, or only open?** Default: toggle. Pressing `Cmd+E` while in the modal closes it.
5. **Double-click as expand fallback — what about blocks that already use double-click for edit (note, table cells)?** Default: per-type. Note and table cell double-clicks are edit, double-clicks elsewhere on those blocks are expand. Text uses single-click-on-selected for edit (avoids the audit's edit bug class), so double-click anywhere is expand.
6. **Context-view popover on a locked block — can the user still edit tags?** Default: yes. Lock only prevents content edits, not metadata.
7. **Fullscreen modal for an unsaved-edit block — close-without-save behavior?** Default: edits are live-written to the store, so there's no "unsaved" state; close just dismisses the modal.
8. **`Tab` z-order cycling — what's the visual cue?** Default: same selection outline; canvas auto-scrolls the next block into view.

---

## Appendix — design-system locks (do not drift)

- Floating panel visual register: same as the zoom-controls pill in `apps/web/components/canvas/zoom-controls.tsx`. If zoom-controls changes, panel changes with it. Same height, radius, bg, border, shadow.
- Selection outline: `block-selected` class from `apps/web/components/canvas/_block-shared/block-card.tsx:69`. Do not invent a new selection style.
- Icons: lucide-react only. `Grip` / `Maximize2` / `Sparkles` / `Info` / `Trash2` / `Pencil` (for `edit`) / `RotateCw` (for `regenerate`) / `GitBranch` (for `fork`).
- Shadows: `shadow-elevation-1` (floating panel), `shadow-elevation-2` (popover), `shadow-elevation-3` (fullscreen modal). The Sprint-38B retirement of `shadow-elevation-1` ON BLOCK BODIES still stands — `shadow-elevation-1` is for the floating CHROME, not the block surface itself.
- Colors: tokens only — `--paper-white`, `--paper-cream`, `--paper-parchment`, `--ink-charcoal`, `--ink-charcoal-40`, `--ink-charcoal-60`. No hex literals.
