"use client";

/**
 * Sprint 35 Phase A — MoePanel: docked flex-sibling chrome for Moe.
 *
 * Pre-35: MoePrompt rendered as a position:fixed w-[380px] floating
 * dialog inside canvas-area, dragged into place by the user via a
 * localStorage-backed dock state. That made Moe feel detached from
 * the workspace shell — for a central feature, "floats and gets in
 * the way" was the wrong shape. The dock state, drag handle,
 * z-index 40 stacking, and bounds-clamp math all retire with this
 * sprint.
 *
 * 35A docks Moe as a left-anchored flex sibling between AppSidebar
 * and the canvas/doc inner column (workspace page mounts the panel
 * at the same level as the canvas+doc wrapper). Width persists via
 * `moePanelWidth` (localStorage key "blitz:moe-panel-width-v1",
 * clamped [320, 0.5 * viewport]). When `moePanelOpen` is false this
 * component renders nothing — zero footprint, no width, no chrome —
 * so the canvas/doc row reclaims the space without an empty-flex
 * sliver. The floating palette's Moe button (canvas-area) is the
 * only entry point in the closed state.
 *
 * Sprint 35 Phase B — tab strip subsumes the LLMOps slide-over.
 * The right-side LLMOps slide-over (Sprint 16.10-D) retired with
 * Phase B; its Skills directory + Recent runs + Persona editor
 * now live as a top-level tab inside this panel alongside Chat,
 * History (sessions list), and Spend (workspace cost summary).
 * The active tab persists in `moePanelTab` so other surfaces
 * (sidebar Skills trigger, Ctrl+K palette deep-links) can deep-
 * link to a specific tab when opening Moe.
 *
 * Sprint 36 — collapse from 6 tabs to 3 (Chat | Studio | History).
 * Settings / Skills / Spend fold into a secondary section nav
 * INSIDE the Studio tab (see moe-panel-studio-tab.tsx). The
 * top-level strip stays tight; deep-linking to BYOK keys or the
 * legacy LLMOps Skills surface goes through Studio + a section
 * argument now. See lib/workspace-store.ts +
 * docs/MOE_CONTAINER_STRATEGY.md for the full rationale.
 */

import { useEffect, useRef, useState } from "react";
import { Paperclip, Plus, Send } from "lucide-react";
import { MoeIcon } from "@/components/icons/moe-icon";
import { ResizeHandle } from "@/components/ui/resize-handle";
import { CloseButton } from "@/components/ui/close-button";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useSessionsStore } from "@/lib/sessions-store";
import { MoePrompt as MoePromptLazy } from "./moe-prompt-lazy";
import { ErrorBoundary } from "@/components/shell/error-boundary";
import { MoeOpeningLine } from "./moe-welcome";
import { SessionsPanel } from "./sessions-panel";
import { MoeChatTabs } from "./moe-chat-tabs";
import { useMoeChatTabs } from "@/lib/moe-chat-tabs";
import { useMoeRowLayout } from "@/lib/use-companion-pane-layout";
// History tab's "Skill runs" sub-view mounts the LLMOps panel (recent

// Sprint 37 — when Moe + doc + canvas coexist on roomy viewports, cap
// Moe's effective width so the doc reading pane gets the larger share.
// The default user resize lives in moePanelWidth (clamped 320..0.7vw);
// this is a render-time CEILING applied only in the co-presence case,
// so dragging Moe wider still works in the canvas-only + doc-only
// configurations.
const MOE_COPRESENCE_MAX_WIDTH = 420;
const ROOMY_VIEWPORT_BREAKPOINT = 1440;
const DEMO_MOE_WIDTH = 368; // 320px minimum + 15%.

interface MoePanelProps {
  workspaceId: string;
  workspaceName: string;
  demoMode?: boolean;
  onDemoGate?: () => void;
  demoOpen?: boolean;
  onDemoClose?: () => void;
}

