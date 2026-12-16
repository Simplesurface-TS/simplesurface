// @vitest-environment jsdom

/** Home v3 — Home is full width (no sidebar); round 2: the sidebar (the open workspace's documents) shows inside a workspace only. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";

const { pathname } = vi.hoisted(() => ({ pathname: { current: "/dashboard" } }));

vi.mock("next/navigation", () => ({ usePathname: () => pathname.current }));
vi.mock("@/components/shell/app-sidebar", () => ({
  AppSidebar: () => <aside data-testid="sidebar" />,
}));
vi.mock("@/components/shell/app-header-host", () => ({ AppHeaderHost: () => <header /> }));
vi.mock("@/components/shell/impersonation-banner", () => ({ ImpersonationBanner: () => null }));
vi.mock("@/components/collab/team", () => ({ TeamPanelHost: () => null }));
vi.mock("@/components/collab/pending-join", () => ({ PendingJoinResume: () => null }));
// The consent step has its own tests; here it just lets the app through.
vi.mock("@/components/shell/consent-gate", () => ({
  ConsentGate: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

import AppLayout from "../layout";

afterEach(cleanup);

describe("AppLayout", () => {
  it("Home has no sidebar", () => {
    pathname.current = "/dashboard";
    render(<AppLayout>home</AppLayout>);
    expect(screen.queryByTestId("sidebar")).toBeNull();
  });

  it("a workspace keeps the sidebar", () => {
    pathname.current = "/workspace/w1";
    render(<AppLayout>ws</AppLayout>);
    expect(screen.getByTestId("sidebar")).toBeDefined();
  });

  it("pages that aren't a workspace (settings, billing, organization) have no sidebar to list", () => {
    for (const path of ["/settings/billing", "/organization", "/settings/api-keys"]) {
      pathname.current = path;
      render(<AppLayout>page</AppLayout>);
      expect(screen.queryByTestId("sidebar")).toBeNull();
      cleanup();
    }
  });
});
