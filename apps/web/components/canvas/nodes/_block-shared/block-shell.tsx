"use client";

/**
 * Phase 2 — BlockShell (cross-block chrome wrapper).
 *
 * Spec ref: `docs/CANVAS_BLOCK_SHELL_SPEC.md` §§ 2, 3, 4, 7, 9.
 *
 * Renders the floating action panel (drag/expand/moe/delete +
 * per-type extras). Each migrated block wraps its body in this shell;
 * the shell owns ALL hover/select chrome so the body is artifact-only
 * (spec §1 pillar 3).
 *
 * The Info / context-view popover was retired post-Phase 3 (user
 * feedback: low-signal content). The popover render path, per-block
 * `contextSections` literals, and the Cmd+I keybinding are gone; the
 * surface will be re-imagined in a later sprint.
 *
 * "Expand" used to mount a fullscreen `BlockExpandModal` over the
 * canvas. Joshua's feedback: "what is the point of this. At the
 * least, I would have expected that what this would have done is to
 * bring the block into focus on the canvas". The focus slot now
 * routes to `useCanvasStore.focusBlock(blockId)` — the same pan + zoom
 * + select pipeline that ChatArtifactPreview's "reveal on canvas"
 * action uses. No modal mount. Body double-click (where opted in) and
 * Cmd+E follow the same route.
 *
 * Drag mechanics (spec §3.5): the Grip button is the canonical drag
 * handle. Drag-starts are routed via React Flow's positive-match
 * `dragHandle` selector — every node returned by `blocksToNodes` sets
 * `dragHandle: ".block-shell-drag-handle"`, and the Grip carries that
 * class. With `dragHandle` set, xyflow ONLY starts drags from elements
 * matching the selector; every other surface is non-draggable by
 * definition. Body content keeps `nodrag nopan` as a defensive
 * belt-and-braces (and `nopan` is load-bearing — it stops body clicks
 * from kicking off canvas pans).
 *
 * Perf entanglement (spec §9): BlockShell subscribes to a single block
 * by id via a memoized selector (`useBlock(id)`); the block body
 * reads the same data through render-prop / shell context, so a
 * keystroke in one block re-renders only that block. This is the
 * single fix Phase 2 is asked to land alongside the migration.
 *
 * Imperative open paths (expand) are exposed via the shell context
 * AND the canvas-level keyboard handlers (spec §7) via a tiny
 * module-scoped event-bus pattern keyed on block id. This keeps the
 * canvas-area handler stateless (it just dispatches
 * `expand`/`moe`/`lock` actions for the currently-selected block id
 * and the matching shell handles them).
 */

import { OwnBlockMark } from "@/components/collab/own-block-mark";
import { useSharedStore } from "@/lib/collab/shared";
import {
  createContext,
  forwardRef,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  Grip,
  LocateFixed,
  ListMinus,
  ListPlus,
  Trash2,
  Pencil,
  RotateCw,
  GitBranch,
  Copy,
} from "lucide-react";
import { MoeIcon } from "@/components/icons/moe-icon";
import { NodeResizer, type ResizeParams } from "@xyflow/react";
import { toast } from "@simplesurface/ui";
import { blockMadeByMoe, buildBlockContext } from "@simplesurface/shared";
import { canvasAskPrompt, canvasQuoteText } from "@/lib/canvas-moe-quote";
import type { CanvasBlock } from "@simplesurface/shared";
import { useCanvasStore } from "@/lib/canvas-store";
import { RESIZE_POLICY } from "@/lib/canvas-resize-policy";
import { takeCanvasSnapshot } from "@/lib/use-canvas-history";
import { useDeleteBlocks } from "@/lib/use-delete-blocks";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { drawsMoeHeader } from "@/components/canvas/blocks/ai-provenance-shell";
import {
  blockToClipboard,
  blocksToClipboard,
  writeClipboard,
  writeImageBlobToClipboard,
} from "@/lib/block-clipboard";
import { API_URL } from "@/lib/api";
import { getBlockSignedUrl } from "@/lib/canvas-sync";

// ── Slot taxonomy (spec §2.2) ────────────────────────────────────────

/** K4 — on someone else's shared block, every slot that would change it or ask Moe about changing it. */
const FOREIGN_HIDDEN: FloatingPanelSlot[] = [
  "moe",
  "delete",
  "edit",
  "regenerate",
  "fork",
  "summarize",
  "expandText",
];

export type FloatingPanelSlot =
  | "drag"
  | "expand"
  | "moe"
  | "copy"
  | "delete"
  | "edit"
  | "regenerate"
  | "fork"
  | "summarize"
  | "expandText";

// 2026-05-15 — Copy is now a universal slot. The legacy retirement
// comment in this file (block-shell.tsx:846-851) noted "today the
// panel doesn't host Copy; that retired with BlockFrame's Copy
// button — Cmd/Ctrl+C on canvas-area still works." That left the
// orphan `copyBlockToClipboard` helper as the only path, behind a
// keyboard shortcut analysts couldn't discover. Restoring Copy as
// a universal slot puts the affordance on every block type (text,
// table, code, chart, image, agent-result, etc.) — parity with the
// per-message Copy button Moe chat already has.
const UNIVERSAL_SLOTS: FloatingPanelSlot[] = ["drag", "expand", "moe", "copy", "delete"];

