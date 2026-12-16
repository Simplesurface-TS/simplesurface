// @vitest-environment jsdom

/**
 * Edit → Publish on the bench (the content store, builder C), against mocked routes: the tray shows with drafts and
 * hides without; failing contract tests turn Publish off; the publish dialog's words, its success and its 409 (the
 * conflicts are marked and the keys read again); Roll back opens the dialog; scaffolding and key-less slots stay
 * read-only; the editor saves a draft and shows its tests; and the eval's pure parts.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type {
  ContentKeyRow,
  ContentKeysResponse,
  EvalResponse,
  EvalResultRow,
  MoeSlot,
} from "@simplesurface/shared";

const { apiFetchImpl } = vi.hoisted(() => ({ apiFetchImpl: vi.fn() }));
vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, init?: unknown) => apiFetchImpl(path, init),
  apiDownloadDocument: vi.fn(),
  getActiveClerkToken: async () => "t",
  ApiUnreachableError: class extends Error {},
}));

import {
  ContentStoreContext,
  canPublish,
  changeLine,
  draftRows,
  draftsUsed,
  lineDiff,
  slotKeyMap,
  type ContentStore,
} from "@/lib/moe-bench/content-api";
import { ContentEditor } from "../content-editor";
import { DraftsBar, DraftsTray } from "../drafts-tray";
import { SlotList } from "../node-inspector";
import { PublishDialog } from "../publish-dialog";
import { checkChange, wordDiff } from "../tests-evals-panel";
import { ungraded } from "@/lib/moe-bench/content-eval";
import { VersionsPanel } from "../versions-panel";

const text = (el: Element | null | undefined) => el?.textContent ?? "";
const isDisabled = (el: Element) => (el as HTMLButtonElement).disabled;
const isHidden = (el: Element) => (el as HTMLElement).hidden;
const valueOf = (el: Element) => Number((el as HTMLInputElement).value);

afterEach(() => {
  cleanup();
  apiFetchImpl.mockReset();
});

const ROLE = "prompt:agent.MOE_ROLE";
const STALE = "setting:jobs.stale_ms";

function keyRow(key: string, extra: Partial<ContentKeyRow> = {}): ContentKeyRow {
  const isNum = key.startsWith("setting:");
  return {
    key,
    kind: isNum ? "setting" : "prompt",
    label: isNum ? "A file job is stale after (ms)" : "Moe's role (research loop)",
    value: isNum ? "number" : "text",
    ...(isNum ? { min: 30_000, max: 600_000, step: 1_000 } : {}),
    slots: isNum ? [] : [{ nodeId: "skill.role", slotId: "prompt:moe-role" }],
    default: isNum ? 60_000 : "You are Moe.",
    live: null,
    liveHash: "h",
    liveVersion: 41,
    defaultDrift: false,
    ...extra,
  };
}

function draft(value: unknown, tests: { id: string; ok: boolean; why?: string }[] = []) {
  return {
    value,
    baseVersion: 41,
    baseHash: null,
    changedLive: false,
    tests,
    updatedAt: "2026-10-20T10:00:00.000Z",
  };
}

function fakeStore(keys: ContentKeyRow[], over: Partial<ContentStore> = {}): ContentStore {
  const data: ContentKeysResponse = { liveVersion: 41, storeOn: true, canPublish: true, keys };
  return {
    status: "ready",
    error: null,
    data,
    drafts: draftRows(keys),
    slotKeys: slotKeyMap(keys),
    rowOf: (k: string) => keys.find((r) => r.key === k) ?? null,
    conflicts: new Set<string>(),
    setConflicts: vi.fn(),
    editor: null,
    openEditor: vi.fn(),
    closeEditor: vi.fn(),
    refresh: vi.fn(async () => undefined),
    save: vi.fn(),
    discard: vi.fn(async () => undefined),
    discardAll: vi.fn(async () => undefined),
    ...over,
  } as ContentStore;
}

const pass = [{ id: "fills", ok: true, why: "fills every variable" }];
const fail = [{ id: "secret", ok: false, why: "holds a secret" }];

describe("the drafts tray", () => {
  it("hides with no drafts", () => {
    const store = fakeStore([keyRow(ROLE)]);
    const { container } = render(<DraftsTray store={store} onOpen={vi.fn()} />);
    expect(text(container)).toBe("");
  });

  it("shows one row per drafted key with Open and Discard, and the count in the bar", () => {
    const store = fakeStore([
      keyRow(ROLE, { draft: draft("You are Moe.\nSay first what you could not find.") }),
      keyRow(STALE, { draft: draft(120_000, pass) }),
    ]);
    render(
      <>
        <DraftsBar
          store={store}
          trayOpen
          onToggleTray={vi.fn()}
          onRunTests={vi.fn()}
          onPublish={vi.fn()}
          onVersions={vi.fn()}
        />
        <DraftsTray store={store} onOpen={vi.fn()} />
      </>
    );
    expect(screen.getByRole("button", { name: "2 draft changes" })).toBeTruthy();
    const rows = screen.getAllByTestId("tray-row");
    expect(rows).toHaveLength(2);
    expect(text(rows[0])).toContain('adds "Say first what you could not find."');
    expect(text(rows[0])).toContain("not tested");
    expect(text(rows[1])).toContain("60000 → 120000");
    fireEvent.click(within(rows[0]!).getByRole("button", { name: "Discard" }));
    // One draft goes through the same confirm as Discard all.
    expect(store.discard).not.toHaveBeenCalled();
    fireEvent.click(
      within(screen.getByTestId("discard-one-confirm")).getByRole("button", { name: "Discard" })
    );
    expect(store.discard).toHaveBeenCalledWith(ROLE);
  });

  it("marks a key someone else published", () => {
    const store = fakeStore([keyRow(ROLE, { draft: draft("x", pass) })], {
      conflicts: new Set([ROLE]),
    });
    render(<DraftsTray store={store} onOpen={vi.fn()} />);
    expect(text(screen.getByTestId("tray-conflict"))).toContain(
      "Someone else published this key first"
    );
    expect(text(screen.getByTestId("tray-review"))).toContain(
      "Live changed since your draft · Review"
    );
  });
});

describe("Publish is off until every contract test passes", () => {
  const bar = (store: ContentStore) =>
    render(
      <DraftsBar
        store={store}
        trayOpen
        onToggleTray={vi.fn()}
        onRunTests={vi.fn()}
        onPublish={vi.fn()}
        onVersions={vi.fn()}
      />
    );

  it("off when a test fails, or a draft is untested; on when all pass", () => {
    const failing = fakeStore([
      keyRow(ROLE, { draft: draft("x", pass) }),
      keyRow(STALE, { draft: draft(120_000, fail) }),
    ]);
    bar(failing);
    expect(isDisabled(screen.getByTestId("publish-open"))).toBe(true);
    cleanup();
    expect(canPublish(fakeStore([keyRow(ROLE, { draft: draft("x") })]))).toBe(false);
    const ok = fakeStore([keyRow(ROLE, { draft: draft("x", pass) })]);
    bar(ok);
    expect(isDisabled(screen.getByTestId("publish-open"))).toBe(false);
  });

  it("a warning does not turn it off; the store being off does", () => {
    const warn = [{ id: "lab", ok: true, warn: true, why: "same lab as research" }];
    expect(canPublish(fakeStore([keyRow(ROLE, { draft: draft("x", warn) })]))).toBe(true);
    const off = fakeStore([keyRow(ROLE, { draft: draft("x", pass) })]);
    off.data = { ...off.data!, storeOn: false };
    expect(canPublish(off)).toBe(false);
  });

  it("without the publish permission: no Publish button, the reason instead; drafts and tests stay", () => {
    const store = fakeStore([keyRow(ROLE, { draft: draft("x", pass) })]);
    store.data = { ...store.data!, canPublish: false };
    expect(canPublish(store)).toBe(false);
    bar(store);
    expect(screen.queryByTestId("publish-open")).toBeNull();
    expect(text(screen.getByTestId("publish-no-permission"))).toBe(
      "Publishing needs the publish permission."
    );
    expect(screen.getByRole("button", { name: "Run tests & evals" })).toBeTruthy();
  });

  it("without the publish permission the versions list has no Roll back", async () => {
    // Answer each route with its own shape. The panel also asks for the diff of the two newest versions, and a diff
    // answered with the list's shape (no `keys`) throws while it renders, at whatever moment the answer lands.
    apiFetchImpl.mockImplementation((path: string) =>
      path.startsWith("/admin/moe/bench/content/versions/diff")
        ? Promise.resolve({ a: 40, b: 41, keys: [] })
        : path.startsWith("/admin/moe/bench/content/versions")
          ? Promise.resolve({
              liveVersion: 41,
              versions: [41, 40].map((version) => ({
                version,
                prevVersion: version - 1,
                who: null,
                at: "2026-10-20T10:00:00.000Z",
                note: "",
                changes: [],
                evalId: null,
                evalSummary: null,
                rolledBackFrom: null,
              })),
            })
          : Promise.reject(new Error(`unexpected ${path}`))
    );
    render(<VersionsPanel storeOn canPublish={false} onRollback={vi.fn()} onClose={vi.fn()} />);
    expect(await screen.findAllByTestId("version-row")).toHaveLength(2);
    // Let the diff land before the test ends, so nothing renders after it.
    await screen.findByText("No content differs between these two versions.");
    expect(screen.queryByTestId("version-rollback")).toBeNull();
    expect(text(screen.getByTestId("rollback-no-permission"))).toBe(
      "Publishing needs the publish permission."
    );
  });
});

describe("the publish dialog", () => {
  const target = (rows: ContentKeyRow[]) => ({
    kind: "publish" as const,
    drafts: draftRows(rows),
    liveVersion: 41,
  });
  const rows = [
    keyRow(ROLE, { draft: draft("x", pass) }),
    keyRow(STALE, { draft: draft(120_000, pass) }),
  ];
  /** /keys answers with `keys` (the drafts as the server has them); publish with `publish`. */
  const routes = (publish: () => Promise<unknown>, keys: ContentKeyRow[] = rows) =>
    apiFetchImpl.mockImplementation((path: string) =>
      path === "/admin/moe/bench/content/keys"
        ? Promise.resolve({ liveVersion: 41, storeOn: true, keys })
        : path === "/admin/moe/bench/content/publish"
          ? publish()
          : Promise.reject(new Error(`unexpected ${path}`))
    );
  const publishCalls = () =>
    apiFetchImpl.mock.calls.filter(([p]) => p === "/admin/moe/bench/content/publish");

  it("says what publishing does, publishes on the live version shown, and ends in the new version", async () => {
    routes(() => Promise.resolve({ version: 42 }));
    const store = fakeStore(rows);
    const onPublished = vi.fn();
    render(
      <PublishDialog
        target={target(rows)}
        store={store}
        onClose={vi.fn()}
        onPublished={onPublished}
      />
    );
    expect(text(screen.getByRole("dialog"))).toContain(
      "Publish 2 changes to live. Every user's next turn uses them."
    );
    fireEvent.click(screen.getByTestId("publish-confirm"));
    const done = await screen.findByTestId("publish-done");
    expect(text(done)).toContain("Published as version v42.");
    expect(text(done)).toContain("Every user's next turn uses it.");
    const [, init] = publishCalls()[0] as [string, { method: string; body: string }];
    // It names exactly the keys the dialog listed.
    expect(JSON.parse(init.body)).toMatchObject({ expectedVersion: 41, keys: [ROLE, STALE] });
    expect(onPublished).toHaveBeenCalledWith(42);
    expect(store.refresh).toHaveBeenCalled();
  });

  it("a 409 says someone else published, marks the conflicts and reads the keys again", async () => {
    routes(() =>
      Promise.reject(
        Object.assign(new Error("version_moved"), {
          status: 409,
          body: { error: "version_moved", liveVersion: 43, conflicts: [ROLE] },
        })
      )
    );
    const store = fakeStore(rows);
    render(<PublishDialog target={target(rows)} store={store} onClose={vi.fn()} />);
    fireEvent.click(screen.getByTestId("publish-confirm"));
    expect(text(await screen.findByTestId("publish-failed"))).toContain(
      "Someone else published v43 first"
    );
    expect(store.setConflicts).toHaveBeenCalledWith(new Set([ROLE]));
    expect(store.refresh).toHaveBeenCalled();
    // Trying again from here would publish over their version: the dialog only closes.
    expect(isHidden(screen.getByTestId("publish-confirm"))).toBe(true);
  });

  it("a 422 shows the failing tests and says live is unchanged", async () => {
    routes(() =>
      Promise.reject(
        Object.assign(new Error("tests_failed"), {
          status: 422,
          body: { error: "tests_failed", keys: [{ key: ROLE, tests: fail }] },
        })
      )
    );
    render(<PublishDialog target={target(rows)} store={fakeStore(rows)} onClose={vi.fn()} />);
    fireEvent.click(screen.getByTestId("publish-confirm"));
    const box = await screen.findByTestId("publish-failed");
    expect(text(box)).toContain(
      "Couldn't publish (an automatic test fails on the server). Live is still v41."
    );
    expect(text(box)).toContain("fail · holds a secret");
  });

  it("a refusal with no wording of its own says it can't publish this yet, never the raw code", async () => {
    routes(() => Promise.reject(Object.assign(new Error("weird_internal_code"), { status: 500 })));
    render(<PublishDialog target={target(rows)} store={fakeStore(rows)} onClose={vi.fn()} />);
    fireEvent.click(screen.getByTestId("publish-confirm"));
    const box = text(await screen.findByTestId("publish-failed"));
    expect(box).toContain("Can't publish this yet");
    expect(box).not.toContain("weird_internal_code");
  });

  it("refuses and reads the drafts again when the server's draft set differs from the one shown", async () => {
    // Another tab saved a third draft after the dialog opened.
    const extra = keyRow("prompt:agent.MOE_REACH", { draft: draft("more", pass) });
    routes(() => Promise.resolve({ version: 42 }), [...rows, extra]);
    const store = fakeStore(rows);
    render(<PublishDialog target={target(rows)} store={store} onClose={vi.fn()} />);
    fireEvent.click(screen.getByTestId("publish-confirm"));
    expect(text(await screen.findByTestId("publish-failed"))).toContain(
      "Your drafts changed since this dialog opened"
    );
    expect(publishCalls()).toHaveLength(0);
    expect(store.refresh).toHaveBeenCalled();
    expect(isHidden(screen.getByTestId("publish-confirm"))).toBe(true);
  });

  it("a double click publishes once", async () => {
    let release!: (v: unknown) => void;
    routes(() => new Promise((r) => (release = r)));
    render(<PublishDialog target={target(rows)} store={fakeStore(rows)} onClose={vi.fn()} />);
    const btn = screen.getByTestId("publish-confirm");
    fireEvent.click(btn);
    fireEvent.click(btn);
    await waitFor(() => expect(publishCalls()).toHaveLength(1));
    release({ version: 42 });
    await screen.findByTestId("publish-done");
    expect(publishCalls()).toHaveLength(1);
  });

  it("a roll back refused by a 409 says so in its own words and asks for the versions again", async () => {
    apiFetchImpl.mockRejectedValue(
      Object.assign(new Error("version_moved"), {
        status: 409,
        body: { error: "version_moved", liveVersion: 43, conflicts: [] },
      })
    );
    const store = fakeStore([]);
    const onVersionsChanged = vi.fn();
    render(
      <PublishDialog
        target={{ kind: "rollback", version: 40, liveVersion: 41 }}
        store={store}
        onClose={vi.fn()}
        onVersionsChanged={onVersionsChanged}
      />
    );
    fireEvent.click(screen.getByTestId("publish-confirm"));
    const box = await screen.findByTestId("publish-failed");
    expect(text(box)).toContain("the roll back did not happen");
    expect(text(box)).not.toContain("drafts");
    expect(onVersionsChanged).toHaveBeenCalled();
    expect(store.setConflicts).not.toHaveBeenCalled();
  });
});

