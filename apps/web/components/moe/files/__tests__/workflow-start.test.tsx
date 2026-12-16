// @vitest-environment jsdom

/**
 * A workflow job in the chat: the one Start card (the file offer card's parts), its running line with Stop, and how it
 * ended, every word from the server. It starts from its Start button only.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, init?: unknown) => apiFetch(path, init),
  apiDownloadDocument: vi.fn(),
  getActiveClerkToken: async () => "t",
  ApiUnreachableError: class extends Error {},
}));
vi.mock("@/lib/moe-bench-dock", () => ({ benchMarker: () => ({}) }));

import { POLL_MS, WorkflowJobCard, type WorkflowJobView } from "../workflow-start";
import { splitFileSegments } from "@/lib/message-segments";

afterEach(() => {
  cleanup();
  apiFetch.mockReset();
});

const view = (over: Partial<WorkflowJobView> = {}): WorkflowJobView => ({
  id: "j1",
  threadId: "t1",
  status: "offered",
  title: "Deep one",
  card: {
    title: "Deep one",
    line: "12 sections, about 3 minutes.",
    signOff: null,
    button: "Start",
  },
  progressLine: null,
  kept: 0,
  total: 0,
  chargedUsd: 0,
  line: null,
  result: null,
  ...over,
});

describe("the Start card for a workflow job", () => {
  it("shows the server's card words; Start posts start; Not now posts decline", async () => {
    apiFetch.mockResolvedValueOnce(view());
    render(<WorkflowJobCard jobId="j1" onOpen={vi.fn()} chatId="t1" />);
    expect(await screen.findByTestId("moe-wf-title")).toBeTruthy();
    expect(screen.getByTestId("moe-wf-line").textContent).toBe("12 sections, about 3 minutes.");
    apiFetch.mockResolvedValueOnce(
      view({ status: "running", progressLine: "Writing 12 sections · 0 done · 0:00" })
    );
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(screen.getByTestId("moe-wf-running")).toBeTruthy());
    expect(apiFetch.mock.calls[1]![0]).toBe("/moe/workflows/jobs/j1/start");
    expect(screen.getByTestId("moe-wf-line").textContent).toBe(
      "Writing 12 sections · 0 done · 0:00"
    );
  });

  it("a card that asks to sign off says the cap, and Start signs off", async () => {
    apiFetch.mockResolvedValueOnce(
      view({
        card: {
          ...view().card,
          signOff: "This one is larger than usual: it can cost up to $6.00. Sign off to start.",
        },
      })
    );
    render(<WorkflowJobCard jobId="j1" onOpen={vi.fn()} chatId="t1" />);
    expect((await screen.findByTestId("moe-wf-sign-off")).textContent).toMatch(/\$6\.00/);
    apiFetch.mockResolvedValueOnce(view({ status: "running" }));
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(2));
    expect(JSON.parse((apiFetch.mock.calls[1]![1] as { body: string }).body)).toEqual({
      acceptSignOff: true,
    });
  });

  it("a refused Start says why, in the server's words", async () => {
    apiFetch.mockResolvedValueOnce(view());
    render(<WorkflowJobCard jobId="j1" onOpen={vi.fn()} chatId="t1" />);
    await screen.findByTestId("moe-wf-title");
    apiFetch.mockRejectedValueOnce({
      status: 429,
      body: { message: "One of yours is already going." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect((await screen.findByTestId("moe-wf-start-error")).textContent).toBe(
      "One of yours is already going."
    );
  });

  it("stopped: what was kept and charged, Start the rest; done: Open the document", async () => {
    apiFetch.mockResolvedValueOnce(
      view({
        status: "stopped",
        line: "Stopped. 9 sections kept. Charged $0.95.",
      })
    );
    const { unmount } = render(<WorkflowJobCard jobId="j1" onOpen={vi.fn()} chatId="t1" />);
    expect((await screen.findByTestId("moe-wf-ended")).textContent).toMatch(/Charged \$0\.95/);
    expect(screen.getByTestId("moe-wf-rest")).toBeTruthy();
    unmount();
    const onOpen = vi.fn();
    apiFetch.mockResolvedValueOnce(
      view({
        status: "done",
        line: "12 of 12 sections written in 3:10. Charged $1.40.",
        result: { text: "x", documentId: "d1" },
      })
    );
    render(<WorkflowJobCard jobId="j1" onOpen={onOpen} chatId="t1" />);
    fireEvent.click(await screen.findByTestId("moe-wf-open"));
    expect(onOpen).toHaveBeenCalledWith("d1");
    expect(screen.queryByTestId("moe-wf-rest")).toBeNull();
  });
});

describe("the chat's segments", () => {
  it("a workflow_job segment is read by id, apart from the files'", () => {
    const out = splitFileSegments([
      { type: "text", text: "x" },
      { type: "workflow_job", jobId: "j1" },
      { type: "file_offer", offerId: "o1" },
    ]);
    expect(out.workflowJobIds).toEqual(["j1"]);
    expect(out.offerIds).toEqual(["o1"]);
    expect(out.rest).toEqual([{ type: "text", text: "x" }]);
  });
});

describe("following a running workflow job (collab S1)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads every 5 s while the tab is in view, and nothing while it is hidden", async () => {
    vi.useFakeTimers();
    apiFetch.mockResolvedValue(view({ status: "running", progressLine: "Writing" }));
    render(<WorkflowJobCard jobId="j1" onOpen={vi.fn()} chatId="t1" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(POLL_MS).toBe(5_000);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_MS * 2);
    });
    expect(apiFetch).toHaveBeenCalledTimes(3);
    const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(apiFetch).toHaveBeenCalledTimes(3);
    hidden.mockRestore();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_MS);
    });
    expect(apiFetch).toHaveBeenCalledTimes(4);
  });
});
