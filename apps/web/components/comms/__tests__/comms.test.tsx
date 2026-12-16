// @vitest-environment jsdom

/**
 * Comms in the app: the feedback dialog (from the menu and from an answer, with a picture picked or pasted, and the
 * thanks after sending), the problem line under the top bar (dismiss), the bell (unread dot, read on close), and the
 * byline's "Something wrong?".
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { apiFetchImpl } = vi.hoisted(() => ({ apiFetchImpl: vi.fn() }));
vi.mock("@/lib/api", () => ({
  API_URL: "https://api.test",
  apiFetch: (path: string, init?: RequestInit) => apiFetchImpl(path, init),
  getActiveClerkToken: async () => "tok",
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/workspace/w1" }));

import { FeedbackDialog } from "../feedback-dialog";
import { NoticeLine } from "../notice-line";
import { NoticeBell } from "../notice-bell";
import { AnswerActions } from "@/components/moe/lead/answer-byline";
import { openFeedback, useFeedbackStore, useNoticesStore, type NoticeItem } from "@/lib/comms";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useSessionsStore } from "@/lib/sessions-store";

const png = (size = 10) => new File([new Uint8Array(size)], "shot.png", { type: "image/png" });

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: "f1" }), { status: 201 }));
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal(
    "URL",
    Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => {} })
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  apiFetchImpl.mockReset();
  useFeedbackStore.setState({ open: false, turn: null, hosted: false });
  useNoticesStore.setState({ problem: null, items: [] });
});

function sentForm(): FormData {
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  expect(url).toBe("https://api.test/feedback");
  expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tok");
  return init.body as FormData;
}

describe("feedback dialog", () => {
  it("from an answer: that chat and answer go with it, and a picked picture; then the thanks", async () => {
    const user = userEvent.setup();
    render(<FeedbackDialog />);
    act(() => openFeedback({ threadId: "run-1", messageId: "msg-1" }));
    expect(screen.getByRole("heading", { name: "Something wrong?" })).toBeDefined();
    const send = screen.getByTestId("feedback-send");
    expect((send as HTMLButtonElement).disabled).toBe(true);

    await user.type(screen.getByTestId("feedback-text"), "The total is wrong");
    await user.upload(screen.getByTestId("feedback-picture-input"), png());
    expect(screen.getByTestId("feedback-picture-preview")).toBeDefined();
    await user.click(send);

    await screen.findByText("Thanks — we'll reply here and by email.");
    const form = sentForm();
    expect(form.get("text")).toBe("The total is wrong");
    expect(form.get("threadId")).toBe("run-1");
    expect(form.get("messageId")).toBe("msg-1");
    expect(form.get("pagePath")).toBe("/workspace/w1");
    expect((form.get("picture") as File).type).toBe("image/png");
  });

  it("from the menu: the open workspace and its current chat go with it; a pasted picture is taken", async () => {
    useWorkspaceStore.setState({ activeWorkspace: { id: "w1" } as never });
    useSessionsStore.setState({ currentRunIdIn: (w) => (w === "w1" ? "run-9" : null) });
    const user = userEvent.setup();
    render(<FeedbackDialog />);
    act(() => openFeedback());
    expect(screen.getByRole("heading", { name: "Send feedback" })).toBeDefined();
    await user.type(screen.getByTestId("feedback-text"), "Add a dark chart theme");
    fireEvent.paste(screen.getByTestId("feedback-text"), { clipboardData: { files: [png()] } });
    expect(screen.getByTestId("feedback-picture-preview")).toBeDefined();
    await user.click(screen.getByTestId("feedback-send"));
    await screen.findByText("Thanks — we'll reply here and by email.");
    const form = sentForm();
    expect(form.get("workspaceId")).toBe("w1");
    expect(form.get("threadId")).toBe("run-9");
    expect(form.get("messageId")).toBeNull();
    useWorkspaceStore.setState({ activeWorkspace: null });
  });

  it("refuses a file that is not a picture, and one over 5 MB; says so when sending fails", async () => {
    const user = userEvent.setup({ applyAccept: false });
    render(<FeedbackDialog />);
    act(() => openFeedback());
    const input = screen.getByTestId("feedback-picture-input");
    await user.upload(input, new File(["x"], "a.pdf", { type: "application/pdf" }));
    expect(screen.getByRole("alert").textContent).toBe(
      "Only a picture can go here (PNG, JPEG or WebP)."
    );
    await user.upload(input, png(5 * 1024 * 1024 + 1));
    expect(screen.getByRole("alert").textContent).toBe(
      "That picture is over 5 MB. Try a smaller one."
    );
    expect(screen.queryByTestId("feedback-picture-preview")).toBeNull();

    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 500 }));
    await user.type(screen.getByTestId("feedback-text"), "x");
    await user.click(screen.getByTestId("feedback-send"));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe("Couldn't send. Try again.")
    );
  });
});

const notice = (over: Partial<NoticeItem>): NoticeItem => ({
  id: "n1",
  kind: "news",
  title: "New charts",
  body: "",
  severity: "normal",
  startsAt: "2026-11-12T00:00:00.000Z",
  unread: false,
  ...over,
});

describe("notice line", () => {
  it("shows a posted problem under the top bar until dismissed", async () => {
    apiFetchImpl.mockResolvedValue({
      problem: notice({
        id: "p1",
        kind: "problem",
        title: "Moe is slow",
        body: "A provider is out.",
      }),
      items: [],
    });
    render(<NoticeLine />);
    const line = await screen.findByTestId("notice-line");
    expect(line.textContent).toContain("Moe is slow — A provider is out.");
    expect(apiFetchImpl).toHaveBeenCalledWith("/notices", undefined);

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByTestId("notice-line")).toBeNull();
    expect(apiFetchImpl).toHaveBeenCalledWith("/notices/p1/dismiss", { method: "POST" });
  });

  it("shows nothing when there is no problem", async () => {
    apiFetchImpl.mockResolvedValue({ problem: null, items: [] });
    render(<NoticeLine />);
    await waitFor(() => expect(apiFetchImpl).toHaveBeenCalled());
    expect(screen.queryByTestId("notice-line")).toBeNull();
  });
});

describe("notice bell", () => {
  it("a dot while something is unread; the list on open; read when closed", async () => {
    apiFetchImpl.mockResolvedValue(undefined);
    useNoticesStore.setState({
      items: [
        notice({
          id: "r1",
          kind: "reply",
          title: "Reply to your feedback",
          body: "Fixed!",
          unread: true,
        }),
        notice({ id: "n2" }),
      ],
    });
    const user = userEvent.setup();
    render(<NoticeBell />);
    expect(screen.getByTestId("notice-bell-dot")).toBeDefined();
    await user.click(screen.getByTestId("notice-bell"));
    expect(await screen.findByText("Fixed!")).toBeDefined();
    expect(screen.getAllByTestId("notice-item")).toHaveLength(2);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByTestId("notice-bell-dot")).toBeNull());
    expect(apiFetchImpl).toHaveBeenCalledWith("/notices/read", {
      method: "POST",
      body: JSON.stringify({ ids: ["r1"] }),
    });
  });

  it("says when there is nothing", async () => {
    const user = userEvent.setup();
    render(<NoticeBell />);
    await user.click(screen.getByTestId("notice-bell"));
    expect(await screen.findByText("Nothing new.")).toBeDefined();
  });
});

describe("byline: Something wrong?", () => {
  it("shows the link on a saved answer and opens the dialog with that answer", () => {
    const onSomethingWrong = vi.fn(() => openFeedback({ threadId: "run-1", messageId: "m-1" }));
    useFeedbackStore.setState({ hosted: true });
    render(
      <AnswerActions
        actions={{
          copied: false,
          onCopy: () => {},
          canvasLink: null,
          onAddToReport: null,
          onSomethingWrong,
        }}
      />
    );
    fireEvent.click(screen.getByTestId("moe-something-wrong"));
    expect(screen.getByTestId("moe-something-wrong").textContent).toBe("Something wrong?");
    expect(useFeedbackStore.getState()).toMatchObject({
      open: true,
      turn: { threadId: "run-1", messageId: "m-1" },
    });
  });

  it("no link where the feedback dialog is not mounted (the Bench dock, the public demo)", () => {
    render(
      <AnswerActions
        actions={{
          copied: false,
          onCopy: () => {},
          canvasLink: null,
          onAddToReport: null,
          onSomethingWrong: () => {},
        }}
      />
    );
    expect(screen.queryByTestId("moe-something-wrong")).toBeNull();
  });

  it("no link without it (an answer not saved yet)", () => {
    render(
      <AnswerActions
        actions={{ copied: false, onCopy: () => {}, canvasLink: null, onAddToReport: null }}
      />
    );
    expect(screen.queryByTestId("moe-something-wrong")).toBeNull();
  });
});
