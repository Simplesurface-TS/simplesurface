// @vitest-environment jsdom

/**
 * NewFolderDialog — 2026-05-21 polish tests.
 *
 * Replaces the legacy `window.prompt("Folder name:")`. Tests pin the
 * contract: dialog opens on prop change, Create disabled until input
 * is non-empty, Enter submits, Cancel/Escape close, onCreate fires
 * with the trimmed value.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { NewFolderDialog } from "../new-folder-dialog";

afterEach(() => cleanup());

describe("<NewFolderDialog>", () => {
  it("renders nothing when open=false", () => {
    render(<NewFolderDialog open={false} onOpenChange={() => {}} onCreate={() => {}} />);
    expect(screen.queryByTestId("new-folder-dialog")).toBeNull();
  });

  it("renders the dialog + input + Create + Cancel when open=true", () => {
    render(<NewFolderDialog open={true} onOpenChange={() => {}} onCreate={() => {}} />);
    expect(screen.getByTestId("new-folder-dialog")).toBeTruthy();
    expect(screen.getByTestId("new-folder-name-input")).toBeTruthy();
    expect(screen.getByTestId("new-folder-submit")).toBeTruthy();
    expect(screen.getByText("Cancel")).toBeTruthy();
  });

  it("disables Create when input is empty or whitespace-only", () => {
    render(<NewFolderDialog open={true} onOpenChange={() => {}} onCreate={() => {}} />);
    const submit = screen.getByTestId("new-folder-submit") as HTMLButtonElement;
    expect(submit.disabled).toBe(true);

    const input = screen.getByTestId("new-folder-name-input");
    fireEvent.change(input, { target: { value: "   " } });
    expect(submit.disabled).toBe(true);

    fireEvent.change(input, { target: { value: "Project Atlas" } });
    expect(submit.disabled).toBe(false);
  });

  it("calls onCreate with the trimmed name when Create is clicked", async () => {
    const onCreate = vi.fn();
    render(<NewFolderDialog open={true} onOpenChange={() => {}} onCreate={onCreate} />);
    const input = screen.getByTestId("new-folder-name-input");
    fireEvent.change(input, { target: { value: "  Strategy notes  " } });
    fireEvent.click(screen.getByTestId("new-folder-submit"));
    await waitFor(() => {
      expect(onCreate).toHaveBeenCalledWith("Strategy notes");
    });
  });

  it("submits on Enter when input is non-empty", async () => {
    const onCreate = vi.fn();
    render(<NewFolderDialog open={true} onOpenChange={() => {}} onCreate={onCreate} />);
    const input = screen.getByTestId("new-folder-name-input");
    fireEvent.change(input, { target: { value: "Quick folder" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => {
      expect(onCreate).toHaveBeenCalledWith("Quick folder");
    });
  });

  it("does NOT submit on Enter when input is empty", () => {
    const onCreate = vi.fn();
    render(<NewFolderDialog open={true} onOpenChange={() => {}} onCreate={onCreate} />);
    const input = screen.getByTestId("new-folder-name-input");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onCreate).not.toHaveBeenCalled();
  });

  it("calls onOpenChange(false) when Cancel is clicked", () => {
    const onOpenChange = vi.fn();
    render(<NewFolderDialog open={true} onOpenChange={onOpenChange} onCreate={() => {}} />);
    fireEvent.click(screen.getByText("Cancel"));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("resets the input every time the dialog re-opens", () => {
    const { rerender } = render(
      <NewFolderDialog open={true} onOpenChange={() => {}} onCreate={() => {}} />
    );
    const input = screen.getByTestId("new-folder-name-input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "first draft" } });
    expect(input.value).toBe("first draft");

    // Close → reopen — the field should be empty (no stale draft).
    rerender(<NewFolderDialog open={false} onOpenChange={() => {}} onCreate={() => {}} />);
    rerender(<NewFolderDialog open={true} onOpenChange={() => {}} onCreate={() => {}} />);
    const reopenedInput = screen.getByTestId("new-folder-name-input") as HTMLInputElement;
    expect(reopenedInput.value).toBe("");
  });
});
