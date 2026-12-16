// @vitest-environment jsdom

/**
 * Item 22: when the report takes a filing back on its own (Remove on the last block the filing wrote), the chat's
 * filed line for it reads as taken back now, without a reload.
 */
import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { Filing } from "@simplesurface/shared";
import type { ChatMessage } from "@/components/workspace/moe-prompt";
import { useFiling } from "../use-filing";
import { announceFilingUndone } from "../show-filing";

const filing = (over: Partial<Filing> = {}): Filing =>
  ({
    id: "f1",
    threadId: "t1",
    documentId: "d1",
    entries: [{ name: "Market size" }],
    undone: false,
    ...over,
  }) as unknown as Filing;

describe("a filing the report took back", () => {
  it("marks that filing undone on the message that shows it, and leaves other messages alone", () => {
    let messages: ChatMessage[] = [
      { role: "user", content: "add it" },
      {
        role: "assistant",
        content: "Done",
        filing: { kind: "filed", key: "fl-1", filing: filing() },
      },
      {
        role: "assistant",
        content: "Other",
        filing: { kind: "filed", key: "fl-2", filing: filing({ id: "f9" }) },
      },
    ];
    const setMessages = vi.fn((u: ChatMessage[] | ((p: ChatMessage[]) => ChatMessage[])) => {
      messages = typeof u === "function" ? u(messages) : u;
    });
    renderHook(() =>
      useFiling({
        setMessages: setMessages as never,
        getMessages: () => messages,
        getThreadId: () => "t1",
        getOpenDocumentId: () => "d1",
        fillComposer: vi.fn(),
        sendReply: vi.fn(),
      })
    );
    act(() => announceFilingUndone(filing({ undone: true })));
    const first = messages[1]!.filing as { kind: "filed"; filing: Filing };
    const second = messages[2]!.filing as { kind: "filed"; filing: Filing };
    expect(first.filing.undone).toBe(true);
    expect(second.filing.undone).toBe(false);
  });
});