/**
 * Sprint 35 Phase B — static tab strip mirroring DocTabs's visual
 * register (h-9, cream→white active lift, mustard underline). We
 * deliberately don't share a component with DocTabs: that file's
 * tabs are dynamic (per-doc tab list keyed by docId, with cold/live
 * states + close affordance), while these are a fixed strip.
 * Sharing would mean carrying DocTabs's complexity into a much
 * simpler use case. The tailwind classes match exactly so visually
 * the two strips read as the same family.
 *
 * Sprint 36 — narrowed from 6 tabs to 3. The pre-36 strip was
 * Chat | Studio | History | Settings | Skills | Spend; that was
 * the user-flagged "too flat" IA. The new strip carries only the
 * three top-level concerns. Inside Studio, a secondary h-9 strip
 * (MoePanelStudioTab) drives the My Experts / Library / Keys &
 * spend / Skills sections that used to sit here as peers.
 */
const MOE_TABS: ReadonlyArray<{
  id: "chat" | "history";
  label: string;
}> = [
  // Studio is paused (launch B-1, 22 Oct 2026): no tab, and a link or palette entry that still asks for it lands on
  // Chat. Its code is deleted in a later batch (plan D-9).
  { id: "chat", label: "Chat" },
  { id: "history", label: "History" },
];

