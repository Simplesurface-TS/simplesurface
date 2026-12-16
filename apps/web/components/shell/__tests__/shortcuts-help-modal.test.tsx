// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { ShortcutsHelpModal } from "../shortcuts-help-modal";
import { isShortcutsHelpKey } from "@/lib/shortcuts-help-key";

afterEach(cleanup);

describe("shortcuts help", () => {
  it("opens on '?' with Shift held, but not with Ctrl, Alt or Meta", () => {
    const key = (o: Partial<KeyboardEvent>) =>
      isShortcutsHelpKey({ key: "?", ctrlKey: false, metaKey: false, altKey: false, ...o });
    expect(key({ shiftKey: true } as Partial<KeyboardEvent>)).toBe(true);
    expect(key({})).toBe(true);
    expect(key({ ctrlKey: true })).toBe(false);
    expect(key({ altKey: true })).toBe(false);
    expect(key({ metaKey: true })).toBe(false);
    expect(key({ key: "/" })).toBe(false);
  });

  it("shows the bound shortcuts with the shared words when the event arrives", () => {
    render(<ShortcutsHelpModal />);
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => {
      window.dispatchEvent(new Event("blitz:open-shortcuts-help"));
    });
    const text = screen.getByRole("dialog").textContent ?? "";
    for (const label of [
      "Show or hide Moe",
      "Show or hide Documents",
      "Next doc tab",
      "Commands (type / in the chat, a text block or a simpledoc)",
    ])
      expect(text).toContain(label);
    // Rewritten on purpose (12 Nov): no Ctrl+N (Chrome keeps it for a new window; the app never sees it).
    expect(text).not.toContain("New simpledoc");
    expect(text).toContain("PageDown");
    expect(text).not.toContain("Tab");
  });
});
