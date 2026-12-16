// @vitest-environment jsdom

/**
 * Sprint 36B (Q1) — AppHeaderHost fullscreen gate.
 *
 * The host wraps <AppHeader /> with a single conditional: when the
 * workspace store's `fullScreenEditor === true`, the header is
 * removed from the layout entirely (returns null). Otherwise the
 * header renders unchanged. This decision is layout-level (Q1) so
 * AppHeader itself stays unaware of fullscreen and renders a fixed
 * shape every time it mounts.
 *
 * We test the host in isolation by mocking AppHeader (we don't need
 * the full header tree — that's covered in app-header.test.tsx) and
 * driving the workspace store's fullScreenEditor field directly.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const fakeWorkspaceStoreState: { fullScreenEditor: boolean } = {
  fullScreenEditor: false,
};
vi.mock("@/lib/workspace-store", () => ({
  useWorkspaceStore: (selector?: (s: { fullScreenEditor: boolean }) => unknown) =>
    selector ? selector(fakeWorkspaceStoreState) : fakeWorkspaceStoreState,
}));

vi.mock("../app-header", () => ({
  AppHeader: () => <div data-testid="app-header-stub">header</div>,
}));

import { AppHeaderHost } from "../app-header-host";

afterEach(() => {
  cleanup();
  fakeWorkspaceStoreState.fullScreenEditor = false;
});

describe("AppHeaderHost — Sprint 36B fullscreen gate", () => {
  it("renders <AppHeader /> when fullScreenEditor=false", () => {
    fakeWorkspaceStoreState.fullScreenEditor = false;
    render(<AppHeaderHost />);
    expect(screen.getByTestId("app-header-stub")).toBeTruthy();
  });

  it("renders nothing when fullScreenEditor=true", () => {
    fakeWorkspaceStoreState.fullScreenEditor = true;
    const { container } = render(<AppHeaderHost />);
    expect(screen.queryByTestId("app-header-stub")).toBeNull();
    // Component returns null — no DOM is produced.
    expect(container.firstChild).toBeNull();
  });
});
