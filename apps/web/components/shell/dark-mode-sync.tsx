"use client";

import { useEffect } from "react";
import { useWorkspaceStore } from "@/lib/workspace-store";

export const DARK_MODE_STORAGE_KEY = "blitz-dark-mode";

function readStoredDarkMode(): boolean | null {
  try {
    const stored = localStorage.getItem(DARK_MODE_STORAGE_KEY);
    if (stored === "1") return true;
    if (stored === "0") return false;
    return null;
  } catch {
    return null;
  }
}

function systemPrefersDark(): boolean {
  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  } catch {
    return false;
  }
}

/**
 * Keeps the `dark` class on <html> in step with the store, and restores the stored preference on mount.
 *
 * With no stored preference, follows the visitor's `prefers-color-scheme`.
 *
 * The restore is an idempotent set, not a toggle: React runs mount effects twice under StrictMode in development, and
 * a toggle would turn dark mode on and straight off again, writing "0" over the stored "1".
 */
export function DarkModeSync() {
  const darkMode = useWorkspaceStore((s) => s.darkMode);

  useEffect(() => {
    const stored = readStoredDarkMode();
    useWorkspaceStore.getState().setDarkMode(stored ?? systemPrefersDark());
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", darkMode);
  }, [darkMode]);

  return null;
}
