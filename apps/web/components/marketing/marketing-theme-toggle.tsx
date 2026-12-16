"use client";

/**
 * Shared light/dark toggle for marketing chrome (landing + every
 * `(marketing)` page). Uses the same workspace-store bit as the app so
 * a visitor's preference carries across sign-in.
 */

import { Moon, Sun } from "lucide-react";
import { useWorkspaceStore } from "@/lib/workspace-store";

export function MarketingThemeToggle() {
  const darkMode = useWorkspaceStore((s) => s.darkMode);
  const toggleDarkMode = useWorkspaceStore((s) => s.toggleDarkMode);
  return (
    <button
      type="button"
      onClick={() => toggleDarkMode()}
      aria-label={darkMode ? "Switch to light mode" : "Switch to dark mode"}
      className="inline-flex h-11 w-11 items-center justify-center rounded-md text-ink-black hover:bg-paper-sand"
      data-testid="marketing-theme-toggle"
    >
      {darkMode ? <Sun size={18} aria-hidden="true" /> : <Moon size={18} aria-hidden="true" />}
    </button>
  );
}
