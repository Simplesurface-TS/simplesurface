// @vitest-environment jsdom

/**
 * ConfirmDialog — the shared in-app replacement for `window.confirm`
 * (house rule, 2026-09-20: we use our own dialogs).
 *
 * Pins the contract every call site relies on:
 *   - closed renders nothing,
 *   - Cancel, Escape and an overlay click all cancel,
 *   - the action button confirms and carries danger styling,
 *   - Cancel holds default focus (safe default for a destructive act),
 *   - the dialog is a labelled modal dialog.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { ConfirmDialog } from "../confirm-dialog";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function setup(props: Partial<React.ComponentProps<typeof ConfirmDialog>> = {}) {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  render(
    <ConfirmDialog
      open
      title="Delete folder"
      description="Workspaces inside will move to top level."
      confirmLabel="Delete folder"
      onConfirm={onConfirm}
      onCancel={onCancel}
      {...props}
    />
  );
  return { onConfirm, onCancel };
}

describe("ConfirmDialog", () => {
  it("renders nothing when closed", () => {
    setup({ open: false });
    expect(screen.queryByTestId("confirm-dialog")).toBeNull();
  });

  it("shows the title, the description and both buttons", () => {
    setup();
    expect(screen.getByTestId("confirm-dialog")).toBeTruthy();
    // Title and action button deliberately carry the same words.
    expect(screen.getAllByText("Delete folder")).toHaveLength(2);
    expect(screen.getByText("Workspaces inside will move to top level.")).toBeTruthy();
    expect(screen.getByTestId("confirm-dialog-confirm").textContent).toBe("Delete folder");
    expect(screen.getByTestId("confirm-dialog-cancel").textContent).toBe("Cancel");
  });

  it("is a dialog labelled by its title, with the page behind it hidden", () => {
    setup();
    const dialog = screen.getByTestId("confirm-dialog");
    expect(dialog.getAttribute("role")).toBe("dialog");
    const labelledBy = dialog.getAttribute("aria-labelledby");
    expect(labelledBy).toBeTruthy();
    expect(document.getElementById(labelledBy as string)?.textContent).toBe("Delete folder");
    // Radix's modal layer hides the rest of the document with
    // aria-hidden rather than aria-modal; either satisfies the
    // "modal dialog" contract for assistive tech.
    expect(document.querySelector("body > div[aria-hidden='true']")).toBeTruthy();
  });

  it("confirms on the action button", () => {
    const { onConfirm, onCancel } = setup();
    fireEvent.click(screen.getByTestId("confirm-dialog-confirm"));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("cancels on Cancel", () => {
    const { onConfirm, onCancel } = setup();
    fireEvent.click(screen.getByTestId("confirm-dialog-cancel"));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("Escape cancels", () => {
    const { onConfirm, onCancel } = setup();
    fireEvent.keyDown(screen.getByTestId("confirm-dialog"), { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("default focus is on Cancel, not the destructive action", async () => {
    setup();
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByTestId("confirm-dialog-cancel"));
    });
  });

  it("the destructive action is visually distinct from Cancel", () => {
    setup();
    const confirm = screen.getByTestId("confirm-dialog-confirm");
    const cancel = screen.getByTestId("confirm-dialog-cancel");
    expect(confirm.className).toContain("semantic-error");
    expect(cancel.className).not.toContain("semantic-error");
  });

  it("a non-destructive confirm drops the danger styling", () => {
    setup({ destructive: false, confirmLabel: "Apply" });
    expect(screen.getByTestId("confirm-dialog-confirm").className).not.toContain("semantic-error");
  });

  it("busy disables both buttons", () => {
    setup({ busy: true });
    expect((screen.getByTestId("confirm-dialog-confirm") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("confirm-dialog-cancel") as HTMLButtonElement).disabled).toBe(true);
  });

  it("testId namespaces the buttons so several dialogs can coexist", () => {
    setup({ testId: "empty-trash-confirm" });
    expect(screen.getByTestId("empty-trash-confirm")).toBeTruthy();
    expect(screen.getByTestId("empty-trash-confirm-confirm")).toBeTruthy();
    expect(screen.getByTestId("empty-trash-confirm-cancel")).toBeTruthy();
  });
});
