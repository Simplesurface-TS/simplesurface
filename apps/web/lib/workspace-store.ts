"use client";

import { create } from "zustand";
import type { DocumentFormat, MoeQuotePlace } from "@simplesurface/shared";
import { useDocumentStore } from "./document-store";
import { useSessionsStore } from "./sessions-store";
import { isPlainFileDoc } from "./plain-file";
import type { MoeAutoRunFile } from "./workspace-launch-intent";
// S4 (C) — the right-hand companions' geometry. Deliberately the PURE
// module (it imports nothing from here), so the store can use it to
// decide whether a companion needs the sidebar's width without an
// import cycle.
import {
  DATA_PANE_SPEC,
  MOE_PANEL_DEFAULT_PX,
  SIDEBAR_DEFAULT_PX,
  SOURCE_PANE_SPEC,
  collapsingSidebarSeatsCompanion,
  readViewportWidth,
} from "./companion-pane-layout";

/**
 * A pre-packaged prompt seeded into Moe's input field when a panel
 * opens. Pass 14 discipline: Moe NEVER auto-runs. When an Ask-Moe
 * trigger (block toolbar, PDF selection, doc slash menu, etc.)
 * supplies prompt text, it lands in the textarea for the user to
 * review, edit, and send explicitly. This type is the one-shot
 * carrier for that handoff — consumed and cleared by the Moe panel
 * on mount/change.
 *
 * Prior to Pass 14 this was named `MoeRequest` and drove a 300 ms
 * auto-fire effect in the panel. The rename + semantics change is
 * intentional: "staged" signals "sitting in the input for review,"
 * not "about to fire."
 */
interface StagedMoePrompt {
  prompt: string;
  blockId?: string;
  nodeContext?: string;
  /** A prompt chip: keep what is typed in Moe's box and add this on a new line (review N-11). */
  append?: boolean;
}

/**
 * Active Moe context — describes what the next message is scoped to.
 * Persists across turns within a panel session; cleared by the user
 * closing the panel or clicking the "×" on the context chip.
 *
 * Unlike StagedMoePrompt (a one-shot pre-fill for the input),
 * activeContext is the durable "what is Moe looking at right now?"
 * state that every sendMessage reads to determine which trigger hint
 * to forward to the backend.
 *
 * Sprint 27.1 (ADR-0009) — block source can additionally carry a
 * structured BlockContext (or MultiBlockContext) for the textarea
 * pre-fill. This is purely a frontend visibility hint; the
 * server-side `triggerBlockId` flow still drives the actual
 * `read_block` call. Optional so call sites that haven't migrated
 * yet keep working — `blockId` alone still routes correctly.
 */
export interface MoeActiveContext {
  source: "workspace" | "block" | "document" | "pdf";
  /** Human-readable label shown in the panel header chip. */
  label: string;
  /** Canvas block id — set when source === "block". */
  blockId?: string;
  /** Block ids when source === "block" and the analyst selected
   *  multiple. The first id is also mirrored in `blockId` for the
   *  legacy `triggerBlockId` server-side path; additional ids drive
   *  the multi-block textarea pre-fill only (no orchestrator
   *  trigger for blocks 2..N today — the analyst's typed prompt
   *  references them via the pre-filled context). */
  blockIds?: string[];
  /** Document id — set when source === "document". */
  documentId?: string;
  /** PDF file id — set when source === "pdf". */
  pdfFileId?: string;
}

/**
 * Sprint 35E — navigation hint for the canvas → Moe-message flow.
 * Emitted when the analyst clicks "Ask Moe" on a Moe-generated canvas
 * block: the block carries `data.sessionId` + `data.sourceMessageSequenceNum`
 * (set in Phase C/E), the call site folds those into this shape, and
 * `openMoeWithContext` threads it through to (a) sessions-store run
 * switch, (b) MoePanel chat-tab open, (c) one-shot pendingScrollToMessage
 * so MoePrompt scrolls + flashes the originating message after hydration.
 *
 * Distinct from MoeActiveContext: that's the durable scope chip; this
 * is a one-shot navigation request that gets consumed and cleared.
 */
export interface OpenMoeNavHint {
  /** moeRuns.id the block was spawned from. */
  runId: string;
  /** moeMessages.sequenceNum within that run. */
  sequenceNum: number;
}

/**
 * Phase 2 (BlockShell) — payload staged when the analyst clicks
 * Send-to-Moe on a canvas image block. MoePrompt consumes this slot
 * and folds it into its local `attachedImages` state so the existing
 * MoeAttachmentStrip chip surface lights up. Mirrors the
 * `MoeAttachmentPayload` wire shape (mediaType + dataBase64) plus the
 * UI-side metadata (sizeBytes, previewUrl, alt) that the chip needs.
 *
 * One-shot semantics: writer (BlockShell) sets, reader (MoePrompt
 * pending-attachment effect) consumes and clears. The slot is null
 * when no attachment is staged.
 */
/** The dashboard/Home send: a prompt sent once when Moe opens, with any files attached on Home. */
export interface PendingMoeAutoRun {
  prompt: string;
  nonce: string;
  files?: MoeAutoRunFile[];
}

export interface PendingMoeAttachment {
  /** image/png | image/jpeg | image/webp | image/gif */
  mediaType: string;
  /** Raw base64 payload (no `data:` prefix) — sent verbatim to Moe. */
  dataBase64: string;
  /** Original size in bytes — drives the chip caption (KB/MB) + cost estimate. */
  sizeBytes: number;
  /** Object URL for inline preview. Caller revokes on consume / replace. */
  previewUrl: string;
  /** Alt-text from the block; surfaces in the chip tooltip. */
  alt: string;
}

/**
 * A passage for Moe's message box from outside the chat ("Ask Moe" in the DOCX editor): the selected words and, when
 * they came from a file open in the editor, where they sit. MoePrompt adds it as a quote card and clears the slot.
 */
export interface PendingMoeQuote {
  text: string;
  place?: MoeQuotePlace;
}

interface PendingDocxImport {
  fileId: string;
  fileName: string;
  workspaceId: string;
}

export interface PanelFile {
  fileId: string;
  fileName: string;
  mimeType: string;
  workspaceId: string;
}

// Sprint 13 (C1): PanelMode retired. The pre-13 enum drove
// per-mime viewer routing inside the workspace-store; post-13
// the doc panel reads format from the active doc's docState
// directly, so the mode discriminator is redundant.

/**
 * Persistence keys for panel layout state.
 *
 * editorPanelWidth is a user-tuned override on the doc/file viewer
 * panel's width. Null (missing key) means "use the default of 50% of
 * viewport," which was the Pass-13 behavior before Pass 17 made the
 * divider draggable.
 */
const EDITOR_PANEL_WIDTH_KEY = "blitz:editor-panel-width-v1";
// Sprint 34 (Layout v2): lowered 600 -> 480 to fit the 13" laptop
// floor. Math: 13" laptop @ 1366px viewport with the sidebar expanded
// (256px) leaves ~1110px in the main row. A 480px doc panel keeps
// the OnlyOffice toolbar legible while leaving canvas ~630px wide —
// enough to keep at least two visible blocks side-by-side, which is
// the read-source-while-build-artifact workflow. (Sprint 12.5 set
// 600px when the panel was the only thing in the row in document
// mode; Sprint 31 retired the side-by-side; Sprint 34 restores it,
// so the floor is back to "smallest width OnlyOffice still renders
// usefully," not "smallest width that fills the row alone.")
// Persisted widths below the new floor get dropped on hydration
// (loadEditorPanelWidth treats them as corrupt) — those users
// see the 50% default on next reload, which is fine.
const EDITOR_PANEL_MIN_WIDTH = 480;

/**
 * Load the persisted editor panel width. Returns null when the
 * user has never resized (→ panel uses its 50% default) or when
 * the stored value is corrupt. Clamping to a reasonable lower
 * bound (min) happens here so we never rehydrate a panel that was
 * saved at 200px on a laptop but looks absurd on a desktop.
 */
function loadEditorPanelWidth(): number | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(EDITOR_PANEL_WIDTH_KEY);
    if (!raw) return null;
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed < EDITOR_PANEL_MIN_WIDTH) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Sprint 35 Phase A — MoePanel width persistence.
 *
 * Mirrors the editorPanelWidth shape exactly (key + min + loader
 * + setter). MoePanel docks as a flex sibling on the LEFT side of
 * the workspace row (between AppSidebar and the canvas/doc inner
 * column); its width is what the user drags, persisted across
 * reloads, clamped to [320, 0.5 * viewport]. Null means "use the
 * 380 default" — same as editorPanelWidth's null-means-50%
 * convention. Pre-35 Moe was a w-[380px] floating dialog mounted
 * inside canvas-area; the dock kills the float and the localStorage
 * dock-position keys retire alongside.
 */
const MOE_PANEL_WIDTH_KEY = "blitz:moe-panel-width-v1";
const MOE_PANEL_MIN_WIDTH = 320;

function loadMoePanelWidth(): number | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(MOE_PANEL_WIDTH_KEY);
    if (!raw) return null;
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed < MOE_PANEL_MIN_WIDTH) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Sources Phase 1.6 — SourcePane width persistence.
 *
 * Mirrors `editorPanelWidth` / `moePanelWidth`:
 *   - null = "use the 360 default" (the width the pane shipped with
 *     in Phase 1).
 *   - any saved value below the 320 floor is treated as corrupt and
 *     returns null (the user lands on the default next reload).
 *   - clamp at the call-site to `Math.min(width, 0.7 * window.innerWidth)`
 *     so a desktop-resize-saved value doesn't squash the canvas on a
 *     13" laptop.
 */
const SOURCE_PANE_WIDTH_KEY = "blitz:source-pane-width-v1";
const SOURCE_PANE_MIN_WIDTH = 320;
const DATA_PANEL_WIDTH_KEY = "blitz:data-panel-width-v1";
const DATA_PANEL_MIN_WIDTH = 400;

function loadSourcePaneWidth(): number | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(SOURCE_PANE_WIDTH_KEY);
    if (!raw) return null;
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed < SOURCE_PANE_MIN_WIDTH) return null;
    return parsed;
  } catch {
    return null;
  }
}

function persistSourcePaneWidth(width: number | null): void {
  if (typeof window === "undefined") return;
  try {
    if (width === null) window.localStorage.removeItem(SOURCE_PANE_WIDTH_KEY);
    else window.localStorage.setItem(SOURCE_PANE_WIDTH_KEY, String(Math.round(width)));
  } catch {
    // localStorage can throw in incognito; ignore.
  }
}

function loadDataPanelWidth(): number | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(DATA_PANEL_WIDTH_KEY);
    if (!raw) return null;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed >= DATA_PANEL_MIN_WIDTH ? parsed : null;
  } catch {
    return null;
  }
}

function persistDataPanelWidth(width: number | null): void {
  if (typeof window === "undefined") return;
  try {
    if (width === null) window.localStorage.removeItem(DATA_PANEL_WIDTH_KEY);
    else window.localStorage.setItem(DATA_PANEL_WIDTH_KEY, String(Math.round(width)));
  } catch {
    // localStorage can be unavailable; the in-memory width still works.
  }
}

/**
 * 2026-05-15 — AppSidebar drag-resize.
 *
 * The leftmost workspace panel (AppSidebar) was previously locked at
 * 256px expanded / 48px collapsed with no in-between. Every other side
 * panel (Moe, doc) carries a ResizeHandle; the sidebar's hard-coded
 * width was the lone exception, and analysts working with long doc
 * titles or deep workspace trees had no way to give the rail room.
 *
 * Width contract mirrors moePanelWidth: null = "use the 256 default",
 * any persisted value clamps to [200, 480]. The 200 floor keeps section
 * headers readable; the 480 ceiling prevents the rail from eating the
 * canvas/doc row on a narrow viewport. The collapsed state (48px) is
 * orthogonal and continues to be driven by `sidebarCollapsed`.
 *
 * Persisted under `blitz:sidebar-width-v1`; the loader mirrors the Moe
 * pattern (null on missing/corrupt/under-min, safe to call from SSR
 * via the window guard).
 */
const SIDEBAR_WIDTH_KEY = "blitz:sidebar-width-v1";
const SIDEBAR_MIN_WIDTH = 200;
const SIDEBAR_MAX_WIDTH = 480;
const SIDEBAR_DEFAULT_WIDTH = 256;

function loadSidebarWidth(): number | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(SIDEBAR_WIDTH_KEY);
    if (!raw) return null;
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed < SIDEBAR_MIN_WIDTH || parsed > SIDEBAR_MAX_WIDTH) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * 2026-05-15 — Moe prompt textarea height (drag-to-resize).
 *
 * Pre-fix the prompt input was locked at min-h-[120px] with an
 * auto-grow cap at 200px in JS. The 120 default felt over-tall for
 * an empty input ("isn't it a little too big?" — Joshua), and there
 * was no way for the analyst to make it bigger when drafting a long
 * brief. The fix:
 *   - Default rest height drops to 72px (~3 lines of 13px text at
 *     leading-snug). Substantial enough to read as an input surface,
 *     compact enough to stop dominating the panel.
 *   - A top-edge ResizeHandle lets the analyst drag the input
 *     upward to whatever ceiling they prefer (clamped [72, 360]).
 *     The bottom stays anchored to the icon row; the top is what
 *     stretches.
 *   - Auto-grow on typing still applies up to the user-chosen
 *     ceiling so a long paste doesn't blow past the analyst's
 *     intended size.
 *
 * Null means "use the 72px default" (matching the null-default
 * convention from editorPanelWidth / moePanelWidth). Persisted under
 * `blitz:moe-prompt-height-v1`.
 */
const MOE_PROMPT_HEIGHT_KEY = "blitz:moe-prompt-height-v1";
const MOE_PROMPT_MIN_HEIGHT = 72;
const MOE_PROMPT_MAX_HEIGHT = 360;
const MOE_PROMPT_DEFAULT_HEIGHT = 72;

