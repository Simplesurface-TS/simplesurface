// @vitest-environment jsdom
/**
 * Open as PPTX makes a file only on a deliberate click (walk 26 Nov, defect 10: expanding a deck, or clicking near the
 * tab's expand icon, left a stray "Open as PPTX" file in the workspace). The second click of a double-click, and a
 * click in the moment after full screen moved the page under the pointer, never make a file; a keyboard click and an
 * ordinary click do, as before.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const api = vi.hoisted(() => ({ apiOpenAsPptx: vi.fn() }));
vi.mock("@/lib/api-simpleslides", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api-simpleslides")>()),
  apiOpenAsPptx: api.apiOpenAsPptx,
}));

import { useDocumentStore } from "@/lib/document-store";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { OpenAsPptx, SETTLE_MS, strayClick } from "../open-as-pptx";

const opened = vi.fn(async (_id: string) => true);

beforeEach(() => {
  api.apiOpenAsPptx.mockReset();
  api.apiOpenAsPptx.mockResolvedValue({ made: true, documentId: "pp1", title: "Pods.pptx" });
  opened.mockClear();
  useDocumentStore.setState({ openCreatedDocument: opened });
  useWorkspaceStore.setState({ fullScreenEditor: false });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const button = () => screen.getByTestId("simpleslides-open-pptx");
const mount = () => render(<OpenAsPptx fileId="d1" onError={() => undefined} />);

describe("strayClick", () => {
  it("a single click, by pointer or keyboard, is a request; a repeat click never is", () => {
    expect(strayClick(1, null, 1000)).toBe(false);
    expect(strayClick(0, null, 1000)).toBe(false);
    expect(strayClick(2, null, 1000)).toBe(true);
    expect(strayClick(3, null, 1000)).toBe(true);
  });

  it("a pointer click just after full screen changed is not a request; after the page settles it is", () => {
    expect(strayClick(1, 1000, 1000 + SETTLE_MS - 1)).toBe(true);
    expect(strayClick(1, 1000, 1000 + SETTLE_MS)).toBe(false);
    // Enter or Space on the focused button is deliberate whenever it comes.
    expect(strayClick(0, 1000, 1001)).toBe(false);
  });
});

describe("OpenAsPptx: only a deliberate click makes a file", () => {
  it("an ordinary click makes the file and opens it (as before)", async () => {
    mount();
    fireEvent.click(button(), { detail: 1 });
    await waitFor(() => expect(opened).toHaveBeenCalledWith("pp1"));
    expect(api.apiOpenAsPptx).toHaveBeenCalledTimes(1);
  });

  it("the second click of a double-click (aimed at the expand icon) makes nothing", async () => {
    mount();
    fireEvent.click(button(), { detail: 2 });
    fireEvent.doubleClick(button());
    await act(async () => undefined);
    expect(api.apiOpenAsPptx).not.toHaveBeenCalled();
    expect(opened).not.toHaveBeenCalled();
  });

  it("entering or leaving full screen: a click in the moment after makes nothing; a later one does", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-26T10:00:00Z"));
    mount();
    act(() => useWorkspaceStore.setState({ fullScreenEditor: true }));
    vi.setSystemTime(new Date(Date.now() + 200));
    fireEvent.click(button(), { detail: 1 });
    await act(async () => undefined);
    expect(api.apiOpenAsPptx).not.toHaveBeenCalled();

    act(() => useWorkspaceStore.setState({ fullScreenEditor: false }));
    vi.setSystemTime(new Date(Date.now() + 100));
    fireEvent.click(button(), { detail: 1 });
    await act(async () => undefined);
    expect(api.apiOpenAsPptx).not.toHaveBeenCalled();

    vi.setSystemTime(new Date(Date.now() + SETTLE_MS));
    fireEvent.click(button(), { detail: 1 });
    await waitFor(() => expect(api.apiOpenAsPptx).toHaveBeenCalledTimes(1));
    expect(api.apiOpenAsPptx).toHaveBeenCalledWith("d1", false);
  });

  it("Enter or Space on the focused button (a keyboard click) makes the file even right after full screen changed", async () => {
    mount();
    act(() => useWorkspaceStore.setState({ fullScreenEditor: true }));
    fireEvent.click(button(), { detail: 0 });
    await waitFor(() => expect(api.apiOpenAsPptx).toHaveBeenCalledTimes(1));
  });

  it("other store changes (not full screen) never hold a click back", async () => {
    mount();
    act(() => useWorkspaceStore.setState({ docPanelOpen: true }));
    fireEvent.click(button(), { detail: 1 });
    await waitFor(() => expect(api.apiOpenAsPptx).toHaveBeenCalledTimes(1));
  });
});
