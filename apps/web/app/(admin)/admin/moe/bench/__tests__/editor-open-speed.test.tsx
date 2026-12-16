// @vitest-environment jsdom

/**
 * Opening a long draft (bench-freeze, 8 Nov): staging froze Chrome when Open was clicked on the ~12 KB draft of
 * skill:chat/CHARACTER.md. The page here loads every content key the registry lists (the ~590 rows GET /keys sends),
 * with CHARACTER.md drafted at about three times its size. Open must land on the key's node with ONE editor, under the
 * section it was opened on (five slots read that key: there used to be five editors, five 13 KB copies, five focus and
 * select passes), and the page must settle inside a budget.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  MOE_CONTENT_KEYS,
  MOE_NODES,
  type ContentKeyRow,
  type ContentKeysResponse,
} from "@simplesurface/shared";

const { apiFetchImpl } = vi.hoisted(() => ({ apiFetchImpl: vi.fn() }));

vi.mock("@/lib/api", () => ({
  apiFetch: (p: string, init?: unknown) => apiFetchImpl(p, init),
  apiDownloadDocument: vi.fn(),
  apiGetSimpleDoc: vi.fn(),
  ApiUnreachableError: class extends Error {},
}));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: true }) }));
vi.mock("@/lib/moe-run", () => ({ runMoe: vi.fn() }));
vi.mock("@/components/workspace/moe-prompt-lazy", () => ({
  MoePrompt: () => <div data-testid="real-chat" />,
}));
vi.mock("@xyflow/react", async (importActual) =>
  (await import("../../bench-next/__tests__/xyflow-mock")).xyflowStandIn(await importActual())
);

import MoeBenchPage from "../page";
import { installFlowShims } from "./dom-shims";

const KEY = "skill:chat/CHARACTER.md";
const CHARACTER = readFileSync(
  path.resolve(__dirname, "../../../../../../../../packages/shared/skills/chat/CHARACTER.md"),
  "utf8"
);
// About 13 KB, every section heading kept (the first copy's "## " headings are the ones the slots name).
const DRAFT = [
  CHARACTER,
  CHARACTER.replace(/## /g, "### "),
  CHARACTER.replace(/## /g, "#### "),
].join("\n");

/** The slots that read a key, as GET /keys names them (apps/api moe-content/service.ts slotsOf). */
function slotsOf(key: string) {
  const out: ContentKeyRow["slots"] = [];
  for (const n of MOE_NODES)
    for (const s of n.slots) {
      if (!s.content) continue;
      if (!new Set([s.content.key, ...(s.content.keys ?? [])]).has(key)) continue;
      out.push({
        nodeId: n.id,
        slotId: s.id,
        ...(s.content.section && s.content.key === key ? { section: s.content.section } : {}),
      });
    }
  return out;
}

function keys(): ContentKeysResponse {
  const rows = MOE_CONTENT_KEYS.map((m): ContentKeyRow => {
    const def =
      m.key === KEY
        ? CHARACTER
        : m.value === "text"
          ? `The default of ${m.key}.\n`.repeat(20)
          : m.value === "number"
            ? 5
            : m.value === "model"
              ? "model-a"
              : m.value === "list"
                ? ["a", "b"]
                : m.value === "table"
                  ? { a: "x" }
                  : {};
    return {
      ...m,
      slots: slotsOf(m.key),
      default: def,
      live: m.key === KEY ? DRAFT.slice(0, 11_000) : null,
      liveHash: "h",
      liveVersion: 7,
      defaultDrift: false,
      ...(m.key === KEY
        ? {
            draft: {
              value: DRAFT,
              baseVersion: 7,
              baseHash: "h",
              changedLive: false,
              tests: [],
              updatedAt: "2026-11-07T10:00:00.000Z",
            },
          }
        : {}),
    };
  });
  return { liveVersion: 7, storeOn: true, canPublish: true, keys: rows };
}

beforeEach(() => {
  installFlowShims();
  apiFetchImpl.mockReset();
  window.localStorage.clear();
  const k = keys();
  apiFetchImpl.mockImplementation((p: string) => {
    if (p.startsWith("/admin/moe/bench/content/keys")) return Promise.resolve(k);
    if (p.startsWith("/admin/moe/bench/runs")) return Promise.resolve({ traceOn: true, runs: [] });
    return Promise.reject(Object.assign(new Error("not_found"), { status: 404 }));
  });
});
afterEach(() => cleanup());

// The whole bench page mounts in jsdom (~3-5 s locally, slower on a shared CI runner): 60 s, as content-page has.
describe("Open on a long draft", { timeout: 60_000 }, () => {
  it("opens one editor under the section's slot, inside the budget", async () => {
    expect(keys().keys.length).toBeGreaterThan(500);
    expect(DRAFT.length).toBeGreaterThan(12_000);
    render(<MoeBenchPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Build" }));
    const tray = await screen.findByTestId("drafts-tray");

    const t0 = performance.now();
    await act(async () => {
      fireEvent.click(within(tray).getByRole("button", { name: "Open" }));
    });
    const editors = await screen.findAllByTestId("content-editor");
    const ms = performance.now() - t0;

    // One editor, the key's, under the slot showing the section Open named (CHARACTER.md's first: what Moe cares about).
    expect(editors).toHaveLength(1);
    expect(editors[0]!.getAttribute("data-key")).toBe(KEY);
    expect(editors[0]!.closest("li")?.getAttribute("data-slot")).toBe("skill:character.cares");
    expect((screen.getByTestId("content-text") as HTMLTextAreaElement).value).toBe(DRAFT);
    // ~160 ms locally; a hung renderer never gets here.
    expect(ms).toBeLessThan(3000);

    // Typing stays light: a keystroke re-renders one 13 KB field, not five.
    const area = screen.getByTestId("content-text") as HTMLTextAreaElement;
    const t1 = performance.now();
    for (let i = 0; i < 10; i++)
      await act(async () => {
        fireEvent.change(area, { target: { value: `${area.value}x` } });
      });
    expect(performance.now() - t1).toBeLessThan(2000);
  });

  it("Edit on another of the key's slots moves the one editor there", async () => {
    render(<MoeBenchPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Build" }));
    const tray = await screen.findByTestId("drafts-tray");
    await act(async () => {
      fireEvent.click(within(tray).getByRole("button", { name: "Open" }));
    });
    await screen.findByTestId("content-editor");
    const sound = document.querySelector('li[data-slot="skill:character.sound"]') as HTMLElement;
    await act(async () => {
      fireEvent.click(within(sound).getByTestId("slot-edit"));
    });
    const editors = screen.getAllByTestId("content-editor");
    expect(editors).toHaveLength(1);
    expect(editors[0]!.closest("li")?.getAttribute("data-slot")).toBe("skill:character.sound");
  });
});
