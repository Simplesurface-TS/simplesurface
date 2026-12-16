"use client";

/**
 * PR-A2 — Agent switcher for the Moe chat ribbon.
 *
 * Replaces the static "Moe" wordmark with a dropdown: pick the default Moe
 * or one of your custom Agents. Selecting an entry calls `onSwitch` (the
 * parent starts a fresh conversation with that agent — one conversation
 * belongs to one agent). The footer deep-links to Studio › Agents to
 * build/manage agents.
 *
 * Self-contained: fetches the agent list (`useAgents`) and reads/writes the
 * active-agent + studio-nav state from the workspace store directly, so the
 * ribbon stays presentational.
 */

import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Plus } from "lucide-react";
import { useAgents } from "@/lib/agents/use-agents";
import { useWorkspaceStore } from "@/lib/workspace-store";

// FIXES 2026-08-09 (3g, PROPOSED — flag for redline in review) — "Friendly
// Research Assistant" oversells warmth on a persona whose actual, tested-
// strongest trait is skeptical-by-default (corrects false premises, refuses
// unanswerable questions, resists prompt injection). The ribbon should say
// what makes the tool trustworthy, not how it feels to talk to.
const MOE_TAGLINE = "Research assistant · cites its sources";

interface MoeAgentSwitcherProps {
  /** Switch the chat to this agent (null = default Moe). Parent resets the conversation. */
  onSwitch: (agentId: string | null) => void;
  /** Disabled mid-stream — can't switch agents while a run is in flight. */
  disabled?: boolean;
}

export function MoeAgentSwitcher({ onSwitch, disabled }: MoeAgentSwitcherProps) {
  const [open, setOpen] = useState(false);
  const { agents, isLoading, refetch } = useAgents();
  const activeAgentId = useWorkspaceStore((s) => s.activeAgentId);
  const containerRef = useRef<HTMLDivElement>(null);

  // Refetch the agent list each time the dropdown opens, so an agent just
  // created (or deleted) in Studio shows up without a page reload — the
  // Studio list and this switcher are independent useAgents instances.
  useEffect(() => {
    if (open) refetch();
  }, [open, refetch]);

  // Close on outside click / Escape.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const activeAgent = activeAgentId ? (agents.find((a) => a.id === activeAgentId) ?? null) : null;
  const activeName = activeAgent ? activeAgent.name : "Moe";
  const subtitle = activeAgent ? activeAgent.description || "Custom agent" : MOE_TAGLINE;

  function select(agentId: string | null) {
    setOpen(false);
    if (agentId === activeAgentId) return; // no-op re-select
    onSwitch(agentId);
  }

  function goToStudioAgents() {
    setOpen(false);
    useWorkspaceStore.getState().setMoePanelTab("studio");
    useWorkspaceStore.getState().setMoePanelStudioSection("agents");
  }

  return (
    <div ref={containerRef} className="relative inline-flex items-center gap-1.5 min-w-0">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        data-testid="moe-agent-switcher-trigger"
        className="inline-flex items-center gap-1 max-w-[180px] -mx-1 rounded px-1 text-ink-black transition-colors duration-fast cursor-pointer hover:bg-paper-sand disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
        title={`Talking to ${activeName} — click to switch agent`}
      >
        <span className="truncate font-display">{activeName}</span>
        <ChevronDown size={12} className="flex-shrink-0 text-ink-light" aria-hidden />
      </button>
      <span className="flex-shrink-0 text-ink-light" aria-hidden>
        ·
      </span>
      <span
        data-testid="moe-agent-switcher-subtitle"
        className="min-w-0 truncate text-[11px] text-ink-light"
        title={subtitle}
      >
        {subtitle}
      </span>

      {open && (
        <div
          role="listbox"
          data-testid="moe-agent-switcher-menu"
          className="absolute left-0 top-[calc(100%+6px)] z-50 max-h-[60vh] w-64 overflow-y-auto rounded-md border border-paper-parchment bg-paper-white py-1 text-[13px] shadow-lg"
        >
          {/* Default Moe */}
          <button
            type="button"
            role="option"
            aria-selected={activeAgentId === null}
            onClick={() => select(null)}
            className="flex w-full cursor-pointer flex-col gap-0.5 px-3 py-2 text-left hover:bg-paper-sand"
          >
            <span className="flex items-center gap-1.5 text-ink-black">
              Moe
              {activeAgentId === null && (
                <Check size={12} className="text-accent-amber" aria-hidden />
              )}
            </span>
            <span className="text-[11px] text-ink-light">General analyst</span>
          </button>

          <div className="my-1 border-t border-paper-parchment" />

          <div className="px-3 py-1 text-[10px] font-medium uppercase tracking-wide text-ink-light">
            Your agents
          </div>

          {isLoading ? (
            <div className="px-3 py-2 text-[12px] text-ink-light">Loading…</div>
          ) : agents.length === 0 ? (
            <div className="px-3 py-2 text-[12px] leading-snug text-ink-light">
              No agents yet. Build a specialist with its own focus, skills, and tools.
            </div>
          ) : (
            agents.map((a) => (
              <button
                key={a.id}
                type="button"
                role="option"
                aria-selected={a.id === activeAgentId}
                onClick={() => select(a.id)}
                className="flex w-full cursor-pointer flex-col gap-0.5 px-3 py-2 text-left hover:bg-paper-sand"
              >
                <span className="flex items-center gap-1.5 truncate text-ink-black">
                  <span className="truncate">{a.name}</span>
                  {a.id === activeAgentId && (
                    <Check size={12} className="flex-shrink-0 text-accent-amber" aria-hidden />
                  )}
                </span>
                {a.description && (
                  <span className="truncate text-[11px] text-ink-light">{a.description}</span>
                )}
              </button>
            ))
          )}

          <div className="my-1 border-t border-paper-parchment" />
          <button
            type="button"
            onClick={goToStudioAgents}
            className="flex w-full cursor-pointer items-center gap-1.5 px-3 py-2 text-left text-ink-medium hover:bg-paper-sand"
          >
            <Plus size={12} aria-hidden /> New agent · Manage in Studio
          </button>
        </div>
      )}
    </div>
  );
}
