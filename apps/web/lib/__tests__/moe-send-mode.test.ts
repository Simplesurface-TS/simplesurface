/**
 * @vitest-environment jsdom
 *
 * Sprint 1B (G-2) — send-mode helper tests. Pins the persistence round-trip,
 * the default, and the pure keydownSends decision for both modes. jsdom for
 * the localStorage-backed load/save round-trip.
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  MOE_SEND_MODE_DEFAULT,
  isMoeSendMode,
  loadMoeSendMode,
  saveMoeSendMode,
  keydownSends,
  toggleSendMode,
  sendKeyChip,
  sendModeLabel,
  type SendKeyEvent,
} from "../moe-send-mode";

const ev = (over: Partial<SendKeyEvent>): SendKeyEvent => ({
  key: "Enter",
  shiftKey: false,
  ctrlKey: false,
  metaKey: false,
  ...over,
});

describe("send-mode preference", () => {
  afterEach(() => {
    try {
      window.localStorage.clear();
    } catch {
      /* ignore */
    }
  });

  it("defaults to ctrl_enter", () => {
    expect(MOE_SEND_MODE_DEFAULT).toBe("ctrl_enter");
    expect(loadMoeSendMode()).toBe("ctrl_enter");
  });

  it("round-trips a saved mode and rejects junk", () => {
    saveMoeSendMode("enter");
    expect(loadMoeSendMode()).toBe("enter");
    window.localStorage.setItem("blitz:moe-send-mode-v1", "garbage");
    expect(loadMoeSendMode()).toBe("ctrl_enter");
  });

  it("isMoeSendMode narrows correctly", () => {
    expect(isMoeSendMode("enter")).toBe(true);
    expect(isMoeSendMode("ctrl_enter")).toBe(true);
    expect(isMoeSendMode("x")).toBe(false);
    expect(isMoeSendMode(null)).toBe(false);
  });

  it("toggle + label", () => {
    expect(toggleSendMode("enter")).toBe("ctrl_enter");
    expect(toggleSendMode("ctrl_enter")).toBe("enter");
    expect(sendModeLabel("enter")).toMatch(/Enter/);
    expect(sendModeLabel("ctrl_enter")).toMatch(/Ctrl/);
    expect(sendKeyChip("ctrl_enter")).toBe("Ctrl↵");
    expect(sendKeyChip("ctrl_enter", true)).toBe("⌘↵");
    expect(sendKeyChip("enter")).toBe("Enter");
  });
});

describe("keydownSends", () => {
  it("enter mode: plain Enter sends; modified Enter does not", () => {
    expect(keydownSends(ev({}), "enter")).toBe(true);
    expect(keydownSends(ev({ shiftKey: true }), "enter")).toBe(false);
    expect(keydownSends(ev({ ctrlKey: true }), "enter")).toBe(false);
    expect(keydownSends(ev({ metaKey: true }), "enter")).toBe(false);
  });

  it("ctrl_enter mode: Cmd/Ctrl+Enter sends; plain Enter does not", () => {
    expect(keydownSends(ev({ ctrlKey: true }), "ctrl_enter")).toBe(true);
    expect(keydownSends(ev({ metaKey: true }), "ctrl_enter")).toBe(true);
    expect(keydownSends(ev({}), "ctrl_enter")).toBe(false);
    expect(keydownSends(ev({ ctrlKey: true, shiftKey: true }), "ctrl_enter")).toBe(false);
  });

  it("never sends on a non-Enter key", () => {
    expect(keydownSends(ev({ key: "a" }), "enter")).toBe(false);
    expect(keydownSends(ev({ key: "a", ctrlKey: true }), "ctrl_enter")).toBe(false);
  });

  it("an Enter that picks a character in an input method never sends, in either mode", () => {
    expect(keydownSends(ev({ isComposing: true }), "enter")).toBe(false);
    expect(
      keydownSends(ev({ nativeEvent: { isComposing: true }, ctrlKey: true }), "ctrl_enter")
    ).toBe(false);
  });
});
