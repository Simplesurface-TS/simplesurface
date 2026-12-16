// @vitest-environment jsdom

import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";

const api = vi.hoisted(() => ({ apiExportDocx: vi.fn() }));
vi.mock("@/lib/api-smart-update", () => api);
const toast = vi.hoisted(() => vi.fn());
vi.mock("@simplesurface/ui", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@simplesurface/ui")>()),
  toast,
}));

import { useSmartUpdate } from "../use-smart-update";
import type { ChatMessage } from "@/components/workspace/moe-prompt";

const DOC = { id: "11111111-1111-4111-8111-111111111111", title: "Market report" };

function setup(over: { threadId?: string | null; target?: typeof DOC | null } = {}) {
  const onAddEverything = vi.fn();
  const view = renderHook(() => {
    const [messages, setMessages] = useState<ChatMessage[]>([]);
    const su = useSmartUpdate({
      setMessages,
      getThreadId: () => (over.threadId === undefined ? "t1" : over.threadId),
      getTarget: () => (over.target === undefined ? DOC : over.target),
      onAddEverything,
    });
    return { messages, su };
  });
  return { view, onAddEverything };
}

beforeEach(() => {
  api.apiExportDocx.mockReset();
  toast.mockReset();
});
afterEach(cleanup);

describe("useSmartUpdate", () => {
  it("/update on the open document adds everything from the chat to it, and shows the typed message", () => {
    const { view, onAddEverything } = setup();
    act(() => {
      view.result.current.su.start("update", "/update");
    });
    expect(view.result.current.messages).toEqual([{ role: "user", content: "/update" }]);
    expect(onAddEverything).toHaveBeenCalledWith("t1", DOC.id);
  });

  it("/update with no document open or mentioned still adds: the thread's own report, or the aim question", () => {
    const { view, onAddEverything } = setup({ target: null });
    act(() => {
      view.result.current.su.start("update", "/update");
    });
    expect(onAddEverything).toHaveBeenCalledWith("t1", null);
    expect(view.result.current.messages).toHaveLength(1);
  });

  it("says so, and adds nothing to the thread, in a chat with no run yet", () => {
    const { view } = setup({ threadId: null });
    let started = true;
    act(() => {
      started = view.result.current.su.start("update", "/update");
    });
    expect(started).toBe(false);
    expect(view.result.current.messages).toEqual([]);
    expect(toast).toHaveBeenCalledWith(expect.stringContaining("Ask Moe something first"));
  });

  it("/docx makes the DOCX file and puts its file card on the message", async () => {
    api.apiExportDocx.mockResolvedValue({ documentId: "w1", fileName: "Market report.docx" });
    const { view } = setup();
    act(() => {
      view.result.current.su.start("docx", "/docx");
    });
    expect(view.result.current.messages[1]!.updateCard).toMatchObject({ kind: "working" });
    await waitFor(() =>
      expect(view.result.current.messages[1]!.document).toEqual({
        documentId: "w1",
        title: "Market report.docx",
        format: "docx",
      })
    );
    expect(api.apiExportDocx).toHaveBeenCalledWith(DOC.id);
    expect(view.result.current.messages[1]!.content).toBe("Made a DOCX file from 'Market report'.");
  });

  // Launch A-N5, review S5: a refused request never shows its raw code.
  it("a company refusal on the DOCX file reads as the plain line naming the admin", async () => {
    api.apiExportDocx.mockRejectedValue(
      Object.assign(new Error("org_balance_not_set_up"), {
        status: 402,
        body: {
          error: "org_balance_not_set_up",
          scope: "org",
          role: "member",
          admins: ["Joshua Soans"],
        },
      })
    );
    const { view } = setup();
    act(() => {
      view.result.current.su.choose(
        { kind: "choose", key: "k1", command: "docx", decided: false },
        DOC
      );
    });
    await waitFor(() => expect(api.apiExportDocx).toHaveBeenCalled());
    await waitFor(() =>
      expect(view.result.current.messages.at(-1)!.updateCard).toMatchObject({ kind: "note" })
    );
    const text = (view.result.current.messages.at(-1)!.updateCard as { text: string }).text;
    expect(text).toBe(
      "Couldn't make the DOCX file. Your company's shared balance isn't set up yet. Ask Joshua Soans, your company's admin, to set it up."
    );
    expect(text).not.toContain("org_balance_not_set_up");
  });

  it("an empty personal balance on the DOCX file reads as the plain balance line", async () => {
    api.apiExportDocx.mockRejectedValue(
      Object.assign(new Error("out_of_budget"), { status: 402, body: { error: "out_of_budget" } })
    );
    const { view } = setup();
    act(() => {
      view.result.current.su.choose(
        { kind: "choose", key: "k2", command: "docx", decided: false },
        DOC
      );
    });
    await waitFor(() =>
      expect(view.result.current.messages.at(-1)!.updateCard).toMatchObject({ kind: "note" })
    );
    expect((view.result.current.messages.at(-1)!.updateCard as { text: string }).text).toBe(
      "Couldn't make the DOCX file. Your balance has run out. Add funds to keep going."
    );
  });
});
