// @vitest-environment jsdom

/**
 * Stale OnlyOffice `document.key` — the "file version has been changed"
 * dead editor.
 *
 * The Document Server finalises an editing session when its last client
 * goes idle or disconnects and calls our save callback; that bumps
 * `documents.version`, which is what the editor config's
 * `document.key` is built from (apps/api/src/lib/onlyoffice-config.ts).
 * The key the still-open iframe holds is then dead, and DS refuses to
 * edit on it — showing its own blocking
 * `DE.Controllers.Main.errorUpdateVersion` message and leaving the
 * document unusable until the analyst finds the reload button.
 *
 * Registering `onRequestRefreshFile` / `onOutdatedVersion` is what tells
 * DS we handle version changes ourselves (its api.js derives
 * `editorConfig.canRequestRefreshFile` / `canUpdateVersion` from the
 * presence of those handlers), so the editor hands us the event instead
 * of showing the dialog. These tests pin what we do with it: reopen once
 * on a fresh config, never loop, and fall back to our own message with a
 * working Reload action when reopening doesn't work.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const { apiFetchMock } = vi.hoisted(() => ({ apiFetchMock: vi.fn() }));

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    apiFetch: (...args: unknown[]) => apiFetchMock(...args),
  };
});

import { OnlyOfficeEditor } from "../onlyoffice-editor";

/* ── DocsAPI fake ──────────────────────────────────────────────── */

interface DsEvents {
  onError?: (e: unknown) => void;
  onRequestRefreshFile?: () => void;
  onOutdatedVersion?: () => void;
}
interface MountedEditor {
  key: string;
  events: DsEvents;
  destroyEditor: ReturnType<typeof vi.fn>;
}

let mounted: MountedEditor[] = [];
let configSerial = 0;

/** A fresh config each call, with the key the API would mint for the
 *  next `documents.version` — mirrors `${fileId}_v${version}`. */
function nextConfig() {
  configSerial += 1;
  return {
    documentServerUrl: "https://oo.test",
    config: {
      document: { key: `file-1_v${configSerial}`, title: "Test.docx" },
    },
  };
}

/** The most recently mounted editor — the one DS would raise the
 *  version event on. */
function live(): MountedEditor {
  const last = mounted[mounted.length - 1];
  if (!last) throw new Error("no editor mounted");
  return last;
}

beforeEach(() => {
  mounted = [];
  configSerial = 0;
  apiFetchMock.mockReset();
  apiFetchMock.mockImplementation(() => Promise.resolve(nextConfig()));

  function DocEditorMock(
    this: MountedEditor,
    containerId: string,
    config: Record<string, unknown>
  ) {
    const container = document.getElementById(containerId);
    const iframe = document.createElement("iframe");
    container?.appendChild(iframe);
    this.key = String((config.document as Record<string, unknown> | undefined)?.key ?? "unknown");
    this.events = (config.events ?? {}) as DsEvents;
    this.destroyEditor = vi.fn();
    mounted.push(this);
  }

  window.DocsAPI = { DocEditor: DocEditorMock } as unknown as Window["DocsAPI"];
});

afterEach(() => {
  cleanup();
  delete (window as { DocsAPI?: unknown }).DocsAPI;
});

async function renderEditor() {
  const result = render(
    <OnlyOfficeEditor fileId="doc-1" fileName="Test.docx" workspaceId="ws-1" isHidden={false} />
  );
  await waitFor(() => expect(mounted).toHaveLength(1));
  return result;
}

/* ── Tests ─────────────────────────────────────────────────────── */

