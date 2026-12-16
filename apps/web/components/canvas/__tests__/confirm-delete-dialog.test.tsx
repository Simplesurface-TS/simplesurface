// @vitest-environment jsdom

/**
 * Phase 8 / Inc 8.3 — bulk-delete confirm dialog.
 *
 * Pins: it only renders when open; the copy reflects the block count;
 * Delete fires onConfirm; Cancel fires onCancel; and Radix's
 * close-without-confirm (Escape / overlay) is treated as a cancel.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ConfirmDeleteDialog } from "../confirm-delete-dialog";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ConfirmDeleteDialog", () => {
  it("renders nothing while closed", () => {
    render(<ConfirmDeleteDialog open={false} count={3} onConfirm={() => {}} onCancel={() => {}} />);
    expect(screen.queryByTestId("confirm-delete-dialog")).toBeNull();
  });

  it("shows the block count in the title + confirm button when open", () => {
    render(<ConfirmDeleteDialog open count={4} onConfirm={() => {}} onCancel={() => {}} />);
    expect(screen.getByTestId("confirm-delete-dialog")).toBeTruthy();
    expect(screen.getByText("Delete 4 blocks?")).toBeTruthy();
    expect(screen.getByTestId("confirm-delete-confirm").textContent).toBe("Delete 4");
  });

  it("Delete fires onConfirm; Cancel fires onCancel", () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(<ConfirmDeleteDialog open count={2} onConfirm={onConfirm} onCancel={onCancel} />);

    fireEvent.click(screen.getByTestId("confirm-delete-confirm"));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("confirm-delete-cancel"));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("Escape (Radix close-without-confirm) is treated as a cancel", () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(<ConfirmDeleteDialog open count={5} onConfirm={onConfirm} onCancel={onCancel} />);
    fireEvent.keyDown(screen.getByTestId("confirm-delete-dialog"), { key: "Escape" });
    expect(onCancel).toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