function loadMoePromptHeight(): number | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(MOE_PROMPT_HEIGHT_KEY);
    if (!raw) return null;
    const parsed = Number.parseInt(raw, 10);
    if (
      !Number.isFinite(parsed) ||
      parsed < MOE_PROMPT_MIN_HEIGHT ||
      parsed > MOE_PROMPT_MAX_HEIGHT
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export const MOE_PROMPT_HEIGHT_DEFAULTS = {
  MIN: MOE_PROMPT_MIN_HEIGHT,
  MAX: MOE_PROMPT_MAX_HEIGHT,
  DEFAULT: MOE_PROMPT_DEFAULT_HEIGHT,
};

/**
 * Sprint 41 — canvasVisible persistence.
 *
 * Sprint 39E forced canvas+doc into mutual exclusivity (the Canvas
 * tab in DocTabs flipped docPanelOpen). Sprint 41 restores side-by-
 * side: canvasVisible + docPanelOpen are independent flags, each
 * representing a header view-toggle button. Default true so the
 * canvas is visible on first visit. Persisted across reloads under
 * `blitz:canvas-visible-v1` so a user who closed canvas keeps it
 * closed on the next session.
 */
const CANVAS_VISIBLE_KEY = "blitz:canvas-visible-v1";

/**
 * Wave 1 (Club U1.4) — Moe model-tier selection.
 *
 * Inspired by Chartr.ai's inline model toggle: the cost/quality lever
 * lives right next to the prompt input rather than in a settings menu.
 * Three tiers — fast/smart/deep — pick the LLM cohort the next Moe
 * turn routes to. Default `fast` keeps cold opens cheap; analysts who
 * want a deeper model upgrade explicitly per-conversation.
 *
 * UI-only in Wave 1: the value is stored + persisted but no backend
 * code reads it yet. Backend routing to model tiers ships in a later
 * wave; this slice is the front-end seat the orchestrator will hook
 * into when that lands.
 *
 * Persistence mirrors the editorPanelWidth shape exactly — same
 * key + loader + setter pattern. Stored under
 * `blitz:moe-model-mode-v1`; corrupt / unknown values fall back to
 * `fast` on hydration so a junk record can't render an invalid mode.
 */
export type MoeModelMode = "fast" | "smart" | "deep";

const MOE_MODEL_MODE_KEY = "blitz:moe-model-mode-v1";

function isMoeModelMode(value: unknown): value is MoeModelMode {
  return value === "fast" || value === "smart" || value === "deep";
}

function loadMoeModelMode(): MoeModelMode {
  if (typeof window === "undefined") return "fast";
  try {
    const raw = window.localStorage.getItem(MOE_MODEL_MODE_KEY);
    if (raw && isMoeModelMode(raw)) return raw;
    return "fast";
  } catch {
    return "fast";
  }
}

/**
 * Canvas wheel-mode preference.
 *
 * Two muscle-memory camps live in the analyst pool:
 *   - "pan" (default) — wheel pans the canvas; Cmd/Ctrl+wheel zooms.
 *     Matches Figma/Linear/Excalidraw (set in Sprint 25.2 P2-C).
 *   - "zoom"           — wheel zooms; no modifier needed.
 *     Matches Miro and React Flow's out-of-box default.
 *
 * Toggled from the canvas pane context-menu (right-click on empty
 * canvas). Persisted under `blitz:canvas-wheel-mode-v1`; corrupt or
 * unknown values fall back to "pan" on hydration. Mirrors the
 * MOE_MODEL_MODE shape: localStorage-backed scalar slice, no
 * persist-middleware dependency.
 */
export type CanvasWheelMode = "pan" | "zoom";

const CANVAS_WHEEL_MODE_KEY = "blitz:canvas-wheel-mode-v1";

function isCanvasWheelMode(value: unknown): value is CanvasWheelMode {
  return value === "pan" || value === "zoom";
}

function loadCanvasWheelMode(): CanvasWheelMode {
  if (typeof window === "undefined") return "pan";
  try {
    const raw = window.localStorage.getItem(CANVAS_WHEEL_MODE_KEY);
    if (raw && isCanvasWheelMode(raw)) return raw;
    return "pan";
  } catch {
    return "pan";
  }
}

/**
 * Sprint 36 — MoePanel IA collapse from 6 tabs to 3.
 *
 * Pre-36: the panel tab strip had six peer entries
 * (Chat | Studio | History | Settings | Skills | Spend) — too flat.
 * Sprint 36 narrows the top-level strip to Chat | Studio | History
 * and hangs Settings / Skills / Spend off a secondary section nav
 * INSIDE the Studio tab.
 *
 * Two persistence concerns land in this slice:
 *   1. `moePanelTab` narrows from a 6-value union to 3-value. Any
 *      pre-36 user with the persisted value sitting in their store
 *      (today via Zustand's in-memory init, but future-proof for a
 *      persist-middleware migration) sees the deprecated value
 *      migrated forward on read.
 *   2. `moePanelStudioSection` is the new persisted secondary nav.
 *      Persisted under `blitz:moe-panel-studio-section-v1` so the
 *      analyst's most-recent Studio section survives reloads —
 *      "the user lands where they left off" is a nicer end-user
 *      contract than "every reload bounces you to My Experts."
 *
 * The migration map is the canonical retire-path for the dropped
 * tab values: settings → studio + keys, skills → studio + library
 * (the skill directory's new home; 2026-05-15 retirement), spend →
 * studio + keys (Spend folds in next to BYOK keys per the Sprint 36
 * spec — it doesn't deserve its own section).
 */
export type MoePanelTab = "chat" | "studio" | "history";
// PR-D (2026-06) — the multi-step "Experts" pipeline retired. Studio
// reduces to three sections: Agents | Library | Keys & spend. The
// isMoePanelStudioSection guard below silently drops stale persisted
// "experts" / "skills" values (falls through to the "agents" default);
// legacy URL params route through migrateLegacyMoePanelTab to "library".
type MoePanelStudioSection = "agents" | "library" | "keys";

const MOE_PANEL_STUDIO_SECTION_KEY = "blitz:moe-panel-studio-section-v1";

function isMoePanelStudioSection(value: unknown): value is MoePanelStudioSection {
  // Stale persisted values ("experts" / "skills" from earlier IAs) fall
  // through to the loader's "agents" default — no exception, no crash,
  // no bounce visible to the analyst beyond a one-render landing on
  // Agents (the new cold-open section).
  return value === "agents" || value === "library" || value === "keys";
}

function loadMoePanelStudioSection(): MoePanelStudioSection {
  if (typeof window === "undefined") return "agents";
  try {
    const raw = window.localStorage.getItem(MOE_PANEL_STUDIO_SECTION_KEY);
    if (raw && isMoePanelStudioSection(raw)) return raw;
    return "agents";
  } catch {
    return "agents";
  }
}

function persistMoePanelStudioSection(section: MoePanelStudioSection): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(MOE_PANEL_STUDIO_SECTION_KEY, section);
  } catch {
    // Quota / disabled — in-memory value still wins until reload.
  }
}

/**
 * Sprint 36 — map any legacy `moePanelTab` value (including the
 * dropped `"settings" | "skills" | "spend"`) to the new 3-value
 * union plus the Studio section it folds into. Used by external
 * callers (URL-param consumer, command palette, Ctrl+K results)
 * that previously routed through `setMoePanelTab(<old-value>)` so
 * a single API change at this layer rewires every callsite.
 *
 * Decision: spend → keys (NOT a peer section). Spend is a one-line
 * chip; gluing it under "Keys & spend" matches the user-facing
 * label change captured in MOE_CONTAINER_STRATEGY.md.
 */
export function migrateLegacyMoePanelTab(value: string): {
  tab: MoePanelTab;
  section: MoePanelStudioSection | null;
} {
  switch (value) {
    case "chat":
    case "studio":
    case "history":
      return { tab: value, section: null };
    case "settings":
      return { tab: "studio", section: "keys" };
    case "skills":
      // 2026-05-15 — Skills section retired. Skill directory + cards
      // now live in Library; route legacy callers there so users who
      // bookmarked /?moe=skills or have stale Ctrl+K results still
      // land on a section that surfaces the same launch affordances.
      return { tab: "studio", section: "library" };
    case "spend":
      return { tab: "studio", section: "keys" };
    default:
      // Unknown value (typo'd URL param, stale persisted state) —
      // route to the safe default (chat tab).
      return { tab: "chat", section: null };
  }
}

/**
 * Load the persisted canvas-visibility flag at boot.
 *
 * Wave 2.0 + hotfix — never-empty-center invariant at hydration.
 * `docPanelOpen` deterministically initializes to `false` (see the
 * store initializer below), so to satisfy the invariant
 * `{ canvasVisible || docPanelOpen }` at boot time, `canvasVisible`
 * MUST be `true`. Pre-hotfix this read the persisted value, which
 * meant a stuck user with `blitz:canvas-visible-v1: "0"` in
 * localStorage (from a prior session) booted straight into the
 * blank-center state. The loader now always returns `true` so the
 * workspace boots healed by construction; the live setters
 * (setCanvasVisible / toggleCanvas) still write the persistence key,
 * but its only consumer was this loader so the persistence is now
 * functionally a no-op until we revisit the contract. Keeping the
 * persistence in place is intentional: if a future refactor changes
 * how `docPanelOpen` is initialized (e.g. hydrate from server-side
 * session state), the loader should be revisited and may want to
 * read the persisted value again. Until then: boot canvas visible.
 */
function loadCanvasVisible(): boolean {
  return true;
}

function persistCanvasVisible(visible: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(CANVAS_VISIBLE_KEY, visible ? "1" : "0");
  } catch {
    // Quota / disabled — in-memory value still wins until reload.
  }
}

/**
 * Sprint 3 (G-3), per-workspace since 2026-09-21 — saved tab layouts.
 *
 * Every workspace reopens with the tabs the analyst left in it. A
 * record holds only the layout state that has no persistence of its
 * own elsewhere in this file (openTabs / docPanelOpen /
 * dataPanelOpen — editorPanelWidth, canvasVisible and the rest each
 * carry their own key), plus the `savedAt` the store is pruned by.
 * S4 (C) / D11 dropped `sourcePaneOpen`: the Sources panel always
 * starts closed after a reload.
 *
 * Shape: ONE localStorage key holding a map of workspaceId → record.
 * Sprint 3 shipped a single slot scoped "to the most recent workspace
 * only", which meant leaving workspace B overwrote the record saved
 * for workspace A — come back to A and its tabs were gone. Keying by
 * workspace is what fixes that; a workspace can never read another's
 * layout because the lookup IS the ownership check.
 *
 * Bounded by MAX_PERSISTED_WORKSPACE_LAYOUTS: every write keeps the
 * N most recently saved records and drops the rest, so an account
 * with hundreds of workspaces can't grow the key without limit. A
 * workspace whose record ages out falls through to the analyst-first
 * opening-shot rules in the workspace page, exactly as a
 * never-visited one does.
 *
 * The retired v1 key is read at most once per workspace — on the
 * first load that finds no v2 record for it — so the one workspace
 * that had a layout saved when this shipped keeps it, folded into the
 * map on the way out. Nothing writes v1 any more, and a corrupt
 * record in either key reads as "nothing saved" rather than throwing.
 *
 * Persisted openTabs are the OpenTab shape verbatim; the workspace
 * page re-validates each docId against the freshly-loaded
 * useDocumentStore.docsById before restoring (a doc deleted since the
 * last visit shouldn't resurrect a dead tab).
 */
const WORKSPACE_LAYOUTS_KEY = "blitz:workspace-layouts-v2";
/** Retired single-slot key — read for migration, never written. */
const LEGACY_LAST_WORKSPACE_LAYOUT_KEY = "blitz:last-workspace-layout-v1";
/** How many workspaces' layouts we keep. Oldest `savedAt` goes first. */
const MAX_PERSISTED_WORKSPACE_LAYOUTS = 30;

export interface PersistedWorkspaceLayout {
  workspaceId: string;
  openTabs: OpenTab[];
  /** simple.data panel — a workspace-scoped source-aware data discovery rail. */
  dataPanelOpen: boolean;
  docPanelOpen: boolean;
  /** Date.now() at the write. Drives the eviction order, nothing else. */
  savedAt: number;
}

type PersistedWorkspaceLayoutMap = Record<string, PersistedWorkspaceLayout>;

/**
 * Normalize one raw record against `workspaceId`, or null when it
 * isn't usable (missing / not an object / no openTabs array). The
 * workspaceId is taken from the map key rather than trusted from the
 * payload, so a hand-edited record can't claim to be another
 * workspace's.
 */
function coerceWorkspaceLayout(raw: unknown, workspaceId: string): PersistedWorkspaceLayout | null {
  if (!raw || typeof raw !== "object") return null;
  const parsed = raw as Partial<PersistedWorkspaceLayout>;
  if (!Array.isArray(parsed.openTabs)) return null;
  // S4 (C) / D11 — `sourcePaneOpen` is no longer read or written.
  // Records written before this change still carry the field; we
  // simply ignore it rather than migrate, so an old payload loads
  // without crashing and the Sources panel starts closed.
  return {
    workspaceId,
    openTabs: parsed.openTabs,
    dataPanelOpen: Boolean(parsed.dataPanelOpen),
    docPanelOpen: Boolean(parsed.docPanelOpen),
    savedAt: typeof parsed.savedAt === "number" ? parsed.savedAt : 0,
  };
}

/**
 * The whole map, or `{}` when the key is missing or holds anything
 * we can't read. Swallowing the parse here (rather than at the call
 * sites) is what lets a save recover from a corrupt key instead of
 * being blocked by it forever.
 */
