// @vitest-environment jsdom

import { beforeEach, describe, expect, it } from "vitest";

import {
  consumeWorkspaceLaunchIntent,
  isFreshWorkspaceLaunch,
  writeWorkspaceLaunchIntent,
  type WorkspaceLaunchIntent,
} from "./workspace-launch-intent";

describe("workspace launch intents", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
  });

  it("stores and consumes a launch intent once for a workspace", () => {
    const intent: WorkspaceLaunchIntent = {
      kind: "moe-auto-run",
      prompt: "Size the India EV charging market",
    };

    writeWorkspaceLaunchIntent("ws-1", intent);

    expect(consumeWorkspaceLaunchIntent("ws-1")).toEqual(intent);
    expect(consumeWorkspaceLaunchIntent("ws-1")).toBeNull();
  });

  it("keeps launch intents scoped by workspace id", () => {
    writeWorkspaceLaunchIntent("ws-1", { kind: "new-workspace" });
    writeWorkspaceLaunchIntent("ws-2", {
      kind: "template",
      activeDocumentId: "doc-2",
      hasDocuments: true,
    });

    expect(consumeWorkspaceLaunchIntent("ws-2")).toEqual({
      kind: "template",
      activeDocumentId: "doc-2",
      hasDocuments: true,
    });
    expect(consumeWorkspaceLaunchIntent("ws-1")).toEqual({ kind: "new-workspace" });
  });

  it("clears malformed launch intent payloads without throwing", () => {
    window.sessionStorage.setItem("simplesurface:workspace-launch-intent:ws-bad", "{not-json");

    expect(consumeWorkspaceLaunchIntent("ws-bad")).toBeNull();
    expect(
      window.sessionStorage.getItem("simplesurface:workspace-launch-intent:ws-bad")
    ).toBeNull();
  });
});

describe("isFreshWorkspaceLaunch (re-walk N2)", () => {
  it("is true for a workspace opened from Home, the switcher or an upload, before and after its intent is consumed", () => {
    writeWorkspaceLaunchIntent("ws-fresh", { kind: "moe-auto-run", prompt: "Hi" });
    expect(isFreshWorkspaceLaunch("ws-fresh")).toBe(true);
    consumeWorkspaceLaunchIntent("ws-fresh");
    expect(isFreshWorkspaceLaunch("ws-fresh")).toBe(true);
  });

  it("is false for a template (it can carry chats) and for an ordinary visit", () => {
    writeWorkspaceLaunchIntent("ws-tpl", {
      kind: "template",
      activeDocumentId: null,
      hasDocuments: false,
    });
    expect(isFreshWorkspaceLaunch("ws-tpl")).toBe(false);
    expect(isFreshWorkspaceLaunch("ws-old")).toBe(false);
  });
});