describe("OnlyOfficeEditor — stale document key", () => {
  it("registers the handlers DS gates its own version dialog on", async () => {
    await renderEditor();
    expect(typeof live().events.onRequestRefreshFile).toBe("function");
    expect(typeof live().events.onOutdatedVersion).toBe("function");
  });

  it("recovers automatically: fetches a fresh config and rebuilds the editor on a new key", async () => {
    await renderEditor();
    const first = live();
    expect(apiFetchMock).toHaveBeenCalledTimes(1);
    expect(first.key).toBe("file-1_v1");

    act(() => first.events.onRequestRefreshFile!());

    await waitFor(() => expect(mounted).toHaveLength(2));
    expect(apiFetchMock).toHaveBeenCalledTimes(2);
    // The dead session is torn down, not left running behind the new one.
    expect(first.destroyEditor).toHaveBeenCalled();
    // …and the replacement opened on a DIFFERENT key, which is the whole
    // point — reopening on the dead key would fail the same way.
    expect(live().key).toBe("file-1_v2");
    expect(live().key).not.toBe(first.key);
    // No message shown: the analyst never had to do anything.
    expect(screen.queryByTestId("onlyoffice-stale-version-notice")).toBeNull();
  });

  it("recovers the same way from the deprecated onOutdatedVersion event", async () => {
    await renderEditor();
    const first = live();

    act(() => first.events.onOutdatedVersion!());

    await waitFor(() => expect(mounted).toHaveLength(2));
    expect(apiFetchMock).toHaveBeenCalledTimes(2);
    expect(first.destroyEditor).toHaveBeenCalled();
  });

  it("does not loop: a second stale event inside the guard window stops and shows our message", async () => {
    await renderEditor();
    act(() => live().events.onRequestRefreshFile!());
    await waitFor(() => expect(mounted).toHaveLength(2));

    // The freshly-opened key is declared stale too — the failure mode
    // that would otherwise spin config fetch → mount → stale → repeat.
    act(() => live().events.onRequestRefreshFile!());

    const notice = await screen.findByTestId("onlyoffice-stale-version-notice");
    expect(notice).toBeTruthy();
    // Exactly one automatic recovery happened, not two.
    expect(apiFetchMock).toHaveBeenCalledTimes(2);
    expect(mounted).toHaveLength(2);

    // Further events while our message is up change nothing either.
    act(() => live().events.onRequestRefreshFile!());
    expect(apiFetchMock).toHaveBeenCalledTimes(2);
    expect(mounted).toHaveLength(2);
  });

  it("shows our message with a working Reload action when the recovery config fetch fails", async () => {
    await renderEditor();
    const first = live();

    apiFetchMock.mockImplementationOnce(() => Promise.reject(new Error("config_unavailable")));
    act(() => first.events.onRequestRefreshFile!());

    await screen.findByTestId("onlyoffice-stale-version-notice");
    expect(screen.getByText(/This document changed while it was open/i)).toBeTruthy();
    // Plain and specific — not OnlyOffice's dialog, and not a bare code.
    expect(screen.getByText(/couldn't reopen it automatically/i)).toBeTruthy();
    expect(mounted).toHaveLength(1);

    // The action works: it reopens the document and clears the message.
    fireEvent.click(screen.getByRole("button", { name: /reload file/i }));
    await waitFor(() => expect(mounted).toHaveLength(2));
    expect(screen.queryByTestId("onlyoffice-stale-version-notice")).toBeNull();
    expect(live().key).not.toBe(first.key);
  });

  it("the Reload action re-arms automatic recovery for the next version change", async () => {
    await renderEditor();
    act(() => live().events.onRequestRefreshFile!());
    await waitFor(() => expect(mounted).toHaveLength(2));
    act(() => live().events.onRequestRefreshFile!());
    await screen.findByTestId("onlyoffice-stale-version-notice");

    fireEvent.click(screen.getByRole("button", { name: /reload file/i }));
    await waitFor(() => expect(mounted).toHaveLength(3));

    // Analyst-initiated reload clears the cooldown, so the next stale
    // notification recovers on its own again instead of going straight
    // back to the message.
    act(() => live().events.onRequestRefreshFile!());
    await waitFor(() => expect(mounted).toHaveLength(4));
    expect(screen.queryByTestId("onlyoffice-stale-version-notice")).toBeNull();
  });
});

describe("OnlyOfficeEditor — load failure wording", () => {
  it("shows a plain line, no raw code and no Retry, when the viewer is off", async () => {
    apiFetchMock.mockImplementation(() => Promise.reject(new Error("onlyoffice_disabled")));
    render(
      <OnlyOfficeEditor fileId="doc-1" fileName="Test.xlsx" workspaceId="ws-1" isHidden={false} />
    );
    const box = await screen.findByTestId("onlyoffice-load-error");
    expect(box.textContent).toContain("The file viewer is off here.");
    expect(box.textContent).toContain("Download the file to open it.");
    expect(box.textContent).not.toContain("onlyoffice_disabled");
    expect(screen.queryByRole("button", { name: /retry/i })).toBeNull();
  });

  it("falls back to a generic line, with Retry, for a code it does not know", async () => {
    apiFetchMock.mockImplementation(() => Promise.reject(new Error("config_failed")));
    render(
      <OnlyOfficeEditor fileId="doc-1" fileName="Test.xlsx" workspaceId="ws-1" isHidden={false} />
    );
    const box = await screen.findByTestId("onlyoffice-load-error");
    expect(box.textContent).not.toContain("config_failed");
    expect(screen.getByRole("button", { name: /retry/i })).toBeTruthy();
  });
});

describe("OnlyOfficeEditor — a save kept aside after Moe's change (walk 5 Nov b)", () => {
  it("says so in the API's words when the config carries the line", async () => {
    const line =
      "This file is as Moe's change left it. An editor that was open before the change saved its copy afterwards; that copy is kept as version 7.";
    apiFetchMock.mockImplementation(() => Promise.resolve({ ...nextConfig(), keptAside: line }));
    await renderEditor();
    expect((await screen.findByTestId("onlyoffice-kept-aside")).textContent).toBe(line);
  });

  it("shows nothing when the config has no such line", async () => {
    await renderEditor();
    expect(screen.queryByTestId("onlyoffice-kept-aside")).toBeNull();
  });
});