function readWorkspaceLayoutMap(): PersistedWorkspaceLayoutMap {
  try {
    const raw = window.localStorage.getItem(WORKSPACE_LAYOUTS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as PersistedWorkspaceLayoutMap;
  } catch {
    return {};
  }
}

/** Write the map back, keeping only the most recently saved records. */
function writeWorkspaceLayoutMap(map: PersistedWorkspaceLayoutMap): void {
  const kept = Object.entries(map)
    .sort((a, b) => (b[1]?.savedAt ?? 0) - (a[1]?.savedAt ?? 0))
    .slice(0, MAX_PERSISTED_WORKSPACE_LAYOUTS);
  window.localStorage.setItem(WORKSPACE_LAYOUTS_KEY, JSON.stringify(Object.fromEntries(kept)));
}

function persistWorkspaceLayout(layout: Omit<PersistedWorkspaceLayout, "savedAt">): void {
  if (typeof window === "undefined") return;
  try {
    const map = readWorkspaceLayoutMap();
    map[layout.workspaceId] = { ...layout, savedAt: Date.now() };
    writeWorkspaceLayoutMap(map);
  } catch {
    // Quota / disabled — restoring on next load just no-ops.
  }
}

/**
 * Returns the layout saved for `workspaceId`, or null when that
 * workspace has none — plus the same null on SSR, on an unusable
 * record, and on a storage key we can't read. Falls back once to the
 * retired v1 slot, folding what it finds into the map so the next
 * read is a plain hit.
 */
export function loadWorkspaceLayout(workspaceId: string): PersistedWorkspaceLayout | null {
  if (typeof window === "undefined") return null;
  try {
    const map = readWorkspaceLayoutMap();
    const saved = coerceWorkspaceLayout(map[workspaceId], workspaceId);
    if (saved) return saved;

    const legacyRaw = window.localStorage.getItem(LEGACY_LAST_WORKSPACE_LAYOUT_KEY);
    if (!legacyRaw) return null;
    const legacy = JSON.parse(legacyRaw) as Partial<PersistedWorkspaceLayout>;
    // The v1 slot held exactly one workspace's layout, and the id it
    // carries is the only thing that says whose.
    if (legacy?.workspaceId !== workspaceId) return null;
    const coerced = coerceWorkspaceLayout(legacy, workspaceId);
    if (!coerced) return null;
    // Fold it in as a fresh save so it isn't the first thing evicted.
    const migrated = { ...coerced, savedAt: Date.now() };
    map[workspaceId] = migrated;
    writeWorkspaceLayoutMap(map);
    return migrated;
  } catch {
    return null;
  }
}

/**
 * Forget a workspace's saved layout. Called when the workspace itself
 * is deleted — the 30-record cap would age the orphan out eventually,
 * but leaving a deleted workspace's tabs sitting in storage is the
 * kind of thing that resurfaces if the id is ever reused.
 */
export function dropWorkspaceLayout(workspaceId: string): void {
  if (typeof window === "undefined") return;
  try {
    const map = readWorkspaceLayoutMap();
    if (!(workspaceId in map)) return;
    delete map[workspaceId];
    writeWorkspaceLayoutMap(map);
  } catch {
    // Quota / disabled — the cap ages the orphan out anyway.
  }
}

/**
 * Minimal metadata about the currently-loaded workspace. Set by the
 * workspace page on mount; read by the global header to render the
 * breadcrumb + workspace-scoped controls (artifact switcher,
 * undo/redo). Cleared on unmount so the header collapses back to its
 * non-workspace layout when the user navigates away.
 */
export interface ActiveWorkspace {
  id: string;
  name: string;
}

// Sprint 13 (C1): mimeToMode retired alongside PanelMode. The
// canonical mime → format mapping lives in
// `mimeToDocumentFormat` in @simplesurface/shared (validation/canvas.ts);
// it's the single source of truth, exercised by the unit test
// added in Sprint 13 B7.

/**
 * Sprint 31 (A.1) — open-tabs slice.
 *
 * Each artifact the user is actively jumping between gets a tab.
 * The store is the single source of truth: doc-tabs.tsx renders
 * from openTabs[], doc-panel.tsx mounts the editor for whichever
 * tab is the active doc (mirrored in useDocumentStore.activeDocumentId),
 * and the sidebar's "click a doc row" path calls openTab() rather
 * than touching the document-store directly.
 *
 *   - `live`  : true  → editor is mounted (DOM/iframe present, memory hot)
 *               false → tab is in the strip but cold; activating remounts.
 *
 * A tab only ever leaves the strip when the analyst closes it (S4 B1).
 * What is bounded is how many editors stay MOUNTED at once: the live
 * caps below demote the least-recently-active editor of the same kind
 * to cold, which keeps the tab in the strip and remounts it on click.
 */
export interface OpenTab {
  docId: string;
  /** Format from useDocumentStore (docx | pptx | xlsx | pdf | image | other). */
  format: DocumentFormat;
  /** Date.now() at the openTab() call — not updated on activation. */
  openedAt: number;
  /** Date.now() updated on activateTab(); drives the LRU cold demotion. */
  lastActiveAt: number;
  /** true → editor mounted; false → cold/lazy (re-mounts on next activate). */
  live: boolean;
}

/**
 * Hard cap on simultaneously-live OFFICE tabs (docx/pptx/xlsx). PDFs
 * are deliberately excluded — they render through a lightweight viewer
 * (no WebSocket to the OnlyOffice DS, no collab document model in
 * browser memory) and the cost of keeping them mounted is negligible.
 * Counting PDFs against this cap would force the editor-heavy office
 * tabs to compete with cheap viewer tabs for the same slots, which is
 * what the cap exists to prevent — heavy iframe stacks bloating one
 * tab's memory and slowing the whole tab.
 *
 * Above this, the LRU live OFFICE tab gets demoted to cold
 * (live=false) but stays in openTabs so the strip still shows it.
 * Re-activating a cold office tab promotes it back and demotes the
 * new LRU live office one. PDFs are never demoted by this rule.
 */
export const MAX_LIVE_OFFICE_TABS = 3;

/**
 * S4 (B2) — hard cap on simultaneously-live simple.doc tabs, the same
 * cold-demotion rule as the office cap above.
 *
 * Why four: each live simple.doc editor holds one collaboration
 * websocket, and the API refuses a user's 13th connection. Four per
 * window leaves room for three windows on the same account. A demoted
 * simple.doc keeps its tab, drops its socket, and reconnects from its
 * local cache when the analyst clicks it again.
 */
export const MAX_LIVE_SIMPLEDOC_TABS = 4;

/**
 * Format predicates. Most call sites use the openTab action's live-cap
 * routing rather than checking class membership themselves; `isDocFormat`
 * is also exported for the document store's "which row do we open"
 * decision (see document-store.ts) so the two stores agree on what
 * counts as an editable document.
 */
/** OnlyOffice-backed formats — the heavy iframe viewers subject to
 *  the MAX_LIVE_OFFICE_TABS live cap. */
function isOfficeFormat(f: DocumentFormat): boolean {
  return f === "docx" || f === "pptx" || f === "xlsx";
}
/** simple.doc — the Tiptap/Hocuspocus editor, subject to the
 *  MAX_LIVE_SIMPLEDOC_TABS live cap (one socket per live editor). */
function isSimpleDocFormat(f: DocumentFormat): boolean {
  return f === "simpledoc";
}
/** Formats that mount an inline editor. simple.docs live here too —
 *  one strip — but they are NOT office formats, so the two kinds carry
 *  their own live caps. PDF / image / other are previews, not
 *  documents, and are excluded. */
export function isDocFormat(f: DocumentFormat): boolean {
  return isOfficeFormat(f) || isSimpleDocFormat(f);
}
function isTabbableFormat(f: DocumentFormat): boolean {
  // simpleslides: a read-only viewer of sandboxed frames, like a PDF (no live cap: no editor, no socket).
  return isDocFormat(f) || f === "pdf" || f === "simpleslides";
}
/** A document that gets a tab: an inline-viewer format, or a plain file (CSV, TSV, JSON, text, markdown) that opens
 *  in the read-only viewer. Plain files are stored as format "other", so the name / MIME type decide. */
function isTabbableDoc(doc: {
  format: DocumentFormat;
  mimeType?: string | null;
  title?: string | null;
}): boolean {
  return isTabbableFormat(doc.format) || isPlainFileDoc(doc);
}

/**
 * Demote the LRU live tab of one class once that class is over its
 * live cap. `inClass` picks the class (office / simple.doc), `cap` is
 * its ceiling, and `keepLiveDocId` is the tab that just went live —
 * never a demotion target, since demoting what the analyst just asked
 * for is the one outcome the cap must not produce.
 *
 * Only one tab goes live per call site, so the count can only be one
 * over: a single demotion brings it back to the cap. PDFs belong to no
 * class here and are never demoted.
 */
function demoteLruOverLiveCap(
  tabs: OpenTab[],
  inClass: (f: DocumentFormat) => boolean,
  cap: number,
  keepLiveDocId?: string
): OpenTab[] {
  const liveInClass = tabs.filter((t) => t.live && inClass(t.format));
  if (liveInClass.length <= cap) return tabs;
  const candidates = liveInClass.filter((t) => t.docId !== keepLiveDocId);
  if (candidates.length === 0) return tabs;
  const lru = candidates.reduce((acc, t) => (t.lastActiveAt < acc.lastActiveAt ? t : acc));
  return tabs.map((t) => (t.docId === lru.docId ? { ...t, live: false } : t));
}

/**
 * Apply every live cap. Each class is independent — a live simple.doc
 * never costs an office tab its slot, and vice versa — so a pass that
 * changes nothing for one class is free.
 */
function applyLiveCaps(tabs: OpenTab[], keepLiveDocId?: string): OpenTab[] {
  const afterOffice = demoteLruOverLiveCap(
    tabs,
    isOfficeFormat,
    MAX_LIVE_OFFICE_TABS,
    keepLiveDocId
  );
  return demoteLruOverLiveCap(
    afterOffice,
    isSimpleDocFormat,
    MAX_LIVE_SIMPLEDOC_TABS,
    keepLiveDocId
  );
}

interface WorkspaceUIState {
  sidebarCollapsed: boolean;
  moePanelOpen: boolean;
  docPanelOpen: boolean;
  /**
   * Sprint 41 — independent canvas visibility. Pre-41, canvas was
   * implicitly hidden whenever docPanelOpen=true (Sprint 39E
   * mutually-exclusive Canvas/Doc tab pair). With the Sprint 41
   * header view-toggle group [Moe][Canvas][Doc], each pane has its
   * own visibility flag. Default true so canvas is visible on first
   * mount; persisted under `blitz:canvas-visible-v1`. Hidden only by
   * explicit user toggle OR fullScreenEditor=true.
   */
  canvasVisible: boolean;
  /**
   * Sprint M3-C (Bundle F) — which pane last had the user's pointer,
   * for when canvas + doc panel are BOTH visible (side-by-side, Sprint
   * 41). `docPanelOpen`/`isHidden` alone can't disambiguate that case:
   * neither flips when the user clicks from canvas back into an
   * already-open, already-foreground doc panel, so nothing re-fires
   * the onlyoffice-editor.tsx focus-restore effect and canvas-area.tsx's
   * `canvasHidden`-gated keydown handlers keep firing against
   * doc-intended keystrokes. `activePane` is the click-driven signal
   * that closes that gap; it's session-only (not persisted, like
   * `fullScreenEditor`/`activeAgentId`) and only meaningful while both
   * panes are visible — see `setActivePane`.
   */
  activePane: "canvas" | "doc";
  /**
   * Sprint 35 Phase B — active tab inside MoePanel. Replaces the
   * Sprint 16.10-D `llmopsSlideOverOpen` boolean: the right-side
   * LLMOps slide-over retired and its Skills surface became a
   * top-level tab inside MoePanel alongside Chat / History / Spend.
   * The tab strip lives directly above MoePromptLazy in
   * components/workspace/moe-panel.tsx.
   *
   * Sprint 36 — collapse from 6 tabs to 3. The pre-36 strip carried
   * Chat | Studio | History | Settings | Skills | Spend; Sprint 36
   * folds Settings / Skills / Spend into a secondary section nav
   * INSIDE the Studio tab (see `moePanelStudioSection`). The legacy
   * values still arrive via persisted URL params + Ctrl+K palette
   * triggers — `migrateLegacyMoePanelTab` is the canonical retire
   * path; external callers should drive `setMoePanelTab(tab) +
   * setMoePanelStudioSection(section)` rather than passing the old
   * names.
   *
   * Default 'chat' so opening Moe lands on the conversation surface
   * — opening cold to a non-chat tab would surprise users who
   * expect Ctrl+M / the floating-palette button to mean "talk to
   * Moe." Sidebar Settings / Skills triggers now set
   * moePanelTab="studio" + the right section before toggling
   * moePanelOpen so the panel opens with the right place selected.
   */
  moePanelTab: MoePanelTab;
  /**
   * Sprint 36 — active section inside the Studio tab's secondary
   * nav. Persisted via localStorage so the analyst lands where they
   * left off (rather than bouncing to the default section every reload).
   *
   *   - "agents" (default) — user-authored conversational agents
   *   - "library"          — curated Simplesurface Experts + Skills shelf
   *   - "keys"             — BYOK key cards + workspace spend chip
   *
   * Distinct from `moePanelInitialFocus`: the focus is the one-shot
   * deep-link target (e.g. scroll a specific skill/run into view),
   * while the section is the durable secondary-nav choice.
   */
  moePanelStudioSection: MoePanelStudioSection;
  /**
   * PR-A2 — the Agent the chat is currently talking to. `null` = the
   * default Moe persona. In-session only (not persisted): a reload starts
   * fresh on Moe. Switching agents starts a new conversation upstream.
   */
  activeAgentId: string | null;
  /**
   * Sprint 35 Phase B — deep-link target for MoePanel's Skills tab.
   * Replaces the Sprint 17.5.2a `llmopsInitialFocus`; same shape +
   * one-shot semantics. When a Ctrl+K palette result selects a
   * Skill / Skill run / Persona, the run-handler sets this to the
   * matching kind+id, sets moePanelTab='skills', and opens
   * MoePanel. The Skills tab content (skills-llmops-panel.tsx)
   * reads it on mount, scrolls the matching row into view, then
   * clears the focus so the next open doesn't auto-scroll again.
   *
   *   - kind: 'skill' → id is skill name (e.g. 'research')
   *   - kind: 'run'   → id is skillRunId (uuid)
   *   - kind: 'persona' → id is persona fork uuid
   */
  moePanelInitialFocus: { kind: "skill" | "run" | "persona"; id: string } | null;
  /**
   * Sprint 17.4.3 — utility-rail popover visibility. Option α: the
   * always-visible thin icon strip on the body's left edge holds
   * low-frequency utilities (Recently Deleted today, Trash + Settings
   * future). Each utility's panel toggles via this flag. Default
   * false — opens only when the analyst clicks the rail icon.
   *
   * Migrated from `recentlyDeletedOpen` local state in app-sidebar.tsx
   * (which lived in the sidebar footer). Lifting to the store lets
   * the rail icon (in a sibling component) toggle it without prop
   * drilling.
   */
  recentlyDeletedOpen: boolean;
  darkMode: boolean;
  /**
   * User-tuned doc/file-viewer panel width in px. null = use the
   * 50% default. Persisted to localStorage so a resized panel
   * survives reloads. Clamped to [EDITOR_PANEL_MIN_WIDTH, 80vw] at
   * set time; hydration also drops sub-minimum values to null so a
   * corrupted record doesn't render an unusably narrow panel.
   */
  editorPanelWidth: number | null;
  /**
   * Sprint 35 Phase A — user-tuned Moe panel width in px. null =
   * fall back to the 380 default. Persisted to localStorage so a
   * resized panel survives reloads. Clamped to
   * [MOE_PANEL_MIN_WIDTH, 0.5 * viewport] at set time; hydration
   * also drops sub-minimum values to null so a corrupted record
   * doesn't render an unusably narrow panel.
   *
   * Distinct from editorPanelWidth on purpose — Moe and the doc
   * panel anchor on opposite sides of the workspace row and have
   * different content shapes; sharing one knob would couple
   * unrelated UX surfaces and force the user to pick one ratio
   * for both. Keeping them split also lets us tune the floor
   * independently (Moe's chat list reads at 320px; OnlyOffice
   * needs 480px to render a usable toolbar + page).
   */
  moePanelWidth: number | null;
  /**
   * 2026-05-15 — persisted AppSidebar width when expanded. Null = use
   * 256px default; any persisted value is clamped to [200, 480]. The
   * `sidebarCollapsed` flag is orthogonal — when collapsed the sidebar
   * renders at 48px regardless of this value, and dragging is suppressed.
   */
  sidebarWidth: number | null;
  /**
   * 2026-05-15 — persisted Moe prompt textarea height in px. Null =
   * use the 72px default; any persisted value is clamped to [72, 360].
   * The top-edge ResizeHandle in moe-prompt.tsx writes this; the
   * textarea reads it as its height ceiling (auto-grow on typing
   * stays gated at the ceiling so the input never escapes the
   * analyst's chosen size).
   */
  moePromptHeight: number | null;
  /**
   * Wave 1 (Club U1.4) — selected Moe model tier. Read by the inline
   * model selector pill in Moe's prompt input; persisted to
   * localStorage so the choice survives reloads. Default "fast" until
   * the user explicitly upgrades the tier for a given prompt /
   * conversation. UI-only for now — no backend code reads this yet.
   */
  moeModelMode: MoeModelMode;
  /**
   * Canvas wheel-mode preference. "pan" (default) → wheel pans, Cmd/
   * Ctrl+wheel zooms (Sprint 25.2 P2-C contract). "zoom" → wheel zooms
   * directly with no modifier (Miro / legacy React Flow behaviour).
   * Pinch-to-zoom stays on in both modes. Toggled from the canvas
   * pane context-menu and persisted under `blitz:canvas-wheel-mode-v1`.
   */
  canvasWheelMode: CanvasWheelMode;
  /**
   * Full-screen editor mode (Pass 18). When true, the workspace
   * sidebar + canvas + Moe panel are hidden and the doc/file-viewer
   * panel takes the full below-header viewport. Session-only state,
   * intentionally NOT persisted — full-screen is a mode you're in
   * right now, not a preference. A reload drops you back to the
   * normal canvas+panel layout (that's also the least-surprising
   * recovery path if something goes wrong in full-screen).
   *
   * Always false when docPanelOpen is false; the setter enforces
   * this so "full-screen with no editor" is unrepresentable.
   */
  fullScreenEditor: boolean;
  /**
   * Pre-packaged prompt text that should be seeded into Moe's input
   * field when the panel next opens (or when Moe is already open).
   * The panel consumes this on effect and clears it via
   * clearStagedPrompt — one-shot semantics. Pass 14: this replaces
   * the previous auto-fire behavior; Moe waits for an explicit Send.
   */
  stagedMoePrompt: StagedMoePrompt | null;
  /**
   * Front-door launch path only: create a workspace, open Moe, then
   * send the first prompt automatically once the real workspace page
   * has loaded. Kept separate from stagedMoePrompt so normal Ask-Moe
   * affordances remain review-before-send.
   */
  pendingMoeAutoRun: PendingMoeAutoRun | null;
  /**
   * One-shot request for a fresh Moe thread with its input pre-filled
   * (the new-document panel's "Create a report"). MoePrompt starts a
   * new conversation, stages the prompt for review and clears the slot;
   * while a run is streaming the request waits for it to finish.
   */
  pendingFreshMoeThread: { prompt: string } | null;
  /**
   * Sprint 35E — one-shot scroll hint consumed by MoePrompt on
   * mount/render. Set when a canvas-block "Ask Moe" wants the chat
   * thread to scroll to a specific message after switching runs.
   * Cleared by MoePrompt after the scroll + flash effect runs.
   * Mirrors the stagedMoePrompt one-shot pattern: writer (canvas
   * block toolbar via openMoeWithContext) sets it, reader
   * (MoePrompt's pending-scroll effect) consumes + clears.
   */
  pendingScrollToMessage: { runId: string; sequenceNum: number } | null;
  /**
   * Phase 2 (BlockShell) — one-shot image attachment staged from the
   * canvas. When the analyst clicks Send-to-Moe (or Cmd+M) on an
   * image block, BlockShell fetches the bytes, base64-encodes them,
   * and writes the payload here. MoePrompt's consumer effect picks
   * it up on the next render, converts it to a chip surface entry,
   * and clears the slot. Pre-existing paperclip / paste / drop paths
   * are untouched — they push directly into MoePrompt's local
   * `attachedImages` state. This slot is exclusively the
   * canvas → Moe bridge.
   */
  pendingMoeAttachment: PendingMoeAttachment | null;
  /** A passage waiting to become a quote card in Moe's message box (see PendingMoeQuote). */
  pendingMoeQuote: PendingMoeQuote | null;
  /**
   * The words selected in an open simpledoc (Point Moe at a passage): shown as a chip above Moe's message box and sent
   * with the next message as a quote whose place names their blocks. Kept current by the editor
   * (simpledoc/ask-moe.ts trackSelectionForMoe); cleared on send and by the chip's ×.
   */
  moeDocSelection: PendingMoeQuote | null;
  /**
   * What Moe is currently scoped to. Read by sendMessage on every
   * turn so the right triggerBlockId / triggerDocumentId is sent
   * to the backend. Null = workspace-level scope (the default).
   */
  activeContext: MoeActiveContext | null;
  activeWorkspace: ActiveWorkspace | null;
  pendingDocxImport: PendingDocxImport | null;
  // Sprint 13 (C1): panelFile + panelMode retired. Panel routing
  // now derives from useDocumentStore.activeDocumentId + the
  // active doc's `format`. The pre-13 escape hatch let callers
  // bypass the document-store when they had a fileId in hand
  // (Moe tool results, sidebar file-row clicks); post-13 every
  // mount goes through useDocumentStore.switchTo(docId) and the
  // panel reads format off docState.
  fullPageFile: PanelFile | null;
  /**
   * Sources Phase 1 (2026-05-20) — workspace_sources row id that the
   * right-edge SourcePane should be showing. Null when the pane is
   * closed. Set by:
   *   - canvas CitationPill click (citation chip in research-result tables)
   *   - workspace tree's Sources group row click
   *   - the SourcePane's own close button (sets back to null)
   *
   * The pane component itself (SourcePane in apps/web/components/
   * citation/) is mounted at the workspace-page root and renders
   * conditionally on this id — it's not a tab in the doc panel, it's
   * a transient overlay. That matches the analyst flow: open from a
   * citation → read → close → go back to whatever they were doing.
   */
  activeSourceId: string | null;
  /**
   * S4 (C) — who owns the sidebar while a right-hand companion (the
   * Source reader or simple.data) is showing.
   *
   * On the commonest laptop row (1440 viewport, sidebar expanded at
   * 256, Moe at ~388) there is not quite room for a 320px reader
   * beside a 480px document, so the drawer fell back to covering the
   * document on the setup most analysts actually use. Collapsing the
   * rail to 48 buys the 208px that makes them fit, so the companion
   * asks for it — the same polite auto-collapse toggleMoePanel does,
   * except this one gives the width back.
   *
   *   "none"      — we haven't touched the rail; a companion may take it.
   *   "companion" — we collapsed it; expand it again when it closes.
   *   "analyst"   — they moved the rail themselves while a companion
   *                 was showing. Their choice stands: we neither
   *                 re-collapse on the next recompute nor force it back
   *                 on close. Resets to "none" once the companion is gone.
   *
   * Session-only, like `fullScreenEditor`.
   */
  companionSidebarClaim: "none" | "companion" | "analyst";
  /**
   * Sources Phase 1.6 — explicit "is the SourcePane open?" flag.
   *
   * Distinct from `activeSourceId !== null`:
   *   - Citation click → setActiveSourceId(uuid). Pane opens to that
   *     source AND sourcePaneOpen flips true (the setter does both).
   *   - Header [Sources] button → toggleSourcePane(). When opening
   *     with no active source, the pane shows the library list
   *     (pinned sources) as its content; clicking a library row
   *     sets activeSourceId.
   *   - × close → both flags clear (next open lands on the library
   *     list, not the last-viewed source).
   *
   * Mount condition for SourcePane is `sourcePaneOpen || activeSourceId
   * !== null`. The toggle's pressed state in the header reflects
   * `sourcePaneOpen`.
   */
  sourcePaneOpen: boolean;
  /** simple.data panel — a workspace-scoped source-aware data discovery rail. */
  dataPanelOpen: boolean;
  /** Persisted analyst preference for the simple.data rail width. */
  dataPanelWidth: number | null;
  /**
   * Sources Phase 1.6 — persisted SourcePane width in px. Null
   * means "use the default" (360px, matching what the pane shipped
   * with in Phase 1). The setter writes through to localStorage, so
   * this slot only updates on pointer-up.
   */
  sourcePaneWidth: number | null;
  /**
   * Sources Phase 1 — monotonic counter the workspace tree's
   * `useWorkspaceSourcesLibrary` hook subscribes to as a useEffect
   * dep so a save / unsave from the SourcePane refetches the
   * library list. Implementation note: this is intentionally a
   * counter (not a Date or string) so equality comparison in the
   * hook's deps is cheap, and so a successful no-op save (re-pinning
   * an already-pinned row) still bumps and refetches — useful when
   * the user reorganizes by re-pinning to "bump to top of library."
   */
  sourcesLibraryVersion: number;
  /**
   * Sprint 31 (A.1) — list of artifacts the user has open as tabs.
   * Render order follows insertion order (newest at the end). The
   * "active" tab is whichever id matches useDocumentStore.activeDocumentId
   * — we don't duplicate that state here; doc-tabs.tsx subscribes to
   * both stores and joins them at render time. See OpenTab + the
   * MAX_*_TABS quotas above for eviction semantics.
   */
  openTabs: OpenTab[];
  /**
   * Sprint 3 (F-1) — per-doc remount counter for the manual reload
   * affordance in DocTabs' right rail. Mirrors `sourcesLibraryVersion`'s
   * monotonic-counter shape: doc-panel.tsx folds `docReloadKeys[docId]`
   * (defaulting to 0) into the React `key` on that tab's mount div, so
   * bumping the counter force-remounts whichever viewer is showing
   * (OnlyOfficeEditor for docx/xlsx/pptx, PdfViewer for pdf) — a full
   * teardown/rebuild, not just OnlyOfficeEditor's own internal
   * error-triggered retry. Missing entries default to 0 at the read
   * site rather than being pre-populated here, so opening a tab never
   * needs to touch this slice.
   */
  docReloadKeys: Record<string, number>;
  /**
   * Sprint 3 (F-1) — bump the reload counter for `docId`, forcing
   * doc-panel.tsx to remount that tab's viewer on the next render.
   * Available regardless of tab liveness/activation state, but in
   * practice only the active tab's reload button is reachable in the
   * UI today.
   */
  bumpDocReloadKey: (docId: string) => void;
  /**
   * Sprint 31 (A.1) — open a tab for an artifact. Idempotent on
   * docId (re-open just activates). Skips image/other formats since
   * those don't have an inline editor surface. Never removes another
   * tab (S4 B1); it only enforces the live caps (MAX_LIVE_OFFICE_TABS,
   * MAX_LIVE_SIMPLEDOC_TABS), demoting the LRU live tab of the new
   * tab's class to cold. PDFs are not subject to any live cap.
   * Side effects: sets docPanelOpen=true and calls
   * useDocumentStore.switchTo(docId) so the panel mounts the editor.
   */
  openTab: (docId: string, format: DocumentFormat) => void;
  /**
   * Remove open tabs whose backing document is no longer present in
   * useDocumentStore.docsById. This is the tab/document invariant repair
   * used after workspace loads, route changes, deletes, and moves.
   */
  reconcileOpenTabsWithDocuments: () => void;
  /**
   * Sprint 31 (A.1) — make `docId` the active tab. Updates its
   * lastActiveAt, promotes it from cold to live if needed (demoting
   * the LRU live tab of the promoted tab's own class to cold to honor
   * that class's live cap; PDFs always promote
   * without demoting anything), opens the doc panel, and calls
   * useDocumentStore.switchTo(docId). No-op if the tab isn't in
   * openTabs (caller should openTab() first).
   */
  activateTab: (docId: string) => void;
  /**
   * Wave 2.1 — DocTabs-in-header. Activate a tab AND ensure the doc
   * panel is open, in a single set() call. Used by the header DocTabs
   * mount: clicking any tab in the header should always reveal the
   * doc pane (since the tabs are now global navigation, decoupled
   * from pane visibility — the user clicking a tab means "show me
   * this doc"). If the pane is already open this collapses to the
   * same effect as activateTab().
   *
   * Mirrors the Sprint 41 1280px-tight-viewport sidebar auto-collapse
   * guardrail from toggleDocPanel/setDocPanelOpen — opening the doc
   * pane on a tight viewport while Moe + Canvas are also visible
   * collapses the sidebar to 48px to recover breathing room.
   *
   * Tab activation logic mirrors `activateTab` exactly: bump
   * lastActiveAt, promote from cold→live if needed (demoting the LRU
   * live tab of the promoted tab's own class to cold to honor that
   * class's live cap; PDFs always promote without
   * demotion), no-op when the docId
   * isn't in openTabs. The cross-store call to
   * useDocumentStore.switchTo(docId) runs after the set() body so
   * the same epilogue pattern applies.
   */
  activateTabAndOpenPane: (docId: string) => void;
  /**
   * Sprint 31 (A.1) — close a tab. Removes from openTabs. If the
   * closed tab was active: activates the most-recent live tab if any
   * (else the most-recent tab overall), or closes the doc panel if
   * the strip is now empty.
   */
  closeTab: (docId: string) => void;
  /**
   * S4 (B8) — move `docId` to `toIndex` in the strip. Order is the
   * only thing that changes: `live`, `lastActiveAt` and the active tab
   * are untouched, so a drag never mounts, unmounts or switches an
   * editor. The new order rides along in the existing layout
   * persistence (persistCurrentWorkspaceLayout), so it survives a
   * reload. No-op on an unknown docId, an out-of-range index, or a
   * move to where the tab already is.
   */
  moveTab: (docId: string, toIndex: number) => void;
  toggleSidebar: () => void;
  /**
   * Sprint 33.2 polish — direct setter for sidebarCollapsed. Used by
   * the sidebar's "default to collapsed on empty workspaces" one-shot
   * effect; prefer toggleSidebar for user-initiated flips so the
   * existing toggle button keeps a single code path.
   */
  setSidebarCollapsed: (collapsed: boolean) => void;
  toggleMoePanel: () => void;
  toggleDocPanel: () => void;
  setDocPanelOpen: (open: boolean) => void;
  /**
   * Sprint 41 — flip canvas visibility. Pure flag toggle; persisted
   * to localStorage. Unlike toggleDocPanel/toggleMoePanel this does
   * NOT trip the 1280px sidebar auto-collapse: canvas is the ambient
   * surface the user opted into deliberately, so we trust their
   * choice.
   */
  toggleCanvas: () => void;
  setCanvasVisible: (visible: boolean) => void;
  /**
   * Sprint M3-C — record which pane (canvas or doc) the user's pointer
   * last landed in. canvas-area.tsx calls this with "canvas" on
   * pointerdown over the canvas root; doc-panel.tsx calls it with
   * "doc" on pointerdown over the panel root. Only load-bearing while
   * canvas + doc are both visible (side-by-side) — see `activePane`.
   */
  setActivePane: (pane: "canvas" | "doc") => void;
  /**
   * Sprint 35 Phase B — set MoePanel's active tab. Used by sidebar
   * Skills trigger, Ctrl+K palette deep-links, and MoePanel's tab
   * strip itself. Setting the tab does NOT open the panel — callers
   * combine this with `toggleMoePanel()` (or the open-if-closed
   * pattern) when the user expects the panel to appear.
   *
   * Sprint 36 — narrowed to the 3-value MoePanelTab union. Callers
   * that previously passed `"settings" | "skills" | "spend"` should
   * either use `migrateLegacyMoePanelTab` upstream OR drive the new
   * `setMoePanelStudioSection(section)` directly after setting
   * `tab="studio"`.
   */
  setMoePanelTab: (tab: MoePanelTab) => void;
  /**
   * Sprint 36 — set MoePanel's active Studio section. Persists to
   * localStorage so the analyst's most-recent section choice survives
   * reload. Pair with `setMoePanelTab("studio")` to deep-link into a
   * specific section from outside the panel (sidebar Settings link,
   * Ctrl+K palette Skill result, etc.).
   */
  setMoePanelStudioSection: (section: MoePanelStudioSection) => void;
  /** PR-A2 — set the active chat Agent (null = default Moe). */
  setActiveAgentId: (id: string | null) => void;
  /**
   * Sprint 35 Phase B — set the initial focus target for MoePanel's
   * Skills tab. The Skills tab content consumes + clears it on its
   * next mount effect. Pass null to clear without setting a focus.
   */
  setMoePanelInitialFocus: (
    focus: { kind: "skill" | "run" | "persona"; id: string } | null
  ) => void;
  /**
   * Sprint 17.4.3 — toggle / set the Recently Deleted popover from
   * the utility rail. Same pattern as the LLMOps slide-over.
   */
  toggleRecentlyDeleted: () => void;
  setRecentlyDeletedOpen: (open: boolean) => void;
  /**
   * Set the doc/file-viewer panel's width in px. Pass null to reset
   * to the 50% default (and clear the persisted override). The store
   * clamps to [EDITOR_PANEL_MIN_WIDTH, 80vw] so callers don't have
   * to — a programmatic over-resize from a buggy ResizeObserver
   * can't paint a 10px panel or a panel wider than the window.
   */
  setEditorPanelWidth: (width: number | null) => void;
  /**
   * Sprint 35 Phase A — set the Moe panel's width in px. Pass null
   * to reset to the 380 default (and clear the persisted override).
   * Clamps to [MOE_PANEL_MIN_WIDTH, 0.5 * viewport] so a programmatic
   * over-resize can't paint a 10px panel or push past half the row
   * (Moe has plenty of breathing room before that and a wider Moe
   * just steals from canvas/doc — Moe is a sidekick, not a co-star).
   */
  setMoePanelWidth: (width: number | null) => void;
  /**
   * 2026-05-15 — set the AppSidebar's width. Mirrors setMoePanelWidth:
   * pass null to clear the override (reverts to 256 default + removes
   * the persisted key); otherwise clamps to [200, 480] before persist.
   */
  setSidebarWidth: (width: number | null) => void;
  /**
   * 2026-05-15 — set the Moe prompt textarea height. Pass null to
   * clear the override (reverts to 72px default + removes the
   * persisted key); otherwise clamps to [72, 360] before persist.
   */
  setMoePromptHeight: (height: number | null) => void;
  /**
   * Wave 1 (Club U1.4) — set the Moe model tier. Persists to
   * localStorage via the same shape editorPanelWidth uses. Validates
   * implicitly via the MoeModelMode type — TypeScript prevents
   * invalid string values at compile time, and the loader rejects
   * corrupt persisted values.
   */
  setMoeModelMode: (mode: MoeModelMode) => void;
  /**
   * Set the canvas wheel-mode. Persists to localStorage; mirrors the
   * setMoeModelMode shape. Validation is type-driven via the
   * CanvasWheelMode union.
   */
  setCanvasWheelMode: (mode: CanvasWheelMode) => void;
  /**
   * Flip the canvas wheel-mode between "pan" and "zoom". Convenience
   * wrapper around setCanvasWheelMode that's the right call-site for
   * the pane-context-menu's "Wheel: Pan / Wheel: Zoom" toggle row.
   */
  toggleCanvasWheelMode: () => void;
  /**
   * Enter / exit full-screen editor mode (Pass 18). Guards against
   * the impossible "full-screen with no panel open" state by auto-
   * opening the panel when entering — callers pass just the bool
   * and the store handles coherence.
   */
  setFullScreenEditor: (enabled: boolean) => void;
  toggleFullScreenEditor: () => void;
  /**
   * Sources Phase 1 — set / clear the active source the right-edge
   * SourcePane is showing. Pass null to close the pane. Idempotent
   * (setting the same id twice is a no-op). The pane handles its
   * own data fetching via useSourceById; this is purely the "which
   * one is open" UI slot.
   */
  setActiveSourceId: (id: string | null) => void;
  /**
   * Sources Phase 1 — increment `sourcesLibraryVersion`. Called by
   * the save / unsave mutation after a successful API response.
   */
  bumpSourcesLibraryVersion: () => void;
  /**
   * Sources Phase 1.6 — header [Sources] button toggles
   * `sourcePaneOpen`. Closing also clears `activeSourceId` so re-
   * opening lands on the library list ("browse"), not the last-
   * viewed source ("resume").
   */
  toggleSourcePane: () => void;
  setSourcePaneOpen: (open: boolean) => void;
  toggleDataPanel: () => void;
  setDataPanelWidth: (width: number | null) => void;
  /**
   * Sources Phase 1.6 — set the persisted SourcePane width in px.
   * Pass null to clear and use the default. Writes through to
   * localStorage; only call on pointer-up (intermediate drag frames
   * use a local component state and skip this setter).
   */
  setSourcePaneWidth: (width: number | null) => void;
  /**
   * WX-1 — the workspace landing: Moe on the Chat tab beside the
   * document panel, canvas hidden (one click away on the header's
   * Canvas toggle; the hide is not persisted). The panel shows the
   * active document, or the new-document panel when there is none.
   * Applied once per workspace open by the workspace page, after it
   * restores tabs. The sidebar stays as it was: its document list is
   * part of the landing.
   */
  applyLandingLayout: () => void;
  /** A workspace opened from a launch flow: collapse the sidebar and clear panes a previous workspace left open. */
  applyWorkspaceLaunchLayout: () => void;
  /**
   * Sprint 3 (G-3) — snapshot the live openTabs / docPanelOpen /
   * dataPanelOpen for `workspaceId` into that workspace's own slot in
   * localStorage, replacing whatever it held (see the module-level
   * PersistedWorkspaceLayout comment for the map + eviction cap).
   * Called on the workspace page's unmount/route-change cleanup, so
   * each workspace's record is whatever the analyst last left in it.
   */
  persistCurrentWorkspaceLayout: (workspaceId: string) => void;
  /**
   * Sprint 3 (G-3) — apply a previously-persisted layout. Callers are
   * expected to have already validated the layout belongs to the
   * workspace being opened (loadWorkspaceLayout enforces that) and
   * to have filtered openTabs down to docIds that still exist. The
   * document panel is left open whatever was saved (WX-1): with no
   * tabs it shows the new-document panel.
   *
   * S4 (C) / D11 — the Sources panel is NOT restored (it always
   * starts closed), and the restored row passes through the focus
   * rule, so a reload with Moe open never yields three columns.
   */
  restoreWorkspaceLayout: (layout: { openTabs: OpenTab[]; dataPanelOpen?: boolean }) => void;
  /**
   * Legacy entry point retained for the block-id-inference path.
   * Prefer openMoeWithContext for new call sites. The `prompt` field
   * (when non-empty) is staged into the input — not auto-sent.
   */
  openMoeWithPrompt: (request: StagedMoePrompt) => void;
  /**
   * Higher-level entry point: set scope + open panel, optionally
   * stage a prompt into the input for the user to review before
   * pressing Send. All new call sites should use this instead of
   * openMoeWithPrompt.
   *
   * Sprint 35E — accepts an optional `navHint` carrying
   * { runId, sequenceNum }. When provided:
   *   - sessions-store.currentRunId is switched to navHint.runId
   *     (so MoePrompt's run-switch effect hydrates the right thread)
   *   - moePanelTab is forced to "chat" (the navHint scrolls a
   *     message; non-chat tabs would never consume the hint)
   *   - pendingScrollToMessage is set to navHint, consumed by
   *     MoePrompt's pending-scroll effect after hydration completes
   * Without a navHint the call behaves exactly as pre-35E.
   */
  openMoeWithContext: (
    ctx: MoeActiveContext,
    stagedPrompt?: string,
    navHint?: OpenMoeNavHint
  ) => void;
  /**
   * Sprint 35E — clear the pending scroll-to-message hint. Called by
   * MoePrompt after the scroll + flash effect runs (or after the
   * deleted-run fallback fires) so a stale hint doesn't re-trigger
   * on unrelated rerenders. Pass null to clear; pass a hint to set.
   */
  setPendingScrollToMessage: (hint: { runId: string; sequenceNum: number } | null) => void;
  /**
   * Phase 2 (BlockShell) — stage a canvas-image attachment for the
   * next Moe send. Replaces any previously-staged payload (and
   * revokes its previewUrl) so back-to-back image sends don't leak
   * blobs. Pass null to clear without staging a new one.
   */
  setPendingMoeAttachment: (payload: PendingMoeAttachment | null) => void;
  setPendingMoeQuote: (quote: PendingMoeQuote | null) => void;
  setMoeDocSelection: (selection: PendingMoeQuote | null) => void;
  /**
   * "Ask Moe" on a selection outside the chat: open Moe on the Chat tab, in the current thread, with the passage as a
   * quote card in the message box. Nothing is sent; the analyst writes their ask and presses Send.
   */
  quoteToMoe: (quote: PendingMoeQuote) => void;
  setPendingMoeAutoRun: (payload: PendingMoeAutoRun | null) => void;
  clearPendingMoeAutoRun: () => void;
  /** Open Moe on the Chat tab and ask for a fresh thread with `prompt` in the input. */
  startFreshMoeThread: (prompt: string) => void;
  clearPendingFreshMoeThread: () => void;
  setActiveContext: (ctx: MoeActiveContext | null) => void;
  clearActiveContext: () => void;
  setActiveWorkspace: (ws: ActiveWorkspace | null) => void;
  /** Clear the staged prompt after the panel has consumed it. */
  clearStagedPrompt: () => void;
  setPendingDocxImport: (pending: PendingDocxImport) => void;
  clearPendingDocxImport: () => void;
  // Sprint 13 (C1): openFileInPanel + closePanelFile retired.
  // Callers now use `useDocumentStore.getState().switchTo(docId)`
  // for ANY artifact (docx-native, pptx, xlsx, pdf, image,
  // other) — the doc panel reads format from the active doc's
  // docState and routes to the right viewer.
  openFullPage: (file: PanelFile) => void;
  closeFullPage: () => void;
  toggleDarkMode: () => void;
  /** Sets dark mode on or off; a no-op when it already is. Mount-time restores use this, never the toggle. */
  setDarkMode: (on: boolean) => void;
}

/**
 * S4 (C) — the focus rule.
 *
 * With Moe open the workspace shows Moe plus ONE work surface: the
 * canvas or the document panel, never both (WORKSPACE.md: "When Moe is
 * open, show either the document panel or canvas, never both"). The
 * surface opened last wins; the other is HIDDEN, not closed — openTabs,
 * activeDocumentId and canvas state are untouched, so the header toggle
 * brings it straight back. With Moe closed there is no restriction:
 * document and canvas may show together, as the spec allows.
 *
 * `prefer` names the surface the analyst just asked for. `"moe"` means
 * Moe itself is what changed, in which case the surface they were last
 * in (`activePane`) is the one that stays.
 *
 * Every mutator that can move moePanelOpen / canvasVisible /
 * docPanelOpen / the reader flags routes its candidate next-state
 * through here (via `withFocusRule`) rather than hand-rolling its own
 * invariant — that is what keeps the rule true from every entry point
 * (header toggles, tab clicks, citation chips, layout restore).
 */
type FocusSurface = "canvas" | "doc";
type FocusPreference = FocusSurface | "moe";

/** The slice of the store the focus rule reads and writes. */
type FocusState = Pick<
  WorkspaceUIState,
  | "moePanelOpen"
  | "canvasVisible"
  | "docPanelOpen"
  | "activePane"
  | "sourcePaneOpen"
  | "activeSourceId"
  | "fullScreenEditor"
  | "dataPanelOpen"
  | "sidebarCollapsed"
  | "sidebarWidth"
  | "moePanelWidth"
  | "companionSidebarClaim"
>;

function applyFocusRule<T extends FocusState>(
  next: T,
  prefer: FocusPreference,
  /** Live viewport width; 0 under SSR / in a test with no DOM. */
  viewportWidth: number
): T {
  // fullScreenEditor is an explicit doc-only mode with its own state
  // machine (setFullScreenEditor / toggleFullScreenEditor). It keeps
  // the exemptions it has always had from both halves of the rule.
  if (next.fullScreenEditor) return next;

  const s: T = { ...next };
  const keep: FocusSurface = prefer === "moe" ? s.activePane : prefer;

  // Moe + canvas + document is the three-column state the rule
  // forbids: hide the one that was NOT just asked for. Hidden, not
  // closed — openTabs, activeDocumentId and canvas state are
  // untouched, so the header toggle brings the surface straight back.
  if (s.moePanelOpen && s.canvasVisible && s.docPanelOpen) {
    if (keep === "doc") s.canvasVisible = false;
    else s.docPanelOpen = false;
  }

  // Never leave the centre blank — so no toggle is ever a silent
  // no-op (D13): turning off the only surface shows the other one.
  //
  // A companion pane does NOT count as a work surface here. It sits
  // BESIDE the canvas or the document, never in place of one: a canvas
  // block's citation chip opens the reader, so canvas + reader is a
  // state the product requires (components/canvas/blocks/citation-pill.tsx).
  // Opening a companion therefore hides nothing, and the Canvas / Doc
  // toggles just swap the surface underneath it.
  if (!s.canvasVisible && !s.docPanelOpen) {
    if (keep === "canvas") s.canvasVisible = true;
    else s.docPanelOpen = true;
  }

  // activePane must name a surface the analyst can actually see.
  if (s.activePane === "doc" && !s.docPanelOpen && s.canvasVisible) s.activePane = "canvas";
  else if (s.activePane === "canvas" && !s.canvasVisible && s.docPanelOpen) s.activePane = "doc";

  // The companion's sidebar loan. The two companions are mutually
  // exclusive by construction (each opener closes the other), so
  // "which one" is a question with one answer; the reader wins a tie
  // defensively.
  const companionSpec =
    s.sourcePaneOpen || s.activeSourceId !== null
      ? SOURCE_PANE_SPEC
      : s.dataPanelOpen
        ? DATA_PANE_SPEC
        : null;

  if (companionSpec) {
    if (
      s.companionSidebarClaim === "none" &&
      !s.sidebarCollapsed &&
      collapsingSidebarSeatsCompanion(
        viewportWidth,
        s.sidebarWidth ?? SIDEBAR_DEFAULT_PX,
        // Moe's requested width IS part of the question: the rail only
        // lends when Moe at that width doesn't already leave room.
        s.moePanelOpen ? (s.moePanelWidth ?? MOE_PANEL_DEFAULT_PX) : 0,
        companionSpec.minWidth
      )
    ) {
      s.sidebarCollapsed = true;
      s.companionSidebarClaim = "companion";
    }
  } else {
    // Companion gone: give the rail back if we were the one who took
    // it, and drop an "analyst" claim so the next one may ask again.
    if (s.companionSidebarClaim === "companion") s.sidebarCollapsed = false;
    if (s.companionSidebarClaim !== "none") s.companionSidebarClaim = "none";
  }

  return s;
}

/**
 * S4 (C) — run a mutator's candidate update through the focus rule.
 *
 * Merges `update` onto the live state, applies the rule, and returns
 * the partial the mutator should hand back to `set()`. Also owns the
 * `blitz:canvas-visible-v1` write-through, so no caller has to
 * remember to persist a visibility change the rule made — pass
 * `persist: false` for a layout that is deliberately session-only
 * (the WX-1 landing hides the canvas without recording a preference).
 */
function withFocusRule(
  prev: WorkspaceUIState,
  update: Partial<WorkspaceUIState>,
  prefer: FocusPreference,
  persist = true
): Partial<WorkspaceUIState> {
  const merged: WorkspaceUIState = { ...prev, ...update };
  // The only impure input: read here (not inside the pure rule) so the
  // rule stays a function of its arguments and the tests can state a
  // row width instead of faking a window.
  const ruled = applyFocusRule(merged, prefer, readViewportWidth());
  if (persist && ruled.canvasVisible !== prev.canvasVisible) {
    persistCanvasVisible(ruled.canvasVisible);
  }
  return {
    ...update,
    canvasVisible: ruled.canvasVisible,
    docPanelOpen: ruled.docPanelOpen,
    activePane: ruled.activePane,
    sourcePaneOpen: ruled.sourcePaneOpen,
    activeSourceId: ruled.activeSourceId,
    sidebarCollapsed: ruled.sidebarCollapsed,
    companionSidebarClaim: ruled.companionSidebarClaim,
  };
}

export const useWorkspaceStore = create<WorkspaceUIState>()((set) => ({
  sidebarCollapsed: false,
  moePanelOpen: false,
  docPanelOpen: false,
  moePanelTab: "chat",
  moePanelStudioSection: loadMoePanelStudioSection(),
  activeAgentId: null,
  moePanelInitialFocus: null,
  recentlyDeletedOpen: false,
  darkMode: false,
  editorPanelWidth: loadEditorPanelWidth(),
  moePanelWidth: loadMoePanelWidth(),
  sidebarWidth: loadSidebarWidth(),
  moePromptHeight: loadMoePromptHeight(),
  moeModelMode: loadMoeModelMode(),
  canvasWheelMode: loadCanvasWheelMode(),
  canvasVisible: loadCanvasVisible(),
  activePane: "canvas",
  fullScreenEditor: false,
  stagedMoePrompt: null,
  pendingMoeAutoRun: null,
  pendingFreshMoeThread: null,
  pendingScrollToMessage: null,
  pendingMoeAttachment: null,
  pendingMoeQuote: null,
  moeDocSelection: null,
  activeContext: null,
  activeWorkspace: null,
  pendingDocxImport: null,
  fullPageFile: null,
  activeSourceId: null,
  sourcePaneOpen: false,
  companionSidebarClaim: "none",
  dataPanelOpen: false,
  dataPanelWidth: loadDataPanelWidth(),
  sourcePaneWidth: loadSourcePaneWidth(),
  sourcesLibraryVersion: 0,
  openTabs: [],
  docReloadKeys: {},

  toggleSidebar: () =>
    set((s) => ({
      sidebarCollapsed: !s.sidebarCollapsed,
      // S4 (C) — the analyst moving the rail while a companion pane
      // is showing takes it back from us: don't re-collapse it on the
      // next recompute, and don't force it back when the companion
      // closes. (setSidebarCollapsed is left alone on purpose — its
      // only caller is the sidebar's own "empty workspace" one-shot,
      // not a gesture.)
      ...(s.sourcePaneOpen || s.activeSourceId !== null || s.dataPanelOpen
        ? { companionSidebarClaim: "analyst" as const }
        : {}),
    })),
  setSidebarCollapsed: (collapsed) => set({ sidebarCollapsed: collapsed }),
  setMoePanelTab: (tab) => set({ moePanelTab: tab }),
  setMoePanelStudioSection: (section) => {
    persistMoePanelStudioSection(section);
    set({ moePanelStudioSection: section });
  },
  setActiveAgentId: (id) => set({ activeAgentId: id }),
  setMoePanelInitialFocus: (focus) => set({ moePanelInitialFocus: focus }),
  toggleRecentlyDeleted: () => set((s) => ({ recentlyDeletedOpen: !s.recentlyDeletedOpen })),
  setRecentlyDeletedOpen: (open) => set({ recentlyDeletedOpen: open }),
  toggleMoePanel: () =>
    set((s) => {
      const next = !s.moePanelOpen;
      // Sprint 35 Phase A — opening Moe on a tight viewport (<=1280px,
      // i.e. 13" laptop floor) auto-collapses the sidebar so the
      // dock row reads: 48px collapsed-sidebar + Moe + canvas/doc.
      // One-shot polite collapse: we only force-collapse on the
      // false → true transition, never re-expand on close (the user
      // owns the sidebar after — closing Moe shouldn't undo a
      // collapse they may have wanted to keep). Above 1280px we
      // trust the user's sidebar choice as-is; the row has room
      // for sidebar + Moe + canvas + doc without forcing anything.
      if (next) {
        const tightViewport = typeof window !== "undefined" && window.innerWidth <= 1280;
        // S4 (C) — opening Moe can turn a legal canvas + document row
        // into the forbidden three-column one. `prefer: "moe"` lets
        // activePane decide which surface survives: opening Moe
        // preserves the current working surface (WORKSPACE.md contract 2).
        return withFocusRule(
          s,
          tightViewport ? { moePanelOpen: true, sidebarCollapsed: true } : { moePanelOpen: true },
          "moe"
        );
      }
      // Closing the panel resets scope to workspace-level so the
      // next open doesn't carry a stale block/doc/pdf focus.
      // S4 (C) — with Moe closed the rule lifts, so nothing re-opens
      // here; the hidden surface stays hidden until its toggle asks.
      return withFocusRule(s, { moePanelOpen: false, activeContext: null }, "moe");
    }),
  /**
   * Toggle the doc panel's open/closed state.
   *
   * Wave 2.0 + hotfix — never-empty-center invariant. Outside
   * fullScreenEditor mode, at least one of { canvasVisible,
   * docPanelOpen } must remain true so the center pane is never blank.
   * PR #176 added this invariant to setDocPanelOpen but missed
   * toggleDocPanel — which is the setter the header [Doc] button
   * actually calls. Live staging hit the gap: open Doc → hide Canvas
   * → click [Doc] to close → blank center.
   *
   * S4 (C) — that invariant now lives in `applyFocusRule` (one place
   * for every mutator) along with the Moe focus rule: closing the doc
   * panel while it is the only surface shows the canvas, and opening
   * it while Moe + canvas are up hides the canvas instead of adding a
   * third column. Full-screen keeps its bypass.
   *
   * Sprint 41 — 1280px sidebar-auto-collapse guardrail; only fires on
   * the false→true transition.
   *
   * Sprint 18 — closing the doc panel also exits full-screen so we
   * never end up in a "full-screen with an empty slot" dead state.
   */
  toggleDocPanel: () =>
    set((s) => {
      const next = !s.docPanelOpen;
      // Closing the panel also exits full-screen so we never end up
      // in a "full-screen with an empty slot" dead state.
      const update: Partial<WorkspaceUIState> = {
        docPanelOpen: next,
        fullScreenEditor: next ? s.fullScreenEditor : false,
        // Sprint M3-C — opening the panel via its explicit toggle is a
        // deliberate "look at the doc" action; closing it hands the
        // (now sole) center surface back to canvas.
        activePane: next ? "doc" : "canvas",
      };
      // Sprint 41 — 1280px guardrail. Mirrors toggleMoePanel's
      // Sprint 35 Phase A auto-collapse behavior: opening the doc
      // panel on a tight viewport while Moe + Canvas are also
      // visible would squeeze the row to <300px per pane. Auto-
      // collapse the sidebar to 48px to recover the breathing
      // room. One-shot polite collapse — closing the panel does
      // NOT auto-uncollapse (the user may have wanted to keep
      // the rail collapsed).
      //
      // Sprint 37 — extended to fire on Moe + doc co-presence even
      // when canvas is hidden. The 1280px floor stays the same, but
      // we no longer require canvas in the row — Moe + doc alone on
      // a 13" laptop is still tight enough to want the sidebar gone.
      if (next) {
        const tightViewport = typeof window !== "undefined" && window.innerWidth <= 1280;
        if (tightViewport && s.moePanelOpen && !s.sidebarCollapsed) {
          update.sidebarCollapsed = true;
        }
      }
      // S4 (C) — `prefer` is the surface the click asked for: opening
      // the panel asks for the doc, closing it hands the row back to
      // the canvas.
      return withFocusRule(s, update, next ? "doc" : "canvas");
    }),
  /**
   * Set the doc panel's open/closed state.
   *
   * Wave 2.0 / S4 (C) — the never-empty-center invariant and the Moe
   * focus rule both live in `applyFocusRule` now; this setter just
   * states its intent (`prefer`) and lets the rule settle the row.
   * Full-screen keeps its bypass: it intentionally renders doc-only
   * and `setFullScreenEditor`/`toggleFullScreenEditor` govern
   * coherence for that path.
   *
   * Sprint 41 — same 1280px sidebar-auto-collapse guardrail as
   * toggleDocPanel; only fires on the false→true transition.
   *
   * Sprint 18 — closing the doc panel also exits full-screen so we
   * never end up in a "full-screen with an empty slot" dead state.
   */
  setDocPanelOpen: (open) =>
    set((s) => {
      const update: Partial<WorkspaceUIState> = {
        docPanelOpen: open,
        fullScreenEditor: open ? s.fullScreenEditor : false,
        // Sprint M3-C — see toggleDocPanel.
        activePane: open ? "doc" : "canvas",
      };
      // Sprint 41 — same 1280px guardrail as toggleDocPanel; only
      // fires on the false→true transition.
      // Sprint 37 — extended to Moe + doc co-presence (canvas no
      // longer required) for parity with toggleDocPanel.
      if (open && !s.docPanelOpen) {
        const tightViewport = typeof window !== "undefined" && window.innerWidth <= 1280;
        if (tightViewport && s.moePanelOpen && !s.sidebarCollapsed) {
          update.sidebarCollapsed = true;
        }
      }
      // S4 (C) — see toggleDocPanel.
      return withFocusRule(s, update, open ? "doc" : "canvas");
    }),
  /**
   * Toggle canvas visibility.
   *
   * S4 (C) — D13: the toggle always acts. Hiding the canvas while it
   * is the only surface used to be a silent no-op (the button looked
   * like it worked and nothing moved); now the document panel takes
   * the row instead — its tabs if it has any, otherwise the
   * new-document panel. Showing the canvas while Moe + the document
   * panel are up hides the document panel rather than opening a third
   * column. Full-screen-editor mode keeps its bypass.
   */
  toggleCanvas: () =>
    set((s) => {
      const next = !s.canvasVisible;
      // Sprint M3-C — showing canvas via its toggle is a deliberate
      // "look at canvas" action; hiding it leaves activePane to the
      // focus rule, which points it at whatever ends up visible.
      return withFocusRule(
        s,
        { canvasVisible: next, activePane: next ? "canvas" : s.activePane },
        next ? "canvas" : "doc"
      );
    }),
  /**
   * Set canvas visibility directly.
   *
   * S4 (C) — same contract as toggleCanvas: the request always acts,
   * and the focus rule settles the rest of the row. Full-screen mode
   * keeps its bypass: it explicitly renders doc-only and its own
   * state machine governs that render.
   */
  setCanvasVisible: (visible) =>
    set((s) =>
      withFocusRule(
        s,
        // Sprint M3-C — showing canvas via its explicit toggle is a
        // deliberate "look at canvas" action; mirrors the
        // activePane:"doc" writes on the doc-open actions below.
        { canvasVisible: visible, activePane: visible ? "canvas" : s.activePane },
        visible ? "canvas" : "doc"
      )
    ),
  setActivePane: (pane) => set({ activePane: pane }),
  setFullScreenEditor: (enabled) =>
    set((s) => {
      if (!enabled) {
        // Exit path — always allowed. S4 (C) — leaving full-screen
        // drops the rule's exemption, so the row has to be settled
        // again before the canvas can reappear beside Moe + doc.
        return withFocusRule(s, { fullScreenEditor: false }, "doc");
      }
      // Enter path — require the panel to be open. If it isn't,
      // open it implicitly rather than failing silently. A user
      // hitting Cmd+Shift+Enter with no doc open is saying "go
      // full-screen on whatever doc I have" — falling back to
      // opening the doc panel matches that intent.
      return {
        fullScreenEditor: true,
        // FIXES-AUDIT-2026-07-10 PR 6 — was `s.docPanelOpen || true`, which
        // is always `true` regardless of `s.docPanelOpen` (dead read). The
        // comment above states the actual intent plainly: force the panel
        // open on entry, unconditionally.
        docPanelOpen: true,
      };
    }),
  toggleFullScreenEditor: () =>
    set((s) => {
      // S4 (C) — see setFullScreenEditor's exit path.
      if (s.fullScreenEditor) return withFocusRule(s, { fullScreenEditor: false }, "doc");
      return {
        fullScreenEditor: true,
        docPanelOpen: true,
      };
    }),
  applyLandingLayout: () =>
    // S4 (C) — the landing is already a legal row (Moe + document,
    // canvas hidden); routed through the rule anyway so it can never
    // drift out of step with it.
    set((s) =>
      withFocusRule(
        s,
        {
          moePanelOpen: true,
          moePanelTab: "chat",
          docPanelOpen: true,
          canvasVisible: false,
          fullScreenEditor: false,
        },
        "doc",
        // WX-1 — the landing's canvas hide is not a preference: the
        // Canvas toggle is one click away and nothing about this
        // arrival should outlive the session.
        false
      )
    ),
  applyWorkspaceLaunchLayout: () =>
    // S4 (C) — clearing the reader can hand the canvas back, so this
    // goes through the rule too. `prefer: "moe"` leaves the choice of
    // work surface to activePane.
    set((s) =>
      withFocusRule(
        s,
        {
          // Home v3 walk S3 — a new workspace opens with the sidebar as the analyst left it, like any other
          // workspace. Only a tight viewport (<=1280px, the same rule as opening Moe) folds it to its rail.
          ...(typeof window !== "undefined" && window.innerWidth <= 1280
            ? { sidebarCollapsed: true }
            : {}),
          sourcePaneOpen: false,
          dataPanelOpen: false,
          activeSourceId: null,
          activeContext: { source: "workspace", label: "Workspace" },
        },
        "moe"
      )
    ),
  persistCurrentWorkspaceLayout: (workspaceId) => {
    const s = useWorkspaceStore.getState();
    persistWorkspaceLayout({
      workspaceId,
      openTabs: s.openTabs,
      dataPanelOpen: s.dataPanelOpen,
      docPanelOpen: s.docPanelOpen,
    });
  },
  restoreWorkspaceLayout: ({ openTabs, dataPanelOpen }) =>
    set((s) =>
      withFocusRule(
        s,
        {
          openTabs,
          dataPanelOpen: Boolean(dataPanelOpen),
          // S4 (C) / D11 — the Sources panel always starts closed after
          // a reload. An analyst who didn't open it this session should
          // not find it open, and a reader restored beside Moe + a
          // document is the fourth column the rule forbids.
          sourcePaneOpen: false,
          activeSourceId: null,
          // WX-1 — the landing keeps the document panel open (with no tabs it
          // shows the new-document panel), so a saved closed panel is not
          // restored: with the canvas hidden it would leave the row empty.
          docPanelOpen: true,
        },
        "doc"
      )
    ),
  setEditorPanelWidth: (width) =>
    set(() => {
      if (width === null) {
        if (typeof window !== "undefined") {
          try {
            window.localStorage.removeItem(EDITOR_PANEL_WIDTH_KEY);
          } catch {
            // Quota / disabled — no-op; state still clears in-memory.
          }
        }
        return { editorPanelWidth: null };
      }
      // Clamp: floor at the minimum; ceiling at 80vw so the panel
      // can never eat the entire window and trap the user. On SSR
      // we don't have window dims so we skip the high clamp and
      // trust the hydration pass to correct.
      const max =
        typeof window !== "undefined"
          ? Math.max(EDITOR_PANEL_MIN_WIDTH, window.innerWidth * 0.8)
          : Infinity;
      const clamped = Math.round(Math.max(EDITOR_PANEL_MIN_WIDTH, Math.min(max, width)));
      if (typeof window !== "undefined") {
        try {
          window.localStorage.setItem(EDITOR_PANEL_WIDTH_KEY, String(clamped));
        } catch {
          // Quota / disabled — in-memory value still wins until reload.
        }
      }
      return { editorPanelWidth: clamped };
    }),
  setMoePanelWidth: (width) =>
    set(() => {
      // Mirrors setEditorPanelWidth's clamp+persist shape. The
      // ceiling is 70% of the viewport (Sprint 37 — bumped from 0.5
      // so analysts who use Moe as a primary surface have room).
      // Below 70% Moe still reads as a sidekick; above it the panel
      // would steal too much from canvas + doc.
      if (width === null) {
        if (typeof window !== "undefined") {
          try {
            window.localStorage.removeItem(MOE_PANEL_WIDTH_KEY);
          } catch {
            // Quota / disabled — no-op; state still clears in-memory.
          }
        }
        return { moePanelWidth: null };
      }
      const max =
        typeof window !== "undefined"
          ? Math.max(MOE_PANEL_MIN_WIDTH, window.innerWidth * 0.7)
          : Infinity;
      const clamped = Math.round(Math.max(MOE_PANEL_MIN_WIDTH, Math.min(max, width)));
      if (typeof window !== "undefined") {
        try {
          window.localStorage.setItem(MOE_PANEL_WIDTH_KEY, String(clamped));
        } catch {
          // Quota / disabled — in-memory value still wins until reload.
        }
      }
      return { moePanelWidth: clamped };
    }),
  setSidebarWidth: (width) =>
    set(() => {
      // Mirrors setMoePanelWidth's clamp+persist shape. Null clears the
      // override; otherwise the value is clamped to [200, 480] and
      // persisted under SIDEBAR_WIDTH_KEY so the choice survives reloads.
      if (width === null) {
        if (typeof window !== "undefined") {
          try {
            window.localStorage.removeItem(SIDEBAR_WIDTH_KEY);
          } catch {
            // Quota / disabled — no-op; state still clears in-memory.
          }
        }
        return { sidebarWidth: null };
      }
      const clamped = Math.round(Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, width)));
      if (typeof window !== "undefined") {
        try {
          window.localStorage.setItem(SIDEBAR_WIDTH_KEY, String(clamped));
        } catch {
          // Quota / disabled — in-memory value still wins until reload.
        }
      }
      return { sidebarWidth: clamped };
    }),
  setMoePromptHeight: (height) =>
    set(() => {
      // Mirrors setMoePanelWidth's clamp+persist shape. Null clears
      // the override; otherwise the value is clamped to [72, 360] and
      // persisted under MOE_PROMPT_HEIGHT_KEY so the choice survives
      // reloads.
      if (height === null) {
        if (typeof window !== "undefined") {
          try {
            window.localStorage.removeItem(MOE_PROMPT_HEIGHT_KEY);
          } catch {
            // Quota / disabled — no-op; state still clears in-memory.
          }
        }
        return { moePromptHeight: null };
      }
      const clamped = Math.round(
        Math.max(MOE_PROMPT_MIN_HEIGHT, Math.min(MOE_PROMPT_MAX_HEIGHT, height))
      );
      if (typeof window !== "undefined") {
        try {
          window.localStorage.setItem(MOE_PROMPT_HEIGHT_KEY, String(clamped));
        } catch {
          // Quota / disabled — in-memory value still wins until reload.
        }
      }
      return { moePromptHeight: clamped };
    }),
  setMoeModelMode: (mode) =>
    set(() => {
      // Mirrors the editorPanelWidth setter shape: persist on write,
      // swallow quota / disabled-storage errors so the in-memory value
      // still wins until reload. Validation is type-driven (the
      // MoeModelMode union) — there's no clamp/sanitize step because
      // every reachable value is already valid by construction.
      if (typeof window !== "undefined") {
        try {
          window.localStorage.setItem(MOE_MODEL_MODE_KEY, mode);
        } catch {
          // Quota / disabled — in-memory value still wins until reload.
        }
      }
      return { moeModelMode: mode };
    }),
  setCanvasWheelMode: (mode) =>
    set(() => {
      // Same shape as setMoeModelMode: persist on write, swallow
      // quota / disabled-storage errors so in-memory state still wins
      // until reload. Validation is type-driven (CanvasWheelMode union).
      if (typeof window !== "undefined") {
        try {
          window.localStorage.setItem(CANVAS_WHEEL_MODE_KEY, mode);
        } catch {
          // Quota / disabled — in-memory value still wins until reload.
        }
      }
      return { canvasWheelMode: mode };
    }),
  toggleCanvasWheelMode: () =>
    set((s) => {
      const next: CanvasWheelMode = s.canvasWheelMode === "pan" ? "zoom" : "pan";
      if (typeof window !== "undefined") {
        try {
          window.localStorage.setItem(CANVAS_WHEEL_MODE_KEY, next);
        } catch {
          // Quota / disabled — in-memory value still wins until reload.
        }
      }
      return { canvasWheelMode: next };
    }),
  openMoeWithPrompt: (request) =>
    set((s) => {
      // Legacy entry point — infer activeContext from the request
      // shape so the new scope-aware chat still behaves correctly
      // for callers that haven't migrated to openMoeWithContext yet.
      // Pass 14: prompt (if any) is STAGED into the input, not auto-fired.
      const next: Partial<WorkspaceUIState> = {
        moePanelOpen: true,
        stagedMoePrompt: request,
      };
      if (request.blockId) {
        next.activeContext = {
          source: "block",
          blockId: request.blockId,
          label: s.activeContext?.label ?? "Selected block",
        };
      }
      // S4 (C) — this opens Moe, so the row may need settling; see
      // toggleMoePanel for why `prefer` is "moe".
      return withFocusRule(s, next, "moe");
    }),
  openMoeWithContext: (ctx, stagedPrompt, navHint) => {
    set((s) => {
      const next: Partial<WorkspaceUIState> = {
        moePanelOpen: true,
        activeContext: ctx,
        // Pre-fill the input when a prompt is supplied. The panel's
        // staging effect moves it into the textarea and clears this
        // slot. An empty / undefined prompt means "just open the
        // panel, don't touch the input."
        stagedMoePrompt: stagedPrompt ? { prompt: stagedPrompt, blockId: ctx.blockId } : null,
      };
      if (navHint) {
        // Sprint 35E — canvas → Moe-message navigation. Force the
        // panel onto the Chat tab (a non-chat tab would never consume
        // the hint) and stage the one-shot scroll target. The
        // sessions-store run switch happens just below — kept outside
        // this set() because it's a cross-store call.
        next.moePanelTab = "chat";
        next.pendingScrollToMessage = navHint;
      } else {
        // Without a navHint we keep the user's current tab choice
        // (e.g. opening Moe on a non-Moe block while looking at
        // Skills shouldn't yank them back to Chat). Existing
        // pre-35E callers see the same behavior they always have.
        // Voiding any stale scroll hint from a prior open-with-hint
        // call so the new context doesn't trigger a spurious scroll.
        if (s.pendingScrollToMessage !== null) {
          next.pendingScrollToMessage = null;
        }
      }
      // S4 (C) — see openMoeWithPrompt.
      return withFocusRule(s, next, "moe");
    });

    // Cross-store side effect: switch the sessions-store to the
    // hinted run id so MoePrompt's currentRunId-watch effect
    // hydrates the right thread before the pending-scroll effect
    // tries to find the target message. Kept outside the set() body
    // (set bodies should be pure store updates) and gated on navHint
    // presence so the no-hint path is a no-op.
    if (navHint) {
      useSessionsStore.getState().setCurrentRunId(navHint.runId);
    }
  },
  setPendingScrollToMessage: (hint) => set({ pendingScrollToMessage: hint }),
  setPendingMoeAttachment: (payload) =>
    // Plain setter: the consumer (MoePrompt) takes ownership of the
    // previewUrl on consume and revokes it as part of its normal
    // attachment lifecycle (remove + send-time). If a previously
    // staged payload is overwritten WITHOUT being consumed (rare —
    // two back-to-back canvas pushes before MoePrompt mounts), the
    // old previewUrl leaks; that's a tiny cost vs. risking a
    // double-revoke that would break the chip preview.
    set({ pendingMoeAttachment: payload }),
  setPendingMoeQuote: (quote) => set({ pendingMoeQuote: quote }),
  setMoeDocSelection: (selection) => set({ moeDocSelection: selection }),
  quoteToMoe: (quote) =>
    // S4 (C) — see openMoeWithPrompt.
    set((s) =>
      withFocusRule(s, { moePanelOpen: true, moePanelTab: "chat", pendingMoeQuote: quote }, "moe")
    ),
  setPendingMoeAutoRun: (payload) => set({ pendingMoeAutoRun: payload }),
  clearPendingMoeAutoRun: () => set({ pendingMoeAutoRun: null }),
  startFreshMoeThread: (prompt) =>
    // S4 (C) — see openMoeWithPrompt.
    set((s) =>
      withFocusRule(
        s,
        { moePanelOpen: true, moePanelTab: "chat", pendingFreshMoeThread: { prompt } },
        "moe"
      )
    ),
  clearPendingFreshMoeThread: () => set({ pendingFreshMoeThread: null }),
  setActiveContext: (ctx) => set({ activeContext: ctx }),
  clearActiveContext: () => set({ activeContext: null }),
  setActiveWorkspace: (ws) => set({ activeWorkspace: ws }),
  clearStagedPrompt: () => set({ stagedMoePrompt: null }),
  setPendingDocxImport: (pending) => set({ pendingDocxImport: pending }),
  clearPendingDocxImport: () => set({ pendingDocxImport: null }),

  // Sprint 13 (C1): openFileInPanel + closePanelFile retired.
  // mimeToMode also retired — its only consumer was openFileInPanel,
  // and format-derived viewer routing now lives inline in
  // doc-panel.tsx where it reads activeDoc.format directly.
  openFullPage: (file) => set({ fullPageFile: file }),
  closeFullPage: () => set({ fullPageFile: null }),
  setActiveSourceId: (id) =>
    // Setting a non-null id also flips sourcePaneOpen on so the
    // header [Sources] toggle's pressed state matches what's
    // visible (the citation chip click is the implicit "open pane"
    // gesture). Clearing the id leaves sourcePaneOpen alone —
    // closing via × goes through setSourcePaneOpen(false), which
    // clears both flags together.
    // S4 (C) — the reader is a companion, never a fourth column:
    // opened while Moe and a bare canvas are up it takes the canvas's
    // slot (and the canvas returns when it closes); opened beside a
    // document it just sits there. `prefer: "moe"` because opening a
    // source is not a request for either work surface.
    set((s) =>
      withFocusRule(
        s,
        id !== null
          ? { activeSourceId: id, sourcePaneOpen: true, dataPanelOpen: false }
          : { activeSourceId: id },
        "moe"
      )
    ),
  bumpSourcesLibraryVersion: () =>
    set((s) => ({ sourcesLibraryVersion: s.sourcesLibraryVersion + 1 })),
  toggleSourcePane: () =>
    set((s) =>
      withFocusRule(
        s,
        !s.sourcePaneOpen
          ? { sourcePaneOpen: true, dataPanelOpen: false }
          : // Closing: also clear activeSourceId so the next open
            // lands on the library list, not the last-viewed source.
            { sourcePaneOpen: false, activeSourceId: null },
        "moe"
      )
    ),
  setSourcePaneOpen: (open) =>
    set((s) =>
      withFocusRule(
        s,
        open
          ? { sourcePaneOpen: true, dataPanelOpen: false }
          : { sourcePaneOpen: false, activeSourceId: null },
        "moe"
      )
    ),
  toggleDataPanel: () =>
    set((s) =>
      withFocusRule(
        s,
        s.dataPanelOpen
          ? { dataPanelOpen: false }
          : { dataPanelOpen: true, sourcePaneOpen: false, activeSourceId: null },
        "moe"
      )
    ),
  setDataPanelWidth: (width) =>
    set(() => {
      if (width === null) {
        persistDataPanelWidth(null);
        return { dataPanelWidth: null };
      }
      const clamped = Math.round(Math.max(DATA_PANEL_MIN_WIDTH, Math.min(900, width)));
      persistDataPanelWidth(clamped);
      return { dataPanelWidth: clamped };
    }),
  setSourcePaneWidth: (width) => {
    persistSourcePaneWidth(width);
    set({ sourcePaneWidth: width });
  },

  // Sprint 3 (F-1) — bump the per-doc reload counter. Pure counter
  // increment; doc-panel.tsx reads the resulting value into the
  // mount's React `key` so the next render tears down and rebuilds
  // that tab's viewer from scratch (fresh config fetch, fresh iframe).
  bumpDocReloadKey: (docId) =>
    set((s) => ({
      docReloadKeys: { ...s.docReloadKeys, [docId]: (s.docReloadKeys[docId] ?? 0) + 1 },
    })),

  // Sprint 31 (A.1) — open-tabs actions. The cross-store call to
  // useDocumentStore.getState().switchTo(docId) sits inside these
  // actions (rather than at the call site) so doc-tabs / sidebar /
  // canvas-area all route through one entry point and the
  // workspace ↔ document store contract stays consistent. The set()
  // body is pure; the side effect runs after via a tiny epilogue
  // pattern at the end of each action.
  openTab: (docId, format) => {
    // Tabs are only meaningful for inline-viewer formats. Image /
    // other previews open via the sidebar's full-page route, not
    // the doc-tabs strip — silently no-op so callers don't have to
    // pre-filter.
    if (!isTabbableFormat(format)) {
      // A plain file (CSV, TSV, JSON, text, markdown) is stored as "other" but has a read-only viewer, so it
      // gets a tab; the name and MIME type live on the document row.
      const doc = useDocumentStore.getState().docsById[docId];
      if (!doc || !isPlainFileDoc(doc)) return;
    }

    let activatedExisting = false;
    set((s) => {
      // Dedupe: opening a tab that's already in the strip is just
      // an activation. Defer to activateTab below for the LRU /
      // live-promotion logic so we don't duplicate it here.
      if (s.openTabs.some((t) => t.docId === docId)) {
        activatedExisting = true;
        return s;
      }

      const now = Date.now();

      // S4 (B1) — opening a document never removes a tab. The strip
      // holds every document the analyst opened until they close it;
      // only the live caps below bound what stays mounted.
      const newTab: OpenTab = {
        docId,
        format,
        openedAt: now,
        lastActiveAt: now,
        live: true,
      };
      // Live-cap enforcement. The new tab is live with lastActiveAt=now
      // (the largest), so it's never the demotion target; passing its id
      // as keepLive says so explicitly. PDFs are in no capped class.
      const nextTabs = applyLiveCaps([...s.openTabs, newTab], docId);

      // S4 (C) — opening a document is a request for the document
      // surface; with Moe up the canvas steps aside (hidden, not
      // reset — its blocks and viewport are untouched).
      return withFocusRule(s, { openTabs: nextTabs, docPanelOpen: true, activePane: "doc" }, "doc");
    });

    if (activatedExisting) {
      // Idempotent re-open path — defer to activateTab so LRU +
      // live-promotion stay in one place.
      useWorkspaceStore.getState().activateTab(docId);
      return;
    }

    // Cross-store: drive the document-store's active selection so
    // doc-panel renders the right editor.
    useDocumentStore.getState().switchTo(docId);
  },

  reconcileOpenTabsWithDocuments: () => {
    const docsById = useDocumentStore.getState().docsById;
    const liveDocIds = new Set(Object.keys(docsById));

    set((s) => {
      if (s.openTabs.length === 0) return s;

      const nextTabs = s.openTabs.flatMap((tab) => {
        if (!liveDocIds.has(tab.docId)) return [];
        const doc = docsById[tab.docId];
        if (!doc || !isTabbableDoc(doc)) return [];
        return [{ ...tab, format: doc.format }];
      });

      const unchanged =
        nextTabs.length === s.openTabs.length &&
        nextTabs.every((tab, idx) => {
          const prior = s.openTabs[idx];
          return prior?.docId === tab.docId && prior.format === tab.format;
        });
      if (unchanged) return s;

      const update: Partial<WorkspaceUIState> = { openTabs: nextTabs };
      if (nextTabs.length === 0) {
        // Every tab pointed at a document that no longer exists —
        // unlike D4's "the analyst closed the last tab", there is
        // nothing left to show, so the panel closes and the canvas
        // takes the row (the focus rule's never-blank half).
        update.docPanelOpen = false;
        update.fullScreenEditor = false;
        return withFocusRule(s, update, "canvas");
      }
      // Tabs merely changed shape — this is nobody's request for a
      // surface, so activePane decides if the rule has to choose.
      return withFocusRule(s, update, "moe");
    });
  },

  activateTab: (docId) => {
    set((s) => {
      const exists = s.openTabs.some((t) => t.docId === docId);
      if (!exists) return s;

      const now = Date.now();
      // First pass: bump lastActiveAt for the activated tab.
      let nextTabs = s.openTabs.map((t) => (t.docId === docId ? { ...t, lastActiveAt: now } : t));

      // Cold-tab promotion. If the activated tab was cold, flip it
      // live; if that pushes its class over its live cap, the LRU live
      // tab of that class among the OTHERS goes cold. PDFs always
      // promote without demoting anything (no live cap applies).
      const target = nextTabs.find((t) => t.docId === docId)!;
      if (!target.live) {
        nextTabs = nextTabs.map((t) => (t.docId === docId ? { ...t, live: true } : t));
        nextTabs = applyLiveCaps(nextTabs, docId);
      }

      // S4 (C) — see openTab.
      return withFocusRule(s, { openTabs: nextTabs, docPanelOpen: true, activePane: "doc" }, "doc");
    });

    // Cross-store: same as openTab. Only fires when the tab existed
    // (we still call it for idempotency on the doc-store side; if
    // the docId truly isn't there switchTo no-ops via its own guard).
    if (useWorkspaceStore.getState().openTabs.some((t) => t.docId === docId)) {
      useDocumentStore.getState().switchTo(docId);
    }
  },

  // Wave 2.1 — header DocTabs mount calls this on every tab click.
  // Body mirrors activateTab's tab-activation logic exactly (bump
  // lastActiveAt, cold→live promotion with LRU demotion to honor
  // MAX_LIVE_OFFICE_TABS for office promotions, no-op when docId
  // isn't in openTabs) and folds in
  // the doc-panel open side effect — both in one set() so we never
  // render an intermediate frame where the tab is active but the
  // pane is still closed. The 1280px tight-viewport sidebar-auto-
  // collapse guardrail from toggleDocPanel/setDocPanelOpen is mirrored
  // here on the false→true docPanelOpen transition (only when this
  // call actually opens the pane).
  activateTabAndOpenPane: (docId) => {
    set((s) => {
      const exists = s.openTabs.some((t) => t.docId === docId);
      const update: Partial<WorkspaceUIState> = {};

      if (exists) {
        const now = Date.now();
        // First pass: bump lastActiveAt for the activated tab.
        let nextTabs = s.openTabs.map((t) => (t.docId === docId ? { ...t, lastActiveAt: now } : t));

        // Cold-tab promotion. If the activated tab was cold, flip it
        // live; if that pushes its class over its live cap, the LRU
        // live tab of that class among the OTHERS goes cold. PDFs
        // always promote without demoting anything (no live cap).
        const target = nextTabs.find((t) => t.docId === docId)!;
        if (!target.live) {
          nextTabs = nextTabs.map((t) => (t.docId === docId ? { ...t, live: true } : t));
          nextTabs = applyLiveCaps(nextTabs, docId);
        }

        update.openTabs = nextTabs;
      }

      // Doc-panel open side effect. We always set docPanelOpen=true
      // here (mirroring activateTab's unconditional docPanelOpen:true
      // contract — calling activateTab opens the panel). If the pane
      // was already open this is a no-op; if it was closed we trip
      // the Sprint 41 1280px tight-viewport sidebar auto-collapse.
      //
      // Sprint 37 — extended to Moe + doc co-presence (canvas no
      // longer required) for parity with toggleDocPanel / setDocPanelOpen.
      // Sprint M3-C — a tab click is always a "look at this doc" action.
      update.activePane = "doc";
      if (!s.docPanelOpen) {
        update.docPanelOpen = true;
        const tightViewport = typeof window !== "undefined" && window.innerWidth <= 1280;
        if (tightViewport && s.moePanelOpen && !s.sidebarCollapsed) {
          update.sidebarCollapsed = true;
        }
      } else {
        update.docPanelOpen = true;
      }

      // S4 (C) — see openTab.
      return withFocusRule(s, update, "doc");
    });

    // Cross-store: mirror activateTab. Only fire switchTo when the
    // tab actually exists; if it doesn't, this action devolves to
    // "just open the pane" and we don't want to disturb the active
    // doc-store row.
    if (useWorkspaceStore.getState().openTabs.some((t) => t.docId === docId)) {
      useDocumentStore.getState().switchTo(docId);
    }
  },

  closeTab: (docId) => {
    let nextActiveDocId: string | null = null;
    let lastTabClosed = false;
    set((s) => {
      const filtered = s.openTabs.filter((t) => t.docId !== docId);
      const wasActive = useDocumentStore.getState().activeDocumentId === docId;

      if (filtered.length === 0) {
        // S4 (C) / D4 — closing the last tab leaves the DOCUMENT PANEL
        // OPEN on the new-document panel, not the bare canvas. The
        // analyst closed a document, not the way back to a new one
        // (WORKSPACE.md: "When no document is open, the document panel
        // offers three ways in"). activeDocumentId is cleared after
        // the set (see the #1 orphan-tab fix in this action's tail),
        // which is what makes DocPanel render NewDocumentPanel.
        lastTabClosed = true;
        return withFocusRule(
          s,
          {
            openTabs: filtered,
            docPanelOpen: true,
            // Sprint 18 contract: an empty panel is never full-screen.
            fullScreenEditor: false,
          },
          "doc"
        );
      }

      if (wasActive) {
        // Prefer most-recent live tab; fall back to most-recent
        // overall if nothing is live (shouldn't happen given the
        // live cap + at-least-one-live invariant, but defensive).
        const live = filtered.filter((t) => t.live);
        const pool = live.length > 0 ? live : filtered;
        const next = pool.reduce((acc, t) => (t.lastActiveAt > acc.lastActiveAt ? t : acc));
        nextActiveDocId = next.docId;
      }

      return { openTabs: filtered };
    });

    if (lastTabClosed) {
      // #1 fix (2026-06-07) — closing the LAST tab must also clear the
      // document-store's activeDocumentId. Pre-fix it kept pointing at
      // the just-closed doc, so doc-panel.tsx's store-invariant
      // guarantor (which re-synthesizes a tab for any activeDocumentId
      // that lacks one) resurrected an orphan "Untitled"/pptx tab the
      // next time the panel re-opened. Clearing it removes what the
      // guarantor would otherwise resurrect — and, since S4 (C) / D4,
      // is also what puts the new-document panel on screen.
      useDocumentStore.setState({ activeDocumentId: null });
    } else if (nextActiveDocId) {
      // Drive document-store + run the standard activate path so
      // lastActiveAt + cold-promotion stay coherent.
      useWorkspaceStore.getState().activateTab(nextActiveDocId);
    }
  },

  // S4 (B8) — drag-to-reorder. Pure list reorder: no liveness change,
  // no lastActiveAt bump, no switchTo — dropping a tab somewhere else
  // is not a request to look at it.
  moveTab: (docId, toIndex) =>
    set((s) => {
      const from = s.openTabs.findIndex((t) => t.docId === docId);
      if (from < 0) return s;
      if (!Number.isInteger(toIndex)) return s;
      if (toIndex < 0 || toIndex >= s.openTabs.length) return s;
      if (from === toIndex) return s;

      const nextTabs = [...s.openTabs];
      const [moved] = nextTabs.splice(from, 1);
      nextTabs.splice(toIndex, 0, moved!);
      return { openTabs: nextTabs };
    }),

  toggleDarkMode: () => set((s) => darkModePatch(!s.darkMode)),
  setDarkMode: (on) => set((s) => (s.darkMode === on ? s : darkModePatch(on))),
}));

/** The state patch for a dark-mode change, with its side effects on <html> and the stored preference. */
function darkModePatch(next: boolean): { darkMode: boolean } {
  if (typeof window !== "undefined") {
    document.documentElement.classList.toggle("dark", next);
    try {
      localStorage.setItem("blitz-dark-mode", next ? "1" : "0");
    } catch {
      // Storage blocked: the theme still flips for this session.
    }
  }
  return { darkMode: next };
}