export function MoePanel({
  workspaceId,
  workspaceName,
  demoMode = false,
  onDemoGate,
  demoOpen,
  onDemoClose,
}: MoePanelProps) {
  const moePanelOpen = useWorkspaceStore((s) => s.moePanelOpen);
  const moePanelWidth = useWorkspaceStore((s) => s.moePanelWidth);
  const setMoePanelWidth = useWorkspaceStore((s) => s.setMoePanelWidth);
  const storedMoePanelTab = useWorkspaceStore((s) => s.moePanelTab);
  // Studio is paused: an old link (?moe=studio), a palette entry or a saved tab that asks for it shows Chat.
  const moePanelTab = storedMoePanelTab === "studio" ? "chat" : storedMoePanelTab;
  const setMoePanelTab = useWorkspaceStore((s) => s.setMoePanelTab);
  // Sprint 38.1 — panel-level close handler. Pre-fix the close X
  // lived only inside MoeRibbon (mounted by MoePrompt under the
  // Chat tab); switching to Studio or History hid the only close
  // affordance, leaving "AppSidebar Moe toggle" as the analyst's
  // sole escape hatch. Lifting the close to the panel chrome means
  // every tab has the same wayfinding contract.
  const toggleMoePanel = useWorkspaceStore((s) => s.toggleMoePanel);
  // Sprint 37 — read doc/canvas visibility so the co-presence width
  // ceiling can engage when all three panes are showing.
  const docPanelOpen = useWorkspaceStore((s) => s.docPanelOpen);
  const canvasVisible = useWorkspaceStore((s) => s.canvasVisible);
  // S4 (D16) — full-screen on the active tab is document-only: header,
  // sidebar and Moe all step out of the row. See the `isOpen` note below.
  const fullScreenEditor = useWorkspaceStore((s) => s.fullScreenEditor);

  // Mirror DocPanel's drag pattern: live-feedback width during drag,
  // commit to the store on pointerup. Local state clears once the
  // store has the final value so subsequent renders read from store.
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  // S4 (C) — a companion pane (Source reader / simple.data) seated as a
  // column is part of the row. Moe YIELDS to it: while one is seated,
  // Moe displays at most `row − 480 − companionMinimum`. The stored
  // width is untouched and comes back when the companion closes.
  //
  // This comes from the same call that decides whether the companion is
  // seated at all, so the two cannot disagree — which is exactly how a
  // 683px Moe once ended up beside a 229px reader.
  const moeRow = useMoeRowLayout(dragWidth);

  // Sprint 37 — track viewport width so the co-presence cap re-evaluates
  // on resize. We only care about the >=1440 breakpoint crossing; cheap
  // resize listener with a single boolean output.
  const [isRoomyViewport, setIsRoomyViewport] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return window.innerWidth >= ROOMY_VIEWPORT_BREAKPOINT;
  });
  useEffect(() => {
    if (typeof window === "undefined") return;
    function onResize() {
      setIsRoomyViewport(window.innerWidth >= ROOMY_VIEWPORT_BREAKPOINT);
    }
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Closed → render nothing. Hard return rather than display:none so
  // the panel takes zero flex width and the canvas/doc row absorbs
  // the space cleanly. We don't need to preserve Moe's React state
  // across opens — the chat history lives in the SSE/sessions stores,
  // not in MoePrompt's local component state.
  //
  // S4 (D16) — full-screen does the same, WITHOUT touching moePanelOpen.
  // Full-screen is a view mode, not a layout the analyst chose: leaving
  // the flag alone is what lets leaving it put back exactly the row that
  // was there, and keeps the fullscreen state out of the persisted
  // layout. The Moe toggle in the header would be the way back, but the
  // header is hidden too — the active tab's expand button and Esc are
  // (see fullscreen-toggle-button.tsx / canvas-area.tsx).
  const isOpen = demoMode ? (demoOpen ?? true) : moePanelOpen && !fullScreenEditor;
  if (!isOpen) return null;

  // Sprint 37 — co-presence width allocation. When Moe + doc + canvas
  // all share the row on a roomy viewport (>=1440), cap Moe at 420px
  // so the doc panel keeps a comfortable reading width and the canvas
  // still has working space. The cap is a CEILING, not a setter — the
  // user's persisted moePanelWidth is preserved across this transition;
  // closing the doc panel restores the full configured width.
  const requestedWidth = demoMode ? DEMO_MOE_WIDTH : (dragWidth ?? moePanelWidth ?? 380);
  const allThreePanesOpen = docPanelOpen && canvasVisible;
  // Two ceilings, both display-only: the Sprint 37 co-presence cap and
  // the S4 (C) companion yield. Whichever bites harder wins.
  const coPresenceCeiling =
    allThreePanesOpen && isRoomyViewport ? MOE_COPRESENCE_MAX_WIDTH : Infinity;
  const effectiveWidth = demoMode
    ? requestedWidth
    : Math.min(requestedWidth, coPresenceCeiling, moeRow.width);

  const widthStyle: React.CSSProperties = {
    width: effectiveWidth,
  };

  // Sprint M3-D (G-6) — the co-presence ceiling is intentional (owner
  // decision: keep the clamp) but was silent — nothing told the analyst
  // WHY dragging wider snapped back. `widthClamped` is true only when the
  // cap is actually biting (the analyst's configured/dragged width exceeds
  // it right now), not merely when all three panes happen to be open at a
  // width already under 420px.
  const widthClamped = effectiveWidth < requestedWidth;
  const resizeHandleLabel = !widthClamped
    ? "Resize Moe panel"
    : moeRow.clamped && effectiveWidth === moeRow.width
      ? "Resize Moe panel (narrowed to keep room for the panel on the right)"
      : "Resize Moe panel (capped at 420px while Documents and Canvas are both open)";

  return (
    <div
      ref={panelRef}
      data-moe-panel
      data-testid="moe-panel"
      // shrink-0 is load-bearing: without it the surrounding flex row
      // could squeeze Moe below its width when the canvas+doc column
      // grows. The right-edge border separates Moe visually from the
      // canvas; the panel itself uses paper-cream to differentiate
      // from the canvas's paper-white.
      className="relative flex h-full flex-col bg-paper-cream border-r border-paper-parchment shrink-0"
      style={widthStyle}
    >
      {!demoMode && (
        <ResizeHandle
          getInitialWidth={() => panelRef.current?.getBoundingClientRect().width ?? 380}
          minWidth={320}
          // Sprint 37 — max-width bumped 0.5 → 0.7 of viewport.
          // Analysts who want to use Moe as a primary surface (long
          // research transcripts, side-by-side multi-doc citations)
          // need the room. The 380px default still keeps Moe a sidekick
          // for the common case; the cap only matters at the right
          // edge of the drag-resize.
          // Sprint 1 / G-1 — honor the co-presence ceiling during drag. When
          // all three panes share a roomy row, effectiveWidth caps the DISPLAY
          // at MOE_COPRESENCE_MAX_WIDTH (see above); if the drag maxWidth stays
          // at 0.7vw, dragging past the cap sets a larger dragWidth that
          // effectiveWidth immediately clamps back — the panel "snaps back"
          // under the cursor. Matching the cap here makes the drag stop where
          // the display stops. Otherwise the full 0.7vw range applies.
          maxWidth={Math.min(coPresenceCeiling, moeRow.maxWidth)}
          // Moe sits on the LEFT of the row, so dragging its RIGHT edge
          // grows the panel — that's `direction="right"` in the
          // ResizeHandle vocabulary (see ResizeHandleProps comment).
          direction="right"
          onResize={setDragWidth}
          onResizeEnd={(w) => {
            setDragWidth(null);
            setMoePanelWidth(w);
          }}
          aria-label={resizeHandleLabel}
        />
      )}
      {/* Sprint M3-D (G-6) — clamp cue. A small amber dot at the resize
          edge, offset a few px inside the panel so it doesn't compete
          with the handle's own drag hit-area (which straddles the
          edge itself). Hoverable for the tooltip explaining the cap;
          purely visual otherwise — the handle's aria-label above
          carries the same explanation for keyboard/screen-reader use. */}
      {!demoMode && widthClamped && (
        <div
          data-testid="moe-panel-width-clamp-cue"
          title="Width capped at 420px while Documents and Canvas are both open"
          className="absolute right-1 top-1/2 z-20 h-[7px] w-[7px] -translate-y-1/2 rounded-full bg-accent-amber"
        />
      )}
      {demoMode ? (
        <DemoMoeTabStrip moePanelTab={moePanelTab} setMoePanelTab={setMoePanelTab}>
          <CloseButton label="Close chat" onClick={onDemoClose} />
        </DemoMoeTabStrip>
      ) : (
        // One row: a tab per open chat, "+" for a new one, History, and the close (moe-chat-tabs.tsx). It replaced
        // the "Chat | History" strip and the Moe name / "+ New chat" row under it.
        <MoeChatTabs workspaceId={workspaceId} closeLabel="Close Moe" onClose={toggleMoePanel} />
      )}
      {/* Active tab content. Each branch fills the remaining vertical
          space.

          Sprint 36 — Studio mounts MoePanelStudioTab which now owns
          its own secondary section nav (Experts / Library / Keys /
          Skills). Settings, Skills, Spend no longer have peer
          branches here — they're sections inside Studio.

          #2/#3 fix (2026-06-07) — MoePrompt now stays MOUNTED across
          Studio/History tab switches, hidden via `display:none` rather
          than conditionally rendered. Pre-fix, switching the tab away
          from Chat unmounted MoePrompt, and its unmount cleanup aborts
          the in-flight chat stream (`stopRef.current?.()`) while the
          progress + "thinking/working" indicators (component-local
          `isStreaming` state) were lost — so a run stalled and the
          indicator vanished when the analyst glanced at Studio/History
          mid-turn. Keeping it mounted lets the SSE stream + live state
          survive the tab switch; switching back to Chat shows the run
          still progressing. Studio/History still mount only when
          active (they fetch on mount and have no long-lived stream). */}
      <div className="relative flex-1 min-h-0 overflow-hidden">
        <div className={moePanelTab === "chat" ? "h-full" : "hidden"}>
          {demoMode ? (
            <DemoMoeChat onGate={onDemoGate} />
          ) : (
            // Keyed by workspace: each workspace gets a fresh chat (no thread, stream or draft carried over), and a
            // fault in the chat stays in the panel instead of taking down the page.
            <ErrorBoundary key={workspaceId} scope="Moe's panel">
              <MoePromptLazy
                key={workspaceId}
                workspaceId={workspaceId}
                workspaceName={workspaceName}
              />
            </ErrorBoundary>
          )}
        </div>
        {moePanelTab === "history" && demoMode ? (
          <DemoMoeHistoryTab onGate={onDemoGate} />
        ) : moePanelTab === "history" ? (
          <MoePanelHistoryTab workspaceId={workspaceId} />
        ) : null}
      </div>
    </div>
  );
}

/**
 * The public replica's strip (app-replica): its fixed "Chat | History" tabs. The app itself has one row of chat tabs
 * (moe-chat-tabs.tsx).
 */
function DemoMoeTabStrip({
  moePanelTab,
  setMoePanelTab,
  children,
}: {
  moePanelTab: string;
  setMoePanelTab: (tab: "chat" | "history") => void;
  children: React.ReactNode;
}) {
  return (
    <div
      role="tablist"
      data-testid="moe-panel-tabs"
      className="flex h-9 items-end justify-between border-b border-paper-parchment bg-paper-cream shrink-0 pr-1.5"
    >
      <div className="flex h-full items-end">
        {MOE_TABS.map((tab) => {
          const isActive = moePanelTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              data-testid={`moe-panel-tab-${tab.id}`}
              onClick={() => setMoePanelTab(tab.id)}
              className={[
                "group relative flex h-full min-w-[60px] cursor-pointer items-center justify-center px-3 text-[12px] font-normal transition-colors",
                isActive ? "text-ink-dark font-medium" : "text-ink-medium hover:text-ink-dark",
              ].join(" ")}
            >
              {isActive ? (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 -bottom-px h-[2px] bg-accent-mustard"
                />
              ) : null}
              {tab.label}
            </button>
          );
        })}
      </div>
      <div data-testid="moe-panel-close-wrapper" className="flex items-center pb-0.5">
        {children}
      </div>
    </div>
  );
}

