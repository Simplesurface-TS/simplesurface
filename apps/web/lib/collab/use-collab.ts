"use client";

/**
 * Collaboration V1: the switch, the lines and the people's colours, for every element K1 adds.
 *
 * - `useCollabEnabled()`: features.collab on GET /workspaces (the commands store's list). Off, every new element is
 *   absent and today's screens are unchanged.
 * - `useCollabLines()`: copy:collab.LINES from GET /workspaces/collab-lines (the Bench's words), fetched once; until it
 *   answers, and if it fails, the shared defaults the API itself starts from.
 * - `useCollab()`: null when off, else `t(id, vars)` for a line.
 */

import { useEffect, useMemo, useState } from "react";
import {
  COLLAB_LINES_DEFAULT,
  type CollabLineId,
  type CollabLines,
  type Workspace,
} from "@simplesurface/shared";
import { apiFetch } from "@/lib/api";
import { useCommandsStore } from "@/lib/commands-store";

/** A workspace as GET /workspaces sends it once the switch exists (K1). */
export type CollabWorkspace = Workspace & { features?: { collab: boolean } };

/**
 * Top bar B (S1): the last switch value the list gave, kept for when GET /workspaces fails or hasn't answered yet, so a
 * failed or rate-limited read doesn't turn collaboration "off" and unmount it. In memory, and in localStorage for a
 * reload whose first read fails. Never consulted before the first read starts (status "idle"), so the server's HTML
 * and the first client render agree.
 */
const SWITCH_KEY = "blitz:collab-switch-v1";
let lastKnownSwitch: boolean | null = null;

function readLastKnownSwitch(): boolean {
  if (lastKnownSwitch === null) {
    try {
      lastKnownSwitch =
        typeof window !== "undefined" && window.localStorage.getItem(SWITCH_KEY) === "1";
    } catch {
      lastKnownSwitch = false;
    }
  }
  return lastKnownSwitch;
}

function rememberSwitch(on: boolean): void {
  if (lastKnownSwitch === on) return;
  lastKnownSwitch = on;
  try {
    window.localStorage.setItem(SWITCH_KEY, on ? "1" : "0");
  } catch {
    // Storage blocked: remembered for this visit only.
  }
}

/** Test hook: forget the remembered switch. */
export function __resetCollabSwitchForTests(): void {
  lastKnownSwitch = null;
  try {
    window.localStorage.removeItem(SWITCH_KEY);
  } catch {
    // nothing kept
  }
}

export function useCollabEnabled(): boolean {
  const listed = useCommandsStore((s) =>
    (s.workspaces as CollabWorkspace[]).some((w) => w.features?.collab === true)
  );
  const status = useCommandsStore((s) => s.workspacesStatus);
  // The list answered (now, or earlier and kept through a failed refresh).
  const answered = useCommandsStore((s) => s.workspacesStatus === "ok" || s.workspaces.length > 0);
  useEffect(() => {
    if (answered) rememberSwitch(listed);
  }, [answered, listed]);
  if (answered) return listed;
  if (status === "loading" || status === "error") return readLastKnownSwitch();
  return false;
}

/**
 * The switch, or null while the workspace list has not answered (and nothing says it is on): for words that must never
 * wrongly say "off" (the help pages, which are static and render on the server before the list loads).
 */
export function useCollabSwitch(): boolean | null {
  const on = useCollabEnabled();
  const answered = useCommandsStore((s) => s.workspacesStatus === "ok" || s.workspaces.length > 0);
  return answered || on ? on : null;
}

let linesCache: CollabLines | null = null;
let linesInflight: Promise<CollabLines> | null = null;
const listeners = new Set<(l: CollabLines) => void>();

function loadLines(): Promise<CollabLines> {
  if (linesCache) return Promise.resolve(linesCache);
  if (!linesInflight)
    linesInflight = Promise.resolve()
      .then(() => apiFetch<{ lines: Partial<CollabLines> }>("/workspaces/collab-lines"))
      .then((r) => {
        linesCache = { ...COLLAB_LINES_DEFAULT, ...(r?.lines ?? {}) };
        for (const l of listeners) l(linesCache);
        return linesCache;
      })
      .catch(() => ({ ...COLLAB_LINES_DEFAULT }))
      .finally(() => {
        linesInflight = null;
      });
  return linesInflight;
}

/** Test hook: forget the fetched lines. */
export function __resetCollabLinesForTests(): void {
  linesCache = null;
  linesInflight = null;
  listeners.clear();
}

/** The lines, fetched only while `enabled` (the defaults until then). Also used outside the switch: the busy line. */
export function useCollabLines(enabled = true): CollabLines {
  const [lines, setLines] = useState<CollabLines>(linesCache ?? COLLAB_LINES_DEFAULT);
  useEffect(() => {
    if (!enabled) return;
    listeners.add(setLines);
    void loadLines().then(setLines);
    return () => {
      listeners.delete(setLines);
    };
  }, [enabled]);
  return lines;
}

/** "{{name}}" substitution only, as the content store fills (moe-content/store.ts fill). */
export function fillLine(template: string, vars: Record<string, string | number> = {}): string {
  return template.replace(/\{\{([A-Za-z0-9_]+)\}\}/g, (m, name: string) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : m
  );
}

export type CollabT = (id: CollabLineId, vars?: Record<string, string | number>) => string;

export interface Collab {
  t: CollabT;
}

/** Null while the switch is off: the caller renders nothing new. */
export function useCollab(): Collab | null {
  const on = useCollabEnabled();
  const lines = useCollabLines(on);
  return useMemo(
    () => (on ? { t: (id, vars) => fillLine(lines[id] ?? COLLAB_LINES_DEFAULT[id], vars) } : null),
    [on, lines]
  );
}

// ---------------------------------------------------------------------------
// One accent per person, by a stable hash of their id: the same colour everywhere they show.
// ---------------------------------------------------------------------------

export const COLLAB_ACCENTS = [
  // Amber and salmon are light in both themes: dark initials. Cobalt and teal are dark: light initials.
  { name: "amber", bg: "bg-accent-amber", ink: "text-on-accent" },
  { name: "cobalt", bg: "bg-accent-cobalt", ink: "text-white" },
  { name: "teal", bg: "bg-accent-teal-dark", ink: "text-white" },
  { name: "salmon", bg: "bg-accent-salmon", ink: "text-on-accent" },
] as const;

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

export function accentFor(userId: string): (typeof COLLAB_ACCENTS)[number] {
  return COLLAB_ACCENTS[fnv1a(userId) % COLLAB_ACCENTS.length]!;
}
