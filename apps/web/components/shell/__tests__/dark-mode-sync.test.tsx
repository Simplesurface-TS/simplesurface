// @vitest-environment jsdom

/**
 * DarkModeSync restores the stored preference with an idempotent set. Under StrictMode React runs the mount effect
 * twice in development; the old toggle-on-mount turned dark mode on and off again and overwrote the stored "1".
 */

import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";

import { DARK_MODE_STORAGE_KEY, DarkModeSync } from "../dark-mode-sync";
import { useWorkspaceStore } from "@/lib/workspace-store";

beforeEach(() => {
  localStorage.clear();
  document.documentElement.classList.remove("dark");
  useWorkspaceStore.setState({ darkMode: false });
});

afterEach(() => {
  cleanup();
});

describe("DarkModeSync", () => {
  it("restores a stored dark preference once, even when the mount effect runs twice", () => {
    localStorage.setItem(DARK_MODE_STORAGE_KEY, "1");

    render(
      <StrictMode>
        <DarkModeSync />
      </StrictMode>
    );

    expect(useWorkspaceStore.getState().darkMode).toBe(true);
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(localStorage.getItem(DARK_MODE_STORAGE_KEY)).toBe("1");
  });

  it("follows prefers-color-scheme when nothing is stored", () => {
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: (query: string) => ({
        matches: query.includes("prefers-color-scheme: dark"),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
        onchange: null,
      }),
    });

    render(
      <StrictMode>
        <DarkModeSync />
      </StrictMode>
    );

    expect(useWorkspaceStore.getState().darkMode).toBe(true);
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(localStorage.getItem(DARK_MODE_STORAGE_KEY)).toBe("1");
  });

  it("stays light when nothing is stored and the system prefers light", () => {
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
        onchange: null,
      }),
    });

    render(
      <StrictMode>
        <DarkModeSync />
      </StrictMode>
    );

    expect(useWorkspaceStore.getState().darkMode).toBe(false);
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("follows the store after mount: a toggle flips the class and the stored value", () => {
    render(<DarkModeSync />);

    useWorkspaceStore.getState().toggleDarkMode();
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(localStorage.getItem(DARK_MODE_STORAGE_KEY)).toBe("1");

    useWorkspaceStore.getState().toggleDarkMode();
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(localStorage.getItem(DARK_MODE_STORAGE_KEY)).toBe("0");
  });

  it("setDarkMode is idempotent", () => {
    const { setDarkMode } = useWorkspaceStore.getState();
    setDarkMode(true);
    setDarkMode(true);
    expect(useWorkspaceStore.getState().darkMode).toBe(true);
    expect(localStorage.getItem(DARK_MODE_STORAGE_KEY)).toBe("1");
    setDarkMode(false);
    expect(useWorkspaceStore.getState().darkMode).toBe(false);
    expect(localStorage.getItem(DARK_MODE_STORAGE_KEY)).toBe("0");
  });
});