// ── Shell event bus — for keyboard shortcuts (spec §7) ──────────────
//
// The canvas-area keyboard handler doesn't own block state; it only
// knows which block id is selected. To route Cmd+E / Cmd+M / Cmd+L
// into the right shell instance, each shell subscribes to a per-id
// event bus on mount. The handler dispatches by id; the shell matches
// and acts. No React context tree-walk required.

type ShellAction = "expand" | "moe" | "lock" | "edit";
type ShellHandler = (action: ShellAction) => boolean;

const shellHandlers = new Map<string, ShellHandler>();

/**
 * Dispatch a shell action for a given block id (used by canvas-area
 * keyboard shortcuts). Returns true if a shell instance is mounted
 * AND the action ran; false if no shell exists for `blockId`, or the
 * shell did not handle the action (e.g. `edit` on a block that
 * doesn't expose an edit handler).
 */
export function dispatchShellAction(blockId: string, action: ShellAction): boolean {
  const handler = shellHandlers.get(blockId);
  if (!handler) return false;
  return handler(action);
}

// ── Shell context — body reads block data through this ──────────────

export interface BlockShellContextValue {
  block: CanvasBlock | null;
  blockId: string;
  selected: boolean;
  locked: boolean;
  /** Trigger Send-to-Moe. Useful for slash-command paths inside the body. */
  sendToMoe: () => void;
}

const BlockShellContext = createContext<BlockShellContextValue | null>(null);

export function useBlockShell(): BlockShellContextValue {
  const ctx = useContext(BlockShellContext);
  if (!ctx) {
    throw new Error(
      "useBlockShell must be called inside a <BlockShell>. " +
        "Block bodies should be wrapped in BlockShell before reading shell context."
    );
  }
  return ctx;
}

// ── Per-id memoized block selector (spec §9 fix) ────────────────────
//
// Returns the block matching `blockId` from the canvas store. This is
// the SINGLE store subscription per block tree — the body reads via
// shell context, not via the store directly. Net effect: a keystroke
// in one block re-renders one block.

export function useBlock(blockId: string): CanvasBlock | null {
  return useCanvasStore(
    useCallback((s) => s.blocks.find((b) => b.id === blockId) ?? null, [blockId])
  );
}

// ── Resize-policy registry (spec §2.4) ──────────────────────────────

// The resize matrix lives in lib/canvas-resize-policy.ts; canvas-sync sizes nodes from the same table.

// ── Resize cue — corner affordance (spec E-1 / Sprint M3-B B4) ──────
//
// Sprint 3 (E-1) gave only the bottom-right corner an amber dashed-hatch
// cue and left the other three corners as neutral white dots — the same
// dots NodeResizer already draws at every corner via `handleStyle`
// below. That inconsistency (one corner visually says "resizable here",
// the other three don't) is exactly what audit finding C-81 flagged.
// Mirroring the same cue to all four corners — instead of, say, coloring
// the handle dots amber — keeps the original E-1 rationale intact (a
// neutral dot doesn't fight an amber hatch sitting directly underneath
// it) while making the affordance consistent everywhere.
type ResizeCueCorner = "tl" | "tr" | "bl" | "br";

const RESIZE_CUE_EDGE_STYLE: Record<ResizeCueCorner, CSSProperties> = {
  tl: {
    top: -1,
    left: -1,
    borderTop: "2px solid var(--color-accent-amber)",
    borderLeft: "2px solid var(--color-accent-amber)",
    borderTopLeftRadius: 4,
  },
  tr: {
    top: -1,
    right: -1,
    borderTop: "2px solid var(--color-accent-amber)",
    borderRight: "2px solid var(--color-accent-amber)",
    borderTopRightRadius: 4,
  },
  bl: {
    bottom: -1,
    left: -1,
    borderBottom: "2px solid var(--color-accent-amber)",
    borderLeft: "2px solid var(--color-accent-amber)",
    borderBottomLeftRadius: 4,
  },
  br: {
    bottom: -1,
    right: -1,
    borderBottom: "2px solid var(--color-accent-amber)",
    borderRight: "2px solid var(--color-accent-amber)",
    borderBottomRightRadius: 4,
  },
};

// `block-shell-resize-cue` (no suffix) is the pre-existing bottom-right
// testid — kept stable so the existing "shows a visible resize cue"
// test doesn't need to know about the other three corners.
function ResizeCue({ corner, visible }: { corner: ResizeCueCorner; visible: boolean }) {
  return (
    <div
      aria-hidden
      data-testid={corner === "br" ? "block-shell-resize-cue" : `block-shell-resize-cue-${corner}`}
      style={{
        position: "absolute",
        width: 18,
        height: 18,
        opacity: visible ? 1 : 0,
        pointerEvents: "none",
        zIndex: 11,
        background:
          "repeating-linear-gradient(135deg, transparent 0 4px, var(--color-accent-amber-dark) 4px 5px, transparent 5px 8px)",
        transition: "opacity 120ms ease-out",
        ...RESIZE_CUE_EDGE_STYLE[corner],
      }}
    />
  );
}

interface ImageBlockBytesRef {
  source?: string;
  imageId?: string;
  gcsPath?: string;
}

