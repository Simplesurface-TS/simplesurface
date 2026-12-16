// @vitest-environment jsdom

/**
 * SourcePickerPopover — Citation-Parity M2 (2026-05-21) tests.
 *
 * Pins the picker's contract: list-and-filter for existing sources,
 * paste-URL flow for new ones, Esc / click-outside dismissal, and
 * onSelect / onClose call boundaries. Mocks the two hooks the popover
 * leans on so the test stays in-process.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { SourcePickerPopover } from "../source-picker-popover";
import type { SourceData } from "../hooks/useSourceById";

const useAllWorkspaceSourcesMock = vi.fn();
const createMock = vi.fn();
let mintPending = false;

vi.mock("../hooks/useAllWorkspaceSources", () => ({
  useAllWorkspaceSources: (...args: unknown[]) => useAllWorkspaceSourcesMock(...args),
}));

vi.mock("../hooks/useCreateSourceFromUrl", () => ({
  useCreateSourceFromUrl: () => ({ create: createMock, pending: mintPending }),
}));

afterEach(() => {
  cleanup();
  useAllWorkspaceSourcesMock.mockReset();
  createMock.mockReset();
  mintPending = false;
});

beforeEach(() => {
  useAllWorkspaceSourcesMock.mockReset();
  createMock.mockReset();
});

function mkSource(overrides: Partial<SourceData> = {}): SourceData {
  return {
    id: overrides.id ?? "11111111-1111-1111-1111-111111111111",
    workspace_id: "ws-1",
    type: "web_url",
    reference: { url: "https://example.com/q1" },
    title: "Q1 release",
    content_hash: null,
    retrieved_at: "2026-05-20T10:00:00.000Z",
    created_at: "2026-05-20T10:00:00.000Z",
    saved_at: null,
    body_text: null,
    body_text_fetched_at: null,
    ...overrides,
  };
}

function renderPicker(props: Partial<React.ComponentProps<typeof SourcePickerPopover>> = {}) {
  const onSelect = props.onSelect ?? vi.fn();
  const onClose = props.onClose ?? vi.fn();
  return {
    onSelect,
    onClose,
    ...render(
      <SourcePickerPopover
        workspaceId="ws-1"
        x={100}
        y={100}
        onSelect={onSelect}
        onClose={onClose}
        {...props}
      />
    ),
  };
}

describe("<SourcePickerPopover>", () => {
  describe("list-and-filter for existing sources", () => {
    it("renders all workspace sources when query is empty", () => {
      useAllWorkspaceSourcesMock.mockReturnValue({
        rows: [
          mkSource({ id: "s1", title: "Amazon 2024" }),
          mkSource({
            id: "s2",
            title: "Walmart Q3",
            reference: { url: "https://walmart.com/q3" },
          }),
        ],
        loading: false,
        error: null,
      });
      renderPicker();
      const rows = screen.getAllByTestId("source-picker-row");
      expect(rows).toHaveLength(2);
      expect(rows[0]!.textContent).toContain("Amazon 2024");
      expect(rows[1]!.textContent).toContain("Walmart Q3");
    });

    it("filters by title substring", () => {
      useAllWorkspaceSourcesMock.mockReturnValue({
        rows: [
          mkSource({ id: "s1", title: "Amazon 2024" }),
          mkSource({ id: "s2", title: "Walmart Q3" }),
        ],
        loading: false,
        error: null,
      });
      renderPicker();
      fireEvent.change(screen.getByTestId("source-picker-input"), {
        target: { value: "walmart" },
      });
      const rows = screen.getAllByTestId("source-picker-row");
      expect(rows).toHaveLength(1);
      expect(rows[0]!.textContent).toContain("Walmart Q3");
    });

    it("filters by URL substring", () => {
      useAllWorkspaceSourcesMock.mockReturnValue({
        rows: [
          mkSource({
            id: "s1",
            title: "Amazon",
            reference: { url: "https://amazon.com/q4" },
          }),
          mkSource({
            id: "s2",
            title: "Other",
            reference: { url: "https://walmart.com" },
          }),
        ],
        loading: false,
        error: null,
      });
      renderPicker();
      fireEvent.change(screen.getByTestId("source-picker-input"), {
        target: { value: "amazon.com" },
      });
      const rows = screen.getAllByTestId("source-picker-row");
      expect(rows).toHaveLength(1);
      expect(rows[0]!.getAttribute("data-source-id")).toBe("s1");
    });

    it("renders empty state when no rows match (and no URL pasted)", () => {
      useAllWorkspaceSourcesMock.mockReturnValue({ rows: [], loading: false, error: null });
      renderPicker();
      expect(screen.getByTestId("source-picker-empty").textContent).toMatch(/No sources/);
    });

    it("calls onSelect with the clicked source", () => {
      const src = mkSource({ id: "s1" });
      useAllWorkspaceSourcesMock.mockReturnValue({ rows: [src], loading: false, error: null });
      const { onSelect } = renderPicker();
      fireEvent.click(screen.getByTestId("source-picker-row"));
      expect(onSelect).toHaveBeenCalledWith(src);
    });

    it("hits Enter on the input selects the first filtered row", () => {
      const src = mkSource({ id: "s1", title: "Amazon" });
      useAllWorkspaceSourcesMock.mockReturnValue({
        rows: [src],
        loading: false,
        error: null,
      });
      const { onSelect } = renderPicker();
      fireEvent.keyDown(screen.getByTestId("source-picker-input"), { key: "Enter" });
      expect(onSelect).toHaveBeenCalledWith(src);
    });
  });

  describe("paste-URL flow", () => {
    it("shows an 'Add this URL as a source' button when the input is a URL", () => {
      useAllWorkspaceSourcesMock.mockReturnValue({ rows: [], loading: false, error: null });
      renderPicker();
      fireEvent.change(screen.getByTestId("source-picker-input"), {
        target: { value: "https://example.com/new-paper" },
      });
      expect(screen.getByTestId("source-picker-add")).toBeTruthy();
    });

    it("does NOT show the Add button for non-URL queries", () => {
      useAllWorkspaceSourcesMock.mockReturnValue({ rows: [], loading: false, error: null });
      renderPicker();
      fireEvent.change(screen.getByTestId("source-picker-input"), {
        target: { value: "just typing here" },
      });
      expect(screen.queryByTestId("source-picker-add")).toBeNull();
    });

    it("calls create + onSelect with the resulting source on Add", async () => {
      useAllWorkspaceSourcesMock.mockReturnValue({ rows: [], loading: false, error: null });
      const fresh = mkSource({
        id: "new",
        title: null,
        reference: { url: "https://example.com/fresh" },
      });
      createMock.mockResolvedValueOnce(fresh);
      const { onSelect } = renderPicker();
      fireEvent.change(screen.getByTestId("source-picker-input"), {
        target: { value: "https://example.com/fresh" },
      });
      fireEvent.click(screen.getByTestId("source-picker-add"));
      await waitFor(() => {
        expect(createMock).toHaveBeenCalledWith("ws-1", { url: "https://example.com/fresh" });
        expect(onSelect).toHaveBeenCalledWith(fresh);
      });
    });

    it("surfaces a mint error inline + leaves the popover open", async () => {
      useAllWorkspaceSourcesMock.mockReturnValue({ rows: [], loading: false, error: null });
      createMock.mockRejectedValueOnce(new Error("invalid_url"));
      const { onSelect, onClose } = renderPicker();
      fireEvent.change(screen.getByTestId("source-picker-input"), {
        target: { value: "https://example.com/x" },
      });
      fireEvent.click(screen.getByTestId("source-picker-add"));
      const err = await screen.findByTestId("source-picker-error");
      expect(err.textContent).toMatch(/invalid_url/);
      expect(onSelect).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
    });
  });

  describe("dismissal", () => {
    it("calls onClose on Escape", () => {
      useAllWorkspaceSourcesMock.mockReturnValue({ rows: [], loading: false, error: null });
      const { onClose } = renderPicker();
      fireEvent.keyDown(document, { key: "Escape" });
      expect(onClose).toHaveBeenCalled();
    });

    it("calls onClose on click outside the popover", () => {
      useAllWorkspaceSourcesMock.mockReturnValue({ rows: [], loading: false, error: null });
      const { onClose } = renderPicker();
      // mousedown on document.body (outside the popover container).
      fireEvent.mouseDown(document.body);
      expect(onClose).toHaveBeenCalled();
    });

    it("does NOT call onClose on click inside the popover", () => {
      useAllWorkspaceSourcesMock.mockReturnValue({
        rows: [mkSource({ id: "s1" })],
        loading: false,
        error: null,
      });
      const { onClose } = renderPicker();
      fireEvent.mouseDown(screen.getByTestId("source-picker-popover"));
      expect(onClose).not.toHaveBeenCalled();
    });
  });

  describe("loading / error states", () => {
    it("renders a loading caption while sources are fetching", () => {
      useAllWorkspaceSourcesMock.mockReturnValue({ rows: [], loading: true, error: null });
      renderPicker();
      expect(screen.getByTestId("source-picker-loading").textContent).toMatch(/Loading/);
    });

    it("renders a hard error when the list fetch fails", () => {
      useAllWorkspaceSourcesMock.mockReturnValue({
        rows: [],
        loading: false,
        error: new Error("network down"),
      });
      renderPicker();
      expect(screen.getByTestId("source-picker-list-error").textContent).toMatch(/network down/);
    });
  });
});
