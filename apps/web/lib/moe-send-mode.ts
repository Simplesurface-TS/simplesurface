/**
 * Sprint 1B — item G-2 — composer send-mode preference.
 *
 * Two muscle-memory camps: "enter" (plain Enter sends, Shift+Enter = newline)
 * and "ctrl_enter" (Cmd/Ctrl+Enter sends, plain Enter = newline). Default is
 * "ctrl_enter" (owner directive) so a stray Enter mid-draft never fires a
 * half-written research prompt. localStorage-backed scalar slice, mirroring the
 * MOE_MODEL_MODE pattern in workspace-store; corrupt/unknown → the default.
 */

import { useCallback, useSyncExternalStore } from "react";

export type MoeSendMode = "enter" | "ctrl_enter";

export const MOE_SEND_MODE_DEFAULT: MoeSendMode = "ctrl_enter";
const MOE_SEND_MODE_KEY = "blitz:moe-send-mode-v1";

export function isMoeSendMode(value: unknown): value is MoeSendMode {
  return value === "enter" || value === "ctrl_enter";
}

export function loadMoeSendMode(): MoeSendMode {
  if (typeof window === "undefined") return MOE_SEND_MODE_DEFAULT;
  try {
    const raw = window.localStorage.getItem(MOE_SEND_MODE_KEY);
    return raw && isMoeSendMode(raw) ? raw : MOE_SEND_MODE_DEFAULT;
  } catch {
    return MOE_SEND_MODE_DEFAULT;
  }
}

/** Fired when the preference changes in this tab, so every composer on the page follows the one setting. */
export const MOE_SEND_MODE_EVENT = "blitz:moe-send-mode";

/** The pick in this tab when storage is unavailable (private window): it still holds until the page closes. */
let sessionPick: MoeSendMode | null = null;

export function saveMoeSendMode(mode: MoeSendMode): void {
  if (typeof window === "undefined") return;
  sessionPick = mode;
  try {
    window.localStorage.setItem(MOE_SEND_MODE_KEY, mode);
  } catch {
    /* incognito / disabled storage — preference just won't persist */
  }
  window.dispatchEvent(new Event(MOE_SEND_MODE_EVENT));
}

function currentMode(): MoeSendMode {
  const stored = loadMoeSendMode();
  // Storage that cannot be read still honours the pick made in this tab.
  return stored === MOE_SEND_MODE_DEFAULT && sessionPick ? sessionPick : stored;
}

function subscribeSendMode(onChange: () => void): () => void {
  window.addEventListener(MOE_SEND_MODE_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(MOE_SEND_MODE_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

/**
 * The analyst's send key, for any composer: the one stored setting, the same everywhere on the page, and it follows a
 * change made in another composer or tab. Server and first paint read the default, then the stored pick.
 */
export function useMoeSendMode(): [MoeSendMode, (mode: MoeSendMode) => void] {
  const mode = useSyncExternalStore(subscribeSendMode, currentMode, () => MOE_SEND_MODE_DEFAULT);
  const set = useCallback((next: MoeSendMode) => saveMoeSendMode(next), []);
  return [mode, set];
}

/** The minimal keyboard-event shape this module reasons about. */
export interface SendKeyEvent {
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  /** An IME is composing (Japanese, Chinese, Korean): the Enter that picks a character never sends. */
  isComposing?: boolean;
  nativeEvent?: { isComposing?: boolean };
}

/**
 * Whether an Enter keydown should SEND the composer under `mode`. Pure.
 *   - "enter":      plain Enter sends; Shift/Ctrl/Meta+Enter does NOT (newline).
 *   - "ctrl_enter": Cmd/Ctrl+Enter sends; plain Enter does NOT (newline).
 * A non-Enter key never sends.
 */
export function keydownSends(e: SendKeyEvent, mode: MoeSendMode): boolean {
  if (e.key !== "Enter") return false;
  if (e.isComposing || e.nativeEvent?.isComposing) return false;
  if (mode === "enter") return !e.shiftKey && !e.ctrlKey && !e.metaKey;
  return (e.ctrlKey || e.metaKey) && !e.shiftKey;
}

/** The other mode — for the click-to-toggle indicator. */
export function toggleSendMode(mode: MoeSendMode): MoeSendMode {
  return mode === "enter" ? "ctrl_enter" : "enter";
}

/** Short label for the quiet indicator next to the send button. */
export function sendModeLabel(mode: MoeSendMode): string {
  return mode === "enter" ? "Enter to send" : "⌘/Ctrl+Enter to send";
}

/** The chip beside Send: "Enter", or "Ctrl↵" ("⌘↵" on a Mac). */
export function sendKeyChip(mode: MoeSendMode, apple = false): string {
  if (mode === "enter") return "Enter";
  return apple ? "⌘↵" : "Ctrl↵";
}