function DemoMoeChat({ onGate }: { onGate?: () => void }) {
  const [input, setInput] = useState("");

  function gate() {
    onGate?.();
  }

  return (
    <div className="flex h-full w-full flex-col bg-paper-white outline-none overflow-hidden">
      <div className="flex h-11 shrink-0 items-center gap-1.5 border-b border-paper-parchment bg-paper-white px-3">
        <button
          type="button"
          onClick={gate}
          className="inline-flex shrink-0 items-center gap-1 rounded-sm text-[14px] font-medium text-ink-dark hover:bg-paper-sand px-1 py-0.5"
        >
          <MoeIcon size={14} className="shrink-0 text-ink-black" />
          <span>Chat</span>
        </button>
        <span className="text-ink-light">·</span>
        <span className="min-w-0 flex-1 truncate text-[12px] text-ink-light">
          Friendly research assistant
        </span>
        <button
          type="button"
          onClick={gate}
          className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded border border-paper-parchment bg-paper-white px-2 text-[11px] text-ink-dark transition-colors duration-fast hover:bg-paper-sand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30"
        >
          <Plus size={11} />
          <span>New chat</span>
        </button>
      </div>

      <div className="flex-1 overflow-auto px-3.5 py-3">
        <MoeOpeningLine fileNames={[]} name="Chat" />
      </div>

      <div className="shrink-0 border-t border-paper-parchment bg-paper-white px-3 py-2.5">
        <div className="relative rounded-md border border-paper-parchment bg-paper-cream">
          <textarea
            rows={1}
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                gate();
              }
            }}
            placeholder="Ask anything..."
            className="h-[82px] w-full resize-none bg-transparent px-3.5 pb-9 pt-3 text-[12px] text-ink-dark outline-none placeholder:text-ink-light"
          />
          <div className="pointer-events-none absolute bottom-1.5 left-2 right-2 flex items-center justify-between">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={gate}
                className="pointer-events-auto grid h-6 w-6 place-items-center text-ink-light hover:text-ink-dark"
              >
                <Paperclip size={15} />
              </button>
            </div>
            <button
              type="button"
              onClick={gate}
              className="pointer-events-auto grid h-7 w-7 place-items-center rounded-md bg-accent-amber text-on-accent"
            >
              <Send size={15} />
            </button>
          </div>
        </div>
        <p className="mt-2 text-center text-[10px] text-ink-light">
          AI can make mistakes. Check important information.
        </p>
      </div>
    </div>
  );
}