/**
 * Resolve the bytes Response for an image block, picking the right
 * transport by `source`:
 *   - user-upload / moe-generated → the authed `/api/images/:id`
 *     proxy (needs a Clerk Bearer), which sidesteps signed-URL expiry.
 *   - pdf-extract (default) → the transient GCS signed URL threaded
 *     onto the node at render time (undefined until the block renders).
 *
 * Returns null when no transport is available (pdf-extract block with
 * no signed URL yet) or the fetch is non-OK. Used by copy-to-clipboard
 * (native image bytes).
 */
async function resolveImageBlockResponse(
  blockData: ImageBlockBytesRef,
  signedUrl: string | undefined
): Promise<Response | null> {
  const source = blockData.source ?? "pdf-extract";
  if (source !== "pdf-extract" && blockData.imageId) {
    // Authed proxy path — needs Bearer.
    const clerk = (
      window as unknown as {
        Clerk?: { session?: { getToken: () => Promise<string | null> } };
      }
    ).Clerk;
    const token = clerk?.session ? await clerk.session.getToken() : null;
    return fetch(`${API_URL}/api/images/${blockData.imageId}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
  }
  if (signedUrl) return fetch(signedUrl);
  return null;
}

// ── Floating panel (spec §3) ────────────────────────────────────────

interface FloatingPanelProps {
  slots: FloatingPanelSlot[];
  hiddenSlots: Set<FloatingPanelSlot>;
  visible: boolean;
  locked: boolean;
  onExpand: () => void;
  onMoe: () => void;
  onSummarize?: () => void;
  onExpandText?: () => void;
  onCopy: () => void;
  onDelete: () => void;
  onEdit?: () => void;
  /** What the `edit` slot does, in its tooltip (default "Edit block"). */
  editLabel?: string;
  onRegenerate?: () => void;
  onFork?: () => void;
}

const FloatingPanel = forwardRef<HTMLDivElement, FloatingPanelProps>(function FloatingPanel(
  {
    slots,
    hiddenSlots,
    visible,
    locked,
    onExpand,
    onMoe,
    onSummarize,
    onExpandText,
    onCopy,
    onDelete,
    onEdit,
    editLabel,
    onRegenerate,
    onFork,
  },
  ref
) {
  // Spec §3.2 — match the canvas zoom-controls pill exactly. The pill
  // is paper-white / parchment border / shadow-elevation-1 / h-7 /
  // rounded-md. We mirror the variables here so a token bump moves
  // both surfaces together.
  return (
    <div
      ref={ref}
      data-testid="block-shell-floating-panel"
      data-visible={visible || undefined}
      // `nopan` only — `nodrag` was dropped here. React Flow now matches
      // drag-starts positively via the node's `dragHandle` selector
      // (`.block-shell-drag-handle`), so the legacy `nodrag` ancestor was
      // both unnecessary and harmful: it aborted drags on the Grip button
      // (which lives inside this panel) via xyflow's ancestor-walk.
      className="nopan"
      style={{
        position: "absolute",
        top: -36,
        left: "50%",
        transform: "translateX(-50%)",
        height: 28,
        display: "flex",
        alignItems: "center",
        gap: 2,
        padding: "0 6px",
        background: "var(--color-paper-white)",
        border: "1px solid var(--color-block-border)",
        borderRadius: 6,
        boxShadow: "var(--shadow-elevation-1, 0 1px 2px rgba(0,0,0,0.08))",
        opacity: visible ? 1 : 0,
        pointerEvents: visible ? "auto" : "none",
        transition: "opacity 120ms ease-out",
        zIndex: 10,
        whiteSpace: "nowrap",
      }}
    >
      {slots.map((slot, i) => {
        if (hiddenSlots.has(slot)) return null;
        // Add a 1px separator between the universal block and per-type
        // extras (spec §3.2 "1px wide separator, h-4, bg-paper-parchment,
        // 4px margins"). Detect by checking if THIS slot is the first
        // non-universal one in the array.
        const isFirstExtra = !UNIVERSAL_SLOTS.includes(slot) && i > 0;
        return (
          <span key={slot} style={{ display: "inline-flex", alignItems: "center" }}>
            {isFirstExtra && (
              <span
                aria-hidden
                style={{
                  width: 1,
                  height: 16,
                  background: "var(--color-block-border)",
                  margin: "0 4px",
                }}
              />
            )}
            {renderSlot(slot, {
              locked,
              onExpand,
              onMoe,
              onSummarize,
              onExpandText,
              onCopy,
              onDelete,
              onEdit,
              editLabel,
              onRegenerate,
              onFork,
            })}
          </span>
        );
      })}
    </div>
  );
});

function renderSlot(
  slot: FloatingPanelSlot,
  handlers: {
    locked: boolean;
    onExpand: () => void;
    onMoe: () => void;
    onSummarize?: () => void;
    onExpandText?: () => void;
    onCopy: () => void;
    onDelete: () => void;
    onEdit?: () => void;
    editLabel?: string;
    onRegenerate?: () => void;
    onFork?: () => void;
  }
): ReactNode {
  const {
    locked,
    onExpand,
    onMoe,
    onSummarize,
    onExpandText,
    onCopy,
    onDelete,
    onEdit,
    editLabel,
    onRegenerate,
    onFork,
  } = handlers;
  // Disabled state when locked + slot mutates the artifact.
  const disabledByLock = locked && (slot === "edit" || slot === "regenerate" || slot === "delete");

  switch (slot) {
    case "drag":
      return (
        <SlotButton
          key="drag"
          testId="block-shell-slot-drag"
          label="Drag block"
          // The Grip is the canvas-level drag handle. The node's
          // `dragHandle: ".block-shell-drag-handle"` selector tells
          // xyflow to start drags from this button — no pointer-down
          // handler needed here.
          asDragHandle
        >
          <Grip size={14} />
        </SlotButton>
      );
    case "expand":
      return (
        <SlotButton
          key="expand"
          testId="block-shell-slot-expand"
          label="Focus on canvas"
          onClick={onExpand}
        >
          <LocateFixed size={14} />
        </SlotButton>
      );
    case "moe":
      return (
        <SlotButton
          key="moe"
          testId="block-shell-slot-moe"
          label="Ask Moe"
          onClick={onMoe}
          variant="accent"
        >
          <MoeIcon size={14} />
        </SlotButton>
      );
    case "summarize":
      return (
        <SlotButton
          key="summarize"
          testId="block-shell-slot-summarize"
          label="Summarize"
          onClick={onSummarize}
        >
          <ListMinus size={14} />
        </SlotButton>
      );
    case "expandText":
      return (
        <SlotButton
          key="expandText"
          testId="block-shell-slot-expand-text"
          label="Expand"
          onClick={onExpandText}
        >
          <ListPlus size={14} />
        </SlotButton>
      );
    case "copy":
      // Copy works regardless of `locked` — copying doesn't mutate the
      // artifact. Toast feedback comes from copyBlockToClipboard itself
      // ("Copied <type>" on success, "Copy failed" on permission errors).
      return (
        <SlotButton key="copy" testId="block-shell-slot-copy" label="Copy block" onClick={onCopy}>
          <Copy size={14} />
        </SlotButton>
      );
    case "delete":
      return (
        <SlotButton
          key="delete"
          testId="block-shell-slot-delete"
          label="Delete block"
          onClick={onDelete}
          variant="danger"
          disabled={disabledByLock}
          lockTooltip={locked}
        >
          <Trash2 size={14} />
        </SlotButton>
      );
    case "edit":
      return onEdit ? (
        <SlotButton
          key="edit"
          testId="block-shell-slot-edit"
          label={editLabel ?? "Edit block"}
          onClick={onEdit}
          disabled={disabledByLock}
          lockTooltip={locked}
        >
          <Pencil size={14} />
        </SlotButton>
      ) : null;
    case "regenerate":
      return onRegenerate ? (
        <SlotButton
          key="regenerate"
          testId="block-shell-slot-regenerate"
          label="Regenerate"
          onClick={onRegenerate}
          disabled={disabledByLock}
          lockTooltip={locked}
        >
          <RotateCw size={14} />
        </SlotButton>
      ) : null;
    case "fork":
      return onFork ? (
        <SlotButton key="fork" testId="block-shell-slot-fork" label="Fork" onClick={onFork}>
          <GitBranch size={14} />
        </SlotButton>
      ) : null;
    default:
      return null;
  }
}

interface SlotButtonProps {
  testId: string;
  label: string;
  asDragHandle?: boolean;
  onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void;
  variant?: "default" | "accent" | "danger";
  disabled?: boolean;
  lockTooltip?: boolean;
  children: ReactNode;
}

function SlotButton({
  testId,
  label,
  asDragHandle = false,
  onClick,
  variant = "default",
  disabled = false,
  lockTooltip = false,
  children,
}: SlotButtonProps) {
  const variantColor =
    variant === "accent"
      ? "var(--color-accent-amber-dark)"
      : variant === "danger"
        ? "var(--color-semantic-error)"
        : "var(--color-ink-medium)";
  return (
    <button
      type="button"
      data-testid={testId}
      aria-label={label}
      title={disabled && lockTooltip ? "Block is locked" : label}
      disabled={disabled}
      onClick={onClick}
      // Drag mechanics: the Grip slot carries `block-shell-drag-handle`
      // — that's the selector React Flow's per-node `dragHandle` matches
      // (set in `canvas-sync.ts > blocksToNodes`). Every other slot
      // button keeps `nodrag nopan` as a defensive belt-and-braces — the
      // positive `dragHandle` selector already makes them non-draggable,
      // and `nopan` keeps clicks from kicking off canvas pans.
      className={asDragHandle ? "block-shell-drag-handle" : "nodrag nopan"}
      style={{
        width: 28,
        height: 28,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 4,
        background: "transparent",
        border: "none",
        cursor: disabled ? "not-allowed" : asDragHandle ? "grab" : "pointer",
        opacity: disabled ? 0.5 : 1,
        color: variantColor,
        padding: 0,
        transition: "background-color 120ms ease-out",
      }}
      onMouseEnter={(e) => {
        if (!disabled) {
          e.currentTarget.style.backgroundColor = "var(--color-paper-sand)";
        }
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.backgroundColor = "transparent";
      }}
    >
      {children}
    </button>
  );
}

// ── Main BlockShell component ───────────────────────────────────────

export interface BlockShellProps {
  blockId: string;
  blockType:
    | "text"
    | "note"
    | "table"
    | "image"
    | "chart"
    | "code"
    | "group"
    | "research-prompt"
    | "skill-refusal";
  selected: boolean;
  locked: boolean;
  /** Block body. Renders inside the shell. */
  children: ReactNode | ((ctx: BlockShellContextValue) => ReactNode);
  /** Per-block-type slots appended after universal ones. */
  extraSlots?: FloatingPanelSlot[];
  /** Optional override — research-prompt/skill-refusal hide certain slots. */
  hiddenSlots?: FloatingPanelSlot[];
  /** Optional Moe-prefill label override. Defaults to `<Type> block`. */
  moeLabel?: string;
  /** Optional handler for the `edit` slot (per-type semantics). */
  onEdit?: () => void;
  /** What the `edit` slot does, in its tooltip (default "Edit block"). */
  editLabel?: string;
  /** Optional handler for the `regenerate` slot. */
  onRegenerate?: () => void;
  /** Optional handler for the `fork` slot. */
  onFork?: () => void;
  /**
   * When false, double-click on the body does NOT trigger
   * focus-on-canvas. Block types whose body owns double-click for
   * edit (note, table cells, agent-result) opt out. Default: true.
   */
  doubleClickToExpand?: boolean;
}

export const BlockShell = memo(function BlockShell({
  blockId,
  blockType,
  selected,
  locked,
  children,
  extraSlots,
  hiddenSlots,
  moeLabel,
  onEdit,
  editLabel,
  onRegenerate,
  onFork,
  doubleClickToExpand = true,
}: BlockShellProps) {
  const block = useBlock(blockId);
  // K4 — someone else's shared block on my canvas: its words are theirs. Trying to change them says so, and the
  // panel offers nothing that would (copy to the clipboard and expand stay).
  const foreign = useCanvasStore((s) => s.foreignIds.includes(blockId));
  const openMoeWithContext = useWorkspaceStore((s) => s.openMoeWithContext);
  const quoteToMoe = useWorkspaceStore((s) => s.quoteToMoe);
  const updateBlock = useCanvasStore((s) => s.updateBlock);
  // Inc 8.3: the single-block trash button routes through the shared
  // delete path (snapshot for Ctrl+Z + store removal + the unified
  // "Deleted … — Undo" toast). This mutates the store directly rather
  // than via a ReactFlow node gesture, so it bypasses canvas-area's
  // onNodesChange snapshot — useDeleteBlocks owns the snapshot.
  const { deleteBlocks } = useDeleteBlocks();

  const [hovered, setHovered] = useState(false);

  // Spec §3.3 — 150ms grace period after pointer leave so the user can
  // cross the 8px gap to the floating panel without flicker.
  const hideTimerRef = useRef<number | null>(null);
  const handlePointerEnter = useCallback(() => {
    if (hideTimerRef.current) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
    setHovered(true);
  }, []);
  const handlePointerLeave = useCallback(() => {
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => {
      setHovered(false);
      hideTimerRef.current = null;
    }, 150);
  }, []);
  useEffect(() => {
    return () => {
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    };
  }, []);

  // ── Resolved slot list (spec §2.2) ────────────────────────────────
  const resolvedSlots = useMemo<FloatingPanelSlot[]>(() => {
    const slots: FloatingPanelSlot[] = [...UNIVERSAL_SLOTS, ...(extraSlots ?? [])];
    if (blockType !== "text") return slots;
    const at = slots.indexOf("moe");
    const extra: FloatingPanelSlot[] = ["summarize", "expandText"];
    if (at < 0) return [...slots, ...extra];
    return [...slots.slice(0, at + 1), ...extra, ...slots.slice(at + 1)];
  }, [extraSlots, blockType]);
  const hiddenSlotSet = useMemo(
    () => new Set<FloatingPanelSlot>([...(hiddenSlots ?? []), ...(foreign ? FOREIGN_HIDDEN : [])]),
    [hiddenSlots, foreign]
  );

  // ── Resolved Moe label ────────────────────────────────────────────
  const resolvedMoeLabel = useMemo(() => {
    if (moeLabel) return moeLabel;
    // Per-type label fallback. Block bodies can pass a richer label via
    // the prop; we only get here when they didn't.
    const data = block?.data as { title?: string; content?: string } | undefined;
    const title = data?.title;
    if (title) return `${capitalize(blockType)} — "${title}"`;
    const preview = (data?.content ?? "")
      .replace(/<[^>]*>/g, "")
      .slice(0, 28)
      .trim();
    if (preview) {
      return `${capitalize(blockType)} — "${preview}${(data?.content ?? "").length > 28 ? "…" : ""}"`;
    }
    return `${capitalize(blockType)} block`;
  }, [moeLabel, blockType, block]);

  // ── Action handlers ────────────────────────────────────────────────
  const handleSendToMoe = useCallback(async () => {
    if (!block) {
      openMoeWithContext({ source: "block", blockId, label: resolvedMoeLabel });
      return;
    }
    const data = block.data as {
      sessionId?: string;
      sourceMessageSequenceNum?: number;
      source?: string;
      imageId?: string;
      gcsPath?: string;
      alt?: string;
    };
    const navHint =
      typeof data.sessionId === "string" && typeof data.sourceMessageSequenceNum === "number"
        ? { runId: data.sessionId, sequenceNum: data.sourceMessageSequenceNum }
        : undefined;

    const ctx = buildBlockContext(block);
    const quote = canvasQuoteText(ctx.text);
    openMoeWithContext({ source: "block", blockId, label: resolvedMoeLabel }, undefined, navHint);
    if (quote) quoteToMoe({ text: quote });

    // Live, 17 Nov — the picture of an image block is read by the server (routes/moe/canvas-block-images.ts) for every
    // way of asking, so it is no longer fetched and attached here: one reading, charged once.
  }, [block, blockId, openMoeWithContext, quoteToMoe, resolvedMoeLabel]);

  const askWithQuote = useCallback(
    (prompt: string) => {
      if (!block) return;
      const quote = canvasQuoteText(buildBlockContext(block).text);
      openMoeWithContext({ source: "block", blockId, label: resolvedMoeLabel }, prompt);
      if (quote) quoteToMoe({ text: quote });
    },
    [block, blockId, openMoeWithContext, quoteToMoe, resolvedMoeLabel]
  );

  const handleDelete = useCallback(() => {
    if (locked) return;
    const preview =
      block && typeof (block.data as { content?: string }).content === "string"
        ? (block.data as { content: string }).content.slice(0, 32).trim()
        : undefined;
    const label = preview ? `"${preview}${preview.length >= 32 ? "…" : ""}"` : undefined;
    deleteBlocks([blockId], { label });
  }, [block, blockId, locked, deleteBlocks]);

  // Bring the block into focus on the canvas — pan + zoom + select via
  // the shared `focusBlock` pipeline (same path ChatArtifactPreview
  // uses for "reveal on canvas"). Replaces the pre-Sprint 39E
  // fullscreen modal which was the wrong response to "expand" on a
  // canvas object.
  const handleExpand = useCallback(() => {
    if (blockType === "research-prompt" || blockType === "skill-refusal") return;
    useCanvasStore.getState().focusBlock(blockId);
  }, [blockId, blockType]);

  const handleToggleLock = useCallback(() => {
    // Read the live store record (not the React-snapshot `block`)
    // so back-to-back dispatches (Cmd+L twice quickly, or the test's
    // sync double-toggle) flip the flag correctly instead of seeing
    // a stale snapshot. The React subscription keeps the body up to
    // date for rendering; the toggle just wants the latest write.
    const live = useCanvasStore.getState().blocks.find((b) => b.id === blockId);
    if (!live) return;
    updateBlock(blockId, { locked: !live.locked });
    toast(live.locked ? "Block unlocked" : "Block locked");
  }, [blockId, updateBlock]);

  // ── Keyboard-shortcut bus subscription ────────────────────────────
  useEffect(() => {
    const handler: ShellHandler = (action) => {
      if (action === "expand") {
        if (blockType === "research-prompt" || blockType === "skill-refusal") return false;
        handleExpand();
        return true;
      }
      if (action === "moe") {
        void handleSendToMoe();
        return true;
      }
      if (action === "lock") {
        handleToggleLock();
        return true;
      }
      if (action === "edit") {
        if (!onEdit) return false;
        onEdit();
        return true;
      }
      return false;
    };
    shellHandlers.set(blockId, handler);
    return () => {
      shellHandlers.delete(blockId);
    };
  }, [blockId, blockType, handleExpand, handleSendToMoe, handleToggleLock, onEdit]);

  // ── Body double-click → focus-on-canvas (spec §6.1 retired) ──────
  // Blocks that own double-click for edit (text/table) pass
  // `doubleClickToExpand={false}` so we don't fight them.
  const handleBodyDoubleClick = useCallback(() => {
    if (foreign) {
      useSharedStore.getState().setRefused(blockId);
      return;
    }
    if (!doubleClickToExpand) return;
    if (blockType === "research-prompt" || blockType === "skill-refusal") return;
    useCanvasStore.getState().focusBlock(blockId);
  }, [doubleClickToExpand, blockType, blockId, foreign]);

  // ── Shell context value ───────────────────────────────────────────
  const shellCtx = useMemo<BlockShellContextValue>(
    () => ({
      block,
      blockId,
      selected,
      locked,
      sendToMoe: () => void handleSendToMoe(),
    }),
    [block, blockId, selected, locked, handleSendToMoe]
  );

  const panelVisible = hovered || selected;

  // Phase 3 — NodeResizer is hoisted into the shell (single point of
  // resize policy across the suite). Mounts only when (a) the block
  // type opts in via RESIZE_POLICY, (b) the block is not locked, and
  // (c) the block is selected (React Flow default). The resize-end
  // handler writes the new x/y/w/h back to the canvas store; React Flow
  // tracks the live size during drag.
  const resizePolicy = RESIZE_POLICY[blockType];
  const updateBlockSize = useCanvasStore((s) => s.updateBlock);
  const handleResizeStart = useCallback(() => {
    takeCanvasSnapshot();
  }, []);
  const handleResizeEnd = useCallback(
    (_event: unknown, params: ResizeParams) => {
      updateBlockSize(blockId, {
        x: Math.round(params.x),
        y: Math.round(params.y),
        width: Math.round(params.width),
        height: Math.round(params.height),
      });
    },
    [blockId, updateBlockSize]
  );
  const resizable = resizePolicy !== false && !locked;

  return (
    <BlockShellContext.Provider value={shellCtx}>
      {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions -- The shell root is a structural wrapper; the interactive children inside (buttons, prose, table cells) carry their own roles + keyboard handlers. onDoubleClick is the expand fallback per spec §6.1 — keyboard equivalent is Cmd/Ctrl+E wired at the canvas-area level. */}
      <div
        data-testid="block-shell"
        data-block-id={blockId}
        data-block-type={blockType}
        data-selected={selected || undefined}
        data-locked={locked || undefined}
        data-hovered={hovered || undefined}
        data-resizable={resizable || undefined}
        className="group/block relative"
        onPointerEnter={handlePointerEnter}
        onPointerLeave={handlePointerLeave}
        onDoubleClick={handleBodyDoubleClick}
        // Fills the node: a resizable block's node carries its stored size (canvas-sync), and an
        // unsized node is auto height, so 100% resolves to the content.
        style={{ position: "relative", width: "100%", height: "100%" }}
      >
        {resizable && resizePolicy && (
          <NodeResizer
            isVisible={panelVisible}
            minWidth={resizePolicy.minWidth}
            minHeight={resizePolicy.minHeight}
            onResizeStart={handleResizeStart}
            onResizeEnd={handleResizeEnd}
            lineStyle={{
              borderColor: "var(--color-accent-amber)",
              borderWidth: 1.5,
              zIndex: 12,
            }}
            // Sprint 3 (E-1) — corner-drag handles previously rendered
            // React Flow's tiny default squares (no custom style at
            // all pre-E-1) while the Grip side-drag affordance had its
            // own bespoke look. handleClassName carries the Grip's
            // shape/hover language (reactflow-overrides.css); the
            // inline handleStyle below keeps the ink-medium/paper-white
            // color pairing (matching Grip's resting color + the
            // panel's paper-white surface) instead of the previous
            // amber squares, which visually competed with the amber
            // dashed resize cue now rendered at all four corners (see
            // `ResizeCue` above — Sprint M3-B B4 extended it from just
            // bottom-right). CSS-only — no resize behavior change.
            handleClassName="block-shell-resize-handle"
            handleStyle={{
              width: 10,
              height: 10,
              background: "var(--color-paper-white)",
              border: "1.5px solid var(--color-ink-medium)",
              zIndex: 13,
            }}
          />
        )}
        <FloatingPanel
          slots={resolvedSlots}
          hiddenSlots={hiddenSlotSet}
          visible={panelVisible}
          locked={locked}
          onExpand={handleExpand}
          onMoe={() => void handleSendToMoe()}
          onSummarize={() => askWithQuote(canvasAskPrompt("summarize"))}
          onExpandText={() => askWithQuote(canvasAskPrompt("expand"))}
          // 2026-05-15 — Copy wired into the floating panel as a
          // universal slot. The body fires `copyBlockToClipboard`
          // which routes through the same blockToClipboard + writeClipboard
          // path that Ctrl/Cmd+C uses on canvas-area, so keyboard and
          // mouse paths converge on one implementation. Toast feedback
          // is emitted from inside the helper.
          onCopy={() => void copyBlockToClipboard(block)}
          onDelete={handleDelete}
          onEdit={onEdit}
          editLabel={editLabel}
          onRegenerate={onRegenerate}
          onFork={onFork}
        />
        {typeof children === "function" ? children(shellCtx) : children}
        {/* C2 — a block Moe made says so: a small chip on its top edge, unless its header already says "Moe". */}
        {block && blockMadeByMoe(block) && !drawsMoeHeader(block) ? (
          <span
            data-testid="block-moe-chip"
            aria-label="Made by Moe"
            className="pointer-events-none absolute -top-2 left-2 z-[11] rounded-sm border border-accent-amber/40 bg-paper-white px-1 text-[10px] font-medium leading-4 text-accent-amber-dark"
          >
            Moe
          </span>
        ) : null}
        {/* K1 — collaboration (switch on, more than one person): who made it, Only you / Shared, its notes. */}
        <OwnBlockMark blockId={blockId} />
        {/* C3 — Moe's answer to an ask from the canvas lands as a draft: Keep, Edit or Discard. */}
        {block?.ask?.draft ? (
          <DraftBar
            onKeep={() => updateBlock(blockId, { ask: { by: block.ask!.by } })}
            onEdit={onEdit ?? (() => useCanvasStore.getState().focusBlock(blockId))}
            onDiscard={() => deleteBlocks([blockId], { label: "Moe's draft" })}
          />
        ) : null}
        {resizable && (
          <>
            <ResizeCue corner="tl" visible={panelVisible} />
            <ResizeCue corner="tr" visible={panelVisible} />
            <ResizeCue corner="bl" visible={panelVisible} />
            <ResizeCue corner="br" visible={panelVisible} />
          </>
        )}
      </div>
    </BlockShellContext.Provider>
  );
});

/** The draft's line under the block, and its dashed outline. */
function DraftBar({
  onKeep,
  onEdit,
  onDiscard,
}: {
  onKeep: () => void;
  onEdit: () => void;
  onDiscard: () => void;
}) {
  const button =
    "rounded-sm px-1.5 py-0.5 font-medium text-ink-dark hover:bg-paper-parchment focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent-amber";
  return (
    <>
      <span
        aria-hidden
        className="pointer-events-none absolute -inset-1 z-[10] rounded-md border-[1.5px] border-dashed border-accent-amber/70"
      />
      <div
        data-testid="block-draft-bar"
        role="group"
        aria-label="Moe's draft"
        className="nodrag nopan absolute left-0 top-full z-[11] mt-1.5 flex items-center gap-1 rounded-md border border-paper-parchment bg-paper-white px-1.5 py-0.5 text-[11.5px] text-ink-medium shadow-sm"
      >
        <span className="pr-1">Draft</span>
        <button type="button" className={button} data-testid="block-draft-keep" onClick={onKeep}>
          Keep
        </button>
        <button type="button" className={button} data-testid="block-draft-edit" onClick={onEdit}>
          Edit
        </button>
        <button
          type="button"
          className={button}
          data-testid="block-draft-discard"
          onClick={onDiscard}
        >
          Discard
        </button>
      </div>
    </>
  );
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// ── Copy-to-clipboard helper (re-exported for blocks that need it) ──
//
// Three call sites converge here:
//   1. The floating panel's "copy" slot (block-shell.tsx, restored
//      2026-05-15 as a universal slot alongside drag/expand/moe/delete).
//   2. The right-click context menu's "Copy to clipboard" entry
//      (block-context-menu.tsx, restored same day).
//   3. The canvas-area Cmd/Ctrl+C keyboard shortcut (kept as the
//      power-user path; works on single block selection).
//
// All three route through the same blockToClipboard + writeClipboard
// pipeline so feedback (toast text, error handling, payload shape) is
// identical regardless of how the analyst triggered the copy.
export async function copyBlockToClipboard(block: CanvasBlock | null): Promise<void> {
  if (!block) return;
  // Image blocks have no synchronous clipboard representation — their
  // pixels live behind a GCS reference. Route them through the async
  // image path (fetch bytes → PNG → ClipboardItem) instead of the
  // text/HTML serializer, which returns `unsupported` for images.
  if (block.data.type === "image") {
    await copyImageBlockToClipboard(block);
    return;
  }
  const workspaceId = useCanvasStore.getState().workspaceId ?? undefined;
  const result = await blockToClipboard(block, { workspaceId });
  if (result.kind === "unsupported") {
    toast("This block type can't be copied to the clipboard");
    return;
  }
  if (result.kind === "skip") {
    toast(result.toast);
    return;
  }
  try {
    await writeClipboard(result.payload);
    toast(`Copied ${result.payload.description}`);
  } catch {
    toast("Copy failed — clipboard permissions may be blocked");
  }
}

/**
 * Copy several blocks at once, in board reading order, as one clipboard
 * item. Images copy one at a time, so they are left out (with a note).
 */
export async function copyBlocksToClipboard(blocks: CanvasBlock[]): Promise<void> {
  if (blocks.length === 0) return;
  const state = useCanvasStore.getState();
  const result = await blocksToClipboard(blocks, {
    workspaceId: state.workspaceId ?? undefined,
    allBlocks: state.blocks,
  });
  if (result.kind === "none") {
    toast(
      result.skippedImages > 0
        ? "Images copy one at a time"
        : "These blocks can't be copied to the clipboard"
    );
    return;
  }
  try {
    await writeClipboard(result.payload);
    toast(
      result.skippedImages > 0
        ? `Copied ${result.copied} ${result.copied === 1 ? "block" : "blocks"} (images copy one at a time)`
        : `Copied ${result.copied} ${result.copied === 1 ? "block" : "blocks"}`
    );
  } catch {
    toast("Copy failed — clipboard permissions may be blocked");
  }
}

/**
 * Copy an image block's pixels to the OS clipboard as a native image.
 *
 * Fetches the bytes (authed proxy or signed URL, via
 * resolveImageBlockResponse), then hands the Blob to
 * writeImageBlobToClipboard (which transcodes to PNG and writes a
 * ClipboardItem) so the analyst can paste the figure straight into
 * Word / Slides / Slack.
 *
 * pdf-extract blocks render via a transient signed URL held only in the
 * canvas-sync cache; if it isn't there yet (block never rendered, or the
 * 1h URL expired) we can't fetch the bytes — surface a clear nudge
 * rather than a silent failure. user-upload / moe-generated blocks go
 * through the proxy and have no such constraint.
 */
async function copyImageBlockToClipboard(block: CanvasBlock): Promise<void> {
  const data = block.data;
  if (data.type !== "image") return;
  const signedUrl = getBlockSignedUrl(block.id);
  const source = data.source ?? "pdf-extract";
  if (source === "pdf-extract" && !signedUrl) {
    toast("Open the image first, then copy");
    return;
  }
  let response: Response | null;
  try {
    response = await resolveImageBlockResponse(data, signedUrl);
  } catch {
    response = null;
  }
  if (!response || !response.ok) {
    toast("Couldn't load the image to copy");
    return;
  }
  try {
    const blob = await response.blob();
    await writeImageBlobToClipboard(blob);
    toast("Copied image");
  } catch {
    toast("Copy failed — clipboard permissions may be blocked");
  }
}
