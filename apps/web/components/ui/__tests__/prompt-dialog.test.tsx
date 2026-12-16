// @vitest-environment jsdom

/**
 * PromptDialog — the shared in-app replacement for `window.prompt`
 * (house rule, 2026-09-20: we use our own dialogs).
 *
 * Pins the contract the link toolbars depend on: prefill + select on
 * open, Enter submits, Escape / Cancel are a no-op, and "" is only
 * submittable when the call site opts in with `allowEmpty` (its
 * meaning — "remove the link" — belongs to the caller).
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { PromptDialog } from "../prompt-dialog";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function setup(props: Partial<React.ComponentProps<typeof PromptDialog>> = {}) {
  const onSubmit = vi.fn();
  const onCancel = vi.fn();
  const view = render(
    <PromptDialog
      open
      title="Link"
      label="URL"
      initialValue="https://"
      onSubmit={onSubmit}
      onCancel={onCancel}
      {...props}
    />
  );
  return { onSubmit, onCancel, view };
}

const input = () => screen.getByTestId("prompt-dialog-input") as HTMLInputElement;

describe("PromptDialog", () => {
  it("renders nothing when closed", () => {
    setup({ open: false });
    expect(screen.queryByTestId("prompt-dialog")).toBeNull();
  });

  it("is a dialog labelled by its title, with a labelled field", () => {
    setup();
    const dialog = screen.getByTestId("prompt-dialog");
    expect(dialog.getAttribute("role")).toBe("dialog");
    const labelledBy = dialog.getAttribute("aria-labelledby");
    expect(document.getElementById(labelledBy as string)?.textContent).toBe("Link");
    expect(screen.getByText("URL")).toBeTruthy();
  });

  it("prefills the field with initialValue", () => {
    setup();
    expect(input().value).toBe("https://");
  });

  it("default focus is on the field, with the prefill selected", async () => {
    setup();
    await waitFor(() => {
      expect(document.activeElement).toBe(input());
    });
    expect(input().selectionStart).toBe(0);
    expect(input().selectionEnd).toBe("https://".length);
  });

  it("submits the typed value", () => {
    const { onSubmit, onCancel } = setup();
    fireEvent.change(input(), { target: { value: "https://example.com" } });
    fireEvent.click(screen.getByTestId("prompt-dialog-submit"));
    expect(onSubmit).toHaveBeenCalledWith("https://example.com");
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("Enter submits", () => {
    const { onSubmit } = setup();
    fireEvent.change(input(), { target: { value: "https://example.com" } });
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledWith("https://example.com");
  });

  it("trims surrounding whitespace before handing the value over", () => {
    const { onSubmit } = setup();
    fireEvent.change(input(), { target: { value: "  https://example.com  " } });
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledWith("https://example.com");
  });

  it("Cancel is a no-op on the caller's data", () => {
    const { onSubmit, onCancel } = setup();
    fireEvent.change(input(), { target: { value: "https://example.com" } });
    fireEvent.click(screen.getByTestId("prompt-dialog-cancel"));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("Escape cancels", () => {
    const { onSubmit, onCancel } = setup();
    fireEvent.keyDown(screen.getByTestId("prompt-dialog"), { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("without allowEmpty an empty field cannot be submitted", () => {
    const { onSubmit } = setup({ initialValue: "" });
    expect((screen.getByTestId("prompt-dialog-submit") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('with allowEmpty an empty field submits "" — the caller decides what that means', () => {
    const { onSubmit } = setup({ allowEmpty: true, initialValue: "https://example.com" });
    fireEvent.change(input(), { target: { value: "" } });
    expect((screen.getByTestId("prompt-dialog-submit") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId("prompt-dialog-submit"));
    expect(onSubmit).toHaveBeenCalledWith("");
  });

  it("testId namespaces the field and buttons", () => {
    setup({ testId: "simpledoc-link-dialog" });
    expect(screen.getByTestId("simpledoc-link-dialog")).toBeTruthy();
    expect(screen.getByTestId("simpledoc-link-dialog-input")).toBeTruthy();
    expect(screen.getByTestId("simpledoc-link-dialog-submit")).toBeTruthy();
    expect(screen.getByTestId("simpledoc-link-dialog-cancel")).toBeTruthy();
  });
});