const DEMO_HISTORY_RUNS = [
  {
    id: "demo-run-cloud-db",
    title: "Size the global cloud database market for FY2025",
    meta: "Market sizing - sources - canvas table",
    time: "2h ago",
    messages: 12,
    status: "completed",
  },
  {
    id: "demo-run-nike-swot",
    title: "Run a SWOT of Nike in India",
    meta: "SWOT synthesis - cited answer",
    time: "Yesterday",
    messages: 9,
    status: "completed",
  },
  {
    id: "demo-run-car-models",
    title: "Top car models in India by cumulative sales",
    meta: "Table artifact - sourced estimates",
    time: "3d ago",
    messages: 14,
    status: "completed",
  },
  {
    id: "demo-run-coffee",
    title: "Premium coffee retail market in India",
    meta: "Market sizing - XLSX workings",
    time: "1w ago",
    messages: 8,
    status: "completed",
  },
] as const;

function DemoMoeHistoryTab({ onGate }: { onGate?: () => void }) {
  return (
    <div className="flex h-full flex-col" data-testid="moe-panel-history-tab">
      <div className="border-b border-paper-parchment px-3.5 py-2">
        <button
          type="button"
          onClick={onGate}
          data-testid="new-conversation"
          className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-md bg-accent-amber px-3 py-1.5 text-[12px] text-on-accent transition-colors duration-fast hover:bg-accent-amber-light"
        >
          <Plus size={12} />
          New conversation
        </button>
      </div>

      <div className="flex-1 overflow-y-auto">
        <ul className="flex flex-col">
          {DEMO_HISTORY_RUNS.map((run) => (
            <li
              key={run.id}
              data-testid="session-row"
              data-run-id={run.id}
              className="group flex items-start gap-2 border-b border-paper-parchment/60 px-3.5 py-2 hover:bg-paper-sand/40"
            >
              <button
                type="button"
                onClick={onGate}
                className="min-w-0 flex-1 cursor-pointer text-left"
              >
                <div className="flex items-center gap-1.5">
                  <span className="flex-1 truncate text-[12px] font-medium text-ink-dark">
                    {run.title}
                  </span>
                </div>
                <div className="mt-0.5 truncate text-[10px] text-ink-light">{run.meta}</div>
                <div className="mt-0.5 flex items-center gap-2 text-[10px] text-ink-light">
                  <span>{run.time}</span>
                  <span>-</span>
                  <span>{run.messages} msgs</span>
                </div>
              </button>
            </li>
          ))}
        </ul>
      </div>

      <div className="border-t border-paper-parchment px-3.5 py-2">
        <button
          type="button"
          onClick={onGate}
          className="w-full rounded-md border border-paper-parchment py-1.5 text-[11px] text-ink-medium transition-colors duration-fast hover:border-accent-amber hover:text-accent-amber-dark"
        >
          Load more
        </button>
      </div>
    </div>
  );
}