describe("the publish block (B1)", () => {
  it("Publish stays off while a draft's live changed or a refused publish named it", () => {
    const moved = fakeStore([keyRow(ROLE, { draft: { ...draft("x", pass), changedLive: true } })]);
    expect(canPublish(moved)).toBe(false);
    const named = fakeStore([keyRow(ROLE, { draft: draft("x", pass) })], {
      conflicts: new Set([ROLE]),
    });
    expect(canPublish(named)).toBe(false);
  });
});

describe("versions", () => {
  it("says it is loading, then says there are no versions yet", async () => {
    apiFetchImpl.mockImplementation((path: string) =>
      path.startsWith("/admin/moe/bench/content/versions")
        ? Promise.resolve({ liveVersion: null, versions: [] })
        : Promise.reject(new Error(`unexpected ${path}`))
    );
    render(<VersionsPanel storeOn onRollback={vi.fn()} onClose={vi.fn()} />);
    expect(text(screen.getByTestId("versions-loading"))).toContain("Loading versions…");
    expect(text(await screen.findByTestId("versions-empty"))).toContain("No versions yet");
    expect(screen.queryByTestId("versions-loading")).toBeNull();
  });

  it("lists who, when, the note and the evals, and Roll back opens the dialog that rolls back", async () => {
    apiFetchImpl.mockImplementation((path: string) => {
      if (path.startsWith("/admin/moe/bench/content/versions/diff"))
        return Promise.resolve({ a: 40, b: 41, keys: [{ key: ROLE, a: "old", b: "new" }] });
      if (path.startsWith("/admin/moe/bench/content/versions/40/rollback"))
        return Promise.resolve({ version: 42 });
      if (path.startsWith("/admin/moe/bench/content/versions"))
        return Promise.resolve({
          liveVersion: 41,
          versions: [
            {
              version: 41,
              prevVersion: 40,
              who: { id: "u", email: "joshua@example.com" },
              at: "2026-10-20T10:00:00.000Z",
              note: "names the real button",
              changes: [{ key: ROLE, before: null, after: "h1" }],
              evalId: null,
              evalSummary: {
                live: { passed: 4, total: 5 },
                draft: { passed: 5, total: 5 },
                usd: 0.4,
              },
              rolledBackFrom: null,
            },
            {
              version: 40,
              prevVersion: 0,
              who: null,
              at: "2026-10-19T10:00:00.000Z",
              note: "",
              changes: [{ key: ROLE, before: null, after: "h0" }],
              evalId: null,
              evalSummary: null,
              rolledBackFrom: null,
            },
          ],
        });
      return Promise.reject(new Error(`unexpected ${path}`));
    });
    const onRollback = vi.fn();
    render(<VersionsPanel storeOn onRollback={onRollback} onClose={vi.fn()} />);
    const rows = await screen.findAllByTestId("version-row");
    expect(text(rows[0])).toContain("v41");
    expect(text(rows[0])).toContain("joshua@example.com");
    expect(text(rows[0])).toContain("names the real button");
    expect(text(rows[0])).toContain("live 4 of 5 → draft 5 of 5 turns pass every check");
    expect(text(rows[1])).toContain("not run");
    // The newest against the one before it, by default.
    expect(text(await screen.findByTestId("versions-diff"))).toContain("Diff · v40 → v41");
    // The live version has no roll back; an older one does.
    expect(within(rows[0]!).queryByTestId("version-rollback")).toBeNull();
    fireEvent.click(within(rows[1]!).getByTestId("version-rollback"));
    expect(onRollback).toHaveBeenCalledWith(40, 41);

    render(
      <PublishDialog
        target={{ kind: "rollback", version: 40, liveVersion: 41 }}
        store={fakeStore([])}
        onClose={vi.fn()}
      />
    );
    expect(text(screen.getByRole("dialog"))).toContain("Roll back to v40?");
    fireEvent.click(screen.getByTestId("publish-confirm"));
    expect(text(await screen.findByTestId("publish-done"))).toContain("v42");
    const call = apiFetchImpl.mock.calls.find(([p]) => String(p).includes("/rollback"))!;
    expect(JSON.parse((call[1] as { body: string }).body)).toMatchObject({ expectedVersion: 41 });
  });
});