/**
 * Sprint 35 Phase B — History tab. Wraps SessionsPanel with the
 * select / new-conversation handlers it needs. Pre-35B history was
 * a swap-in view inside MoePrompt (toggled via MoeRibbon's overflow
 * menu); promoting it to a top-level tab means analysts can see
 * past conversations without losing their current chat thread —
 * switching back to Chat keeps the thread intact, since MoePrompt's
 * messages live in component state that re-mounts cleanly.
 *
 * The handlers are no-ops at the panel level: there's no MoePrompt
 * mounted while History is the active tab, so we can't drive its
 * messages array. Selecting a session pushes the user back to Chat
 * (where MoePrompt re-mounts and hydrates from sessions-store on
 * its own); "New conversation" does the same — the History tab is
 * a navigation surface, not a chat surface.
 *
 * PR-DEL (2026-06) — the "Skill runs" sub-view retired with the skills
 * system. History is now just the conversation list (Chats).
 */
function MoePanelHistoryTab({ workspaceId }: { workspaceId: string }) {
  const setMoePanelTab = useWorkspaceStore((s) => s.setMoePanelTab);
  const openThread = useSessionsStore((s) => s.openThread);

  return (
    <div className="flex flex-col h-full" data-testid="moe-panel-history-tab">
      <div className="flex-1 min-h-0">
        <SessionsPanel
          workspaceId={workspaceId}
          onSelectSession={(runId) => {
            // Open the picked run. MoePrompt stays mounted (hidden) across
            // tab switches, so it re-reads the thread from the store; an
            // explicit open re-reads it even when it is the thread already
            // on screen (that one may be stale, e.g. a run that finished
            // after its stream was lost).
            openThread(runId, workspaceId);
            setMoePanelTab("chat");
          }}
          // No "New conversation" row here: the "+" in the chat tabs above starts one. A deleted chat's tab goes.
          onDeleted={(runId) => useMoeChatTabs.getState().close(runId)}
        />
      </div>
    </div>
  );
}