describe("slots in the inspector", () => {
  const slots: MoeSlot[] = [
    { id: "prompt:moe-role", kind: "prompt", label: "Moe's role", path: "a.ts", fence: "content" },
    { id: "copy:stopped", kind: "copy", label: "Stopped notice", path: "b.ts", fence: "content" },
    { id: "code:stale", kind: "code", label: "Stale jobs failed", path: "c.ts", fence: "scaffold" },
  ];

  it("edits a content slot with a key; scaffolding and key-less content stay read-only", () => {
    const store = fakeStore([keyRow(ROLE)]);
    render(
      <ContentStoreContext.Provider value={store}>
        <SlotList slots={slots} nodeId="skill.role" />
      </ContentStoreContext.Provider>
    );
    const row = (id: string) => document.querySelector(`[data-slot="${id}"]`) as HTMLElement;
    fireEvent.click(within(row("prompt:moe-role")).getByTestId("slot-edit"));
    expect(store.openEditor).toHaveBeenCalledWith(ROLE, undefined);
    expect(text(within(row("copy:stopped")).getByTestId("slot-not-yet"))).toContain(
      "Not editable yet (v1.1)"
    );
    expect(within(row("copy:stopped")).queryByTestId("slot-edit")).toBeNull();
    expect(
      isDisabled(within(row("code:stale")).getByRole("button", { name: "Hand to agent" }))
    ).toBe(true);
    expect(within(row("code:stale")).queryByTestId("slot-edit")).toBeNull();
  });

  it("off the bench page (no store) the list is as it was: no controls", () => {
    render(<SlotList slots={slots} nodeId="skill.role" />);
    expect(screen.queryByTestId("slot-edit")).toBeNull();
    expect(screen.queryByText("Hand to agent")).toBeNull();
  });
});

describe("the editor", () => {
  it("adds a draft and shows its contract tests inline", async () => {
    const row = keyRow(ROLE);
    const save = vi.fn(async () => ({ key: ROLE, ...draft("You are Moe. Plainly.", pass) }));
    render(<ContentEditor row={row} store={{ save, discard: vi.fn() }} />);
    fireEvent.change(screen.getByTestId("content-text"), {
      target: { value: "You are Moe. Plainly." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add to drafts" }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(ROLE, { value: "You are Moe. Plainly." })
    );
    expect(text(await screen.findByTestId("content-tests"))).toContain(
      "pass · fills every variable"
    );
  });

  it("a number steps within its range", () => {
    const row = keyRow(STALE);
    render(<ContentEditor row={row} store={{ save: vi.fn(), discard: vi.fn() }} />);
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(valueOf(screen.getByTestId("content-number"))).toBe(61_000);
  });

  it("a setting with named values is a pick that stores the number (Off / On)", () => {
    const row = keyRow("setting:image.enabled", {
      label: "Drawing pictures: off or on",
      min: 0,
      max: 1,
      step: 1,
      default: 0,
      choices: ["Off", "On"],
    });
    render(<ContentEditor row={row} store={{ save: vi.fn(), discard: vi.fn() }} />);
    const pick = screen.getByTestId("content-choice") as HTMLSelectElement;
    expect([...pick.options].map((o) => [o.text, o.value])).toEqual([
      ["Off", "0"],
      ["On", "1"],
    ]);
    expect(pick.value).toBe("0");
    fireEvent.change(pick, { target: { value: "1" } });
    expect((screen.getByTestId("content-choice") as HTMLSelectElement).value).toBe("1");
    expect(screen.queryByTestId("content-number")).toBeNull();
  });
});

describe("eval and diff helpers", () => {
  const result = (arm: "draft" | "live", item: number, turn: number, checks: [string, boolean][]) =>
    ({
      arm,
      item,
      turn,
      passed: checks.every(([, p]) => p),
      checks: checks.map(([id, passed]) => ({ id, passed })),
      usd: 0.01,
      reply: "",
    }) as EvalResultRow;

  it("ungraded: what a run or a resume still has to do, per item and arm", () => {
    const ev = {
      mode: "both",
      plan: [
        {
          sourceRunId: "r",
          tier: "casual",
          messages: ["a", "b"],
          gradeTurns: [0, 1],
          recorded: {},
        },
      ],
      results: [result("draft", 0, 0, [["x", true]])],
    } as unknown as EvalResponse;
    expect(ungraded(ev)).toEqual([
      { item: 0, arm: "draft", turns: [1] },
      { item: 0, arm: "live", turns: [0, 1] },
    ]);
    expect(ungraded({ ...ev, mode: "vs_recording" })).toEqual([
      { item: 0, arm: "draft", turns: [1] },
    ]);
  });

  it("checkChange names the checks that flipped", () => {
    expect(
      checkChange(
        result("live", 0, 0, [
          ["voice_clean", false],
          ["point_first", true],
        ]),
        result("draft", 0, 0, [
          ["voice_clean", true],
          ["point_first", true],
        ])
      )
    ).toBe("voice_clean now passes");
    expect(
      checkChange(result("live", 0, 0, [["x", true]]), result("draft", 0, 0, [["x", true]]))
    ).toBe("no change");
  });

  it("wordDiff keeps the shared words and marks the rest", () => {
    const parts = wordDiff("Click Start on the offer", "Press Make slides on the offer");
    expect(parts.filter((p) => p.op === "del").map((p) => p.text.trim())).toEqual(["Click Start"]);
    expect(parts.filter((p) => p.op === "add").map((p) => p.text.trim())).toEqual([
      "Press Make slides",
    ]);
  });

  it("changeLine says a draft's change in a line", () => {
    expect(changeLine("a\nb", "a\nb\nc")).toBe('adds "c"');
    expect(changeLine(60_000, 120_000)).toBe("60000 → 120000");
    expect(changeLine("x", null, true)).toBe("back to the repo default");
  });
});

describe("contract changes from A2", () => {
  it("a slot that reads several keys shows one editor per key, grouped under it", () => {
    const casual = keyRow("model:research.casual", {
      kind: "model",
      value: "model",
      default: "m-casual",
      slots: [],
    });
    const serious = keyRow("model:research.serious", {
      kind: "model",
      value: "model",
      default: "m-serious",
      slots: [],
    });
    const slot: MoeSlot = {
      id: "config:model.research",
      kind: "config",
      label: "Research models",
      path: "models.ts",
      fence: "content",
      content: {
        key: "model:research.casual",
        keys: ["model:research.casual", "model:research.serious"],
      },
    };
    const store = fakeStore([casual, serious], {
      editor: { key: "model:research.casual", nonce: 1 },
    });
    render(
      <ContentStoreContext.Provider value={store}>
        <SlotList slots={[slot]} nodeId="turn.research" />
      </ContentStoreContext.Provider>
    );
    const editors = within(screen.getByTestId("slot-editors")).getAllByTestId("content-editor");
    expect(editors.map((e) => e.getAttribute("data-key"))).toEqual([
      "model:research.casual",
      "model:research.serious",
    ]);
  });

  it("draftsUsed reads the gate row's content record", () => {
    const gate = (draft: boolean) => [
      { kind: "gate", output: { content: { version: 3, draft, keys: [] } } },
    ];
    expect(draftsUsed(gate(true))).toBe(true);
    expect(draftsUsed(gate(false))).toBe(false);
    expect(draftsUsed([{ kind: "gate", output: { model: "x" } }])).toBeNull();
    expect(draftsUsed(null)).toBeNull();
  });
});

describe("the line diff (M2)", () => {
  it("shows a repeated line added and lines that only moved", () => {
    const dup = lineDiff("- a\n- b", "- a\n- b\n- b");
    expect(dup.added).toEqual(["- b"]);
    expect(dup.removed).toEqual([]);
    expect(changeLine("- a\n- b", "- a\n- b\n- b")).toBe('adds "- b"');
    const moved = lineDiff("## One\n## Two", "## Two\n## One");
    expect(moved.added.length + moved.removed.length).toBeGreaterThan(0);
    expect(changeLine("## One\n## Two", "## Two\n## One")).not.toBe("no change");
  });
});

describe("invalid evals (draft not applied)", () => {
  it("show no score and say why", async () => {
    const { resultInvalid, evalInvalid } = await import("../tests-evals-panel");
    const row = (arm: "draft" | "live", draftApplied: boolean) =>
      ({
        arm,
        item: 0,
        turn: 0,
        passed: true,
        checks: [],
        usd: 0,
        reply: "",
        draftApplied,
        contentVersion: 1,
      }) as EvalResultRow;
    expect(resultInvalid(row("draft", false))).toBe(true);
    expect(resultInvalid(row("live", true))).toBe(true);
    expect(resultInvalid(row("draft", true))).toBe(false);
    const ev = {
      summary: { live: null, draft: { passed: 1, total: 1 }, usd: 0, invalid: "draft_not_applied" },
      results: [],
    } as unknown as EvalResponse;
    expect(evalInvalid(ev)).toBe("draft_not_applied");
  });
});

describe("the spend cap input (M3)", () => {
  it("parses on submit, never clamps mid-typing, and never yields NaN", async () => {
    const { parseCap, parseTurns } = await import("../tests-evals-panel");
    expect(parseCap("")).toBeNull();
    expect(parseCap("0.")).toBeNull();
    expect(parseCap("abc")).toBeNull();
    expect(parseCap("0.25")).toBe(0.25);
    expect(parseCap("25")).toBeNull();
    expect(parseTurns("3")).toBe(3);
    expect(parseTurns("2.5")).toBeNull();
  });
});
