// @vitest-environment jsdom

/**
 * A3 — one page per person: money on the page, test workspaces hidden behind "Show", and the dialogs' gates (the
 * reason is required and the amount is in 10¢ steps; erase stays off until the email is typed exactly; you cannot
 * remove your own admin or erase yourself).
 */

import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const { apiFetchImpl, push } = vi.hoisted(() => ({ apiFetchImpl: vi.fn(), push: vi.fn() }));

vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, init?: unknown) => apiFetchImpl(path, init),
  setImpersonateToken: vi.fn(),
}));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: true }) }));
vi.mock("next/navigation", () => ({
  useParams: () => ({ userId: TARGET }),
  useRouter: () => ({ push }),
}));
vi.mock("next/link", () => ({
  default: ({ children, href }: { children: ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

import AdminPersonPage from "../[userId]/page";
import { parseAmountUsd } from "../[userId]/person-dialogs";

const TARGET = "11111111-1111-1111-1111-111111111111";
const ME = "22222222-2222-2222-2222-222222222222";

function person(over: Record<string, unknown> = {}) {
  return {
    user: {
      id: TARGET,
      email: "ana@example.com",
      name: "Ana",
      role: "member",
      isAdmin: false,
      canPublishMoeContent: false,
      createdAt: "2026-10-01T10:00:00.000Z",
      deletedAt: null,
      ...over,
    },
    memberships: [
      ...Array.from({ length: 3 }, (_, i) => ({
        workspaceId: `b${i}`,
        workspaceName: `bench core ${i}`,
        role: "owner",
        joinedAt: "2026-10-02T10:00:00.000Z",
        orgId: "o1",
        orgName: "Ana's org",
        isTest: true,
      })),
      {
        workspaceId: "w1",
        workspaceName: "Client notes",
        role: "owner",
        joinedAt: "2026-10-02T10:00:00.000Z",
        orgId: "o1",
        orgName: "Ana's org",
        isTest: false,
      },
    ],
    byokKeys: [],
    recentRuns: [
      {
        id: "33333333-3333-3333-3333-333333333333",
        title: "Market size",
        status: "running",
        errorMessage: null,
        startedAt: "2026-10-28T10:00:00.000Z",
        endedAt: null,
        workspaceId: "w1",
        workspaceName: "Client notes",
      },
    ],
    money: {
      balanceCredits: 38,
      payments: [
        {
          id: "p1",
          kind: "topup",
          pack: "small",
          amountMinor: 1000,
          currency: "USD",
          status: "paid",
          createdAt: "2026-10-03T10:00:00.000Z",
        },
      ],
      ledger: [
        {
          id: "l1",
          kind: "admin_grant",
          credits: 10,
          balanceAfter: 38,
          description: "Chat failed on 28 Oct",
          createdAt: "2026-10-28T09:00:00.000Z",
        },
      ],
    },
  };
}

function routes(body: ReturnType<typeof person>, meId = ME) {
  apiFetchImpl.mockImplementation((path: string) => {
    if (path === "/admin/me") return Promise.resolve({ userId: meId });
    if (path === `/admin/users/${TARGET}`) return Promise.resolve(body);
    return Promise.resolve({ stopped: true, signalled: true });
  });
}

afterEach(() => {
  cleanup();
  apiFetchImpl.mockReset();
  push.mockReset();
});

const text = (el: Element | null | undefined) => el?.textContent ?? "";
const disabled = (id: string) => (screen.getByTestId(id) as HTMLButtonElement).disabled;
const calls = (suffix: string) =>
  apiFetchImpl.mock.calls.filter(([p]) => String(p).endsWith(suffix));

describe("the person page", () => {
  it("shows the balance, payments and ledger in dollars, and hides Bench workspaces behind Show", async () => {
    routes(person());
    render(<AdminPersonPage />);
    expect(text(await screen.findByTestId("person-balance"))).toBe("$3.80");
    expect(document.body.textContent).toContain("$10.00");
    expect(text(screen.getByTestId("person-ledger"))).toContain("Added by admin");
    expect(text(screen.getByTestId("person-ledger"))).toContain("+$1.00");
    expect(text(screen.getByTestId("person-ledger"))).toContain("Chat failed on 28 Oct");
    expect(document.body.textContent).not.toMatch(/credit/i);

    const list = () => text(screen.getByTestId("person-memberships"));
    expect(list()).toContain("Client notes");
    expect(list()).not.toContain("bench core");
    expect(document.body.textContent).toContain("3 Bench test workspaces hidden");
    fireEvent.click(screen.getByTestId("toggle-test-workspaces"));
    expect(list()).toContain("bench core 2");
  });

  it("Add to balance needs a reason and a 10¢-step amount, then posts dollars", async () => {
    routes(person());
    render(<AdminPersonPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Add to balance" }));
    expect(disabled("add-balance-submit")).toBe(true);
    fireEvent.change(screen.getByTestId("add-balance-amount"), { target: { value: "1.05" } });
    expect(screen.getByTestId("add-balance-amount-hint")).toBeTruthy();
    fireEvent.change(screen.getByTestId("add-balance-amount"), { target: { value: "1" } });
    expect(disabled("add-balance-submit")).toBe(true); // no reason yet
    fireEvent.change(screen.getByTestId("add-balance-reason"), { target: { value: "  " } });
    expect(disabled("add-balance-submit")).toBe(true);
    fireEvent.change(screen.getByTestId("add-balance-reason"), {
      target: { value: "Chat failed" },
    });
    expect(disabled("add-balance-submit")).toBe(false);
    fireEvent.click(screen.getByTestId("add-balance-submit"));
    await waitFor(() => expect(calls("/balance")).toHaveLength(1));
    const [, init] = calls("/balance")[0]!;
    expect(JSON.parse((init as { body: string }).body)).toEqual({
      amountUsd: 1,
      reason: "Chat failed",
    });
    expect(text(await screen.findByTestId("person-notice"))).toBe("Added $1.00 to the balance.");
  });

  it("Erase stays off until the email is typed exactly", async () => {
    routes(person());
    render(<AdminPersonPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Erase account" }));
    expect(disabled("erase-submit")).toBe(true);
    fireEvent.change(screen.getByTestId("erase-email"), { target: { value: "ANA@example.com" } });
    expect(disabled("erase-submit")).toBe(true);
    fireEvent.change(screen.getByTestId("erase-email"), { target: { value: "ana@example.com " } });
    expect(disabled("erase-submit")).toBe(true);
    fireEvent.change(screen.getByTestId("erase-email"), { target: { value: "ana@example.com" } });
    expect(disabled("erase-submit")).toBe(false);
    fireEvent.click(screen.getByTestId("erase-submit"));
    await waitFor(() => expect(calls("/erase")).toHaveLength(1));
    expect((calls("/erase")[0]![1] as { method: string }).method).toBe("POST");
    await waitFor(() => expect(push).toHaveBeenCalledWith("/admin/users"));
  });

  it("Stop chat on a running chat confirms, then posts the stop", async () => {
    routes(person());
    render(<AdminPersonPage />);
    fireEvent.click(await screen.findByTestId("stop-chat"));
    fireEvent.click(screen.getByTestId("stop-dialog-confirm"));
    await waitFor(() =>
      expect(calls("/runs/33333333-3333-3333-3333-333333333333/stop")).toHaveLength(1)
    );
    expect(text(await screen.findByTestId("person-notice"))).toBe("Chat stopped.");
  });

  it("an admin gets Remove admin and the publish toggle; on yourself neither Remove admin nor Erase shows", async () => {
    routes(person({ role: "admin", isAdmin: true }));
    render(<AdminPersonPage />);
    expect(await screen.findByRole("button", { name: "Remove admin" })).toBeTruthy();
    fireEvent.click(screen.getByTestId("toggle-publish"));
    fireEvent.click(screen.getByTestId("publish-dialog-confirm"));
    await waitFor(() => expect(calls("/publish-permission")).toHaveLength(1));
    expect(JSON.parse((calls("/publish-permission")[0]![1] as { body: string }).body)).toEqual({
      canPublish: true,
    });
    cleanup();

    routes(person({ role: "admin", isAdmin: true }), TARGET);
    render(<AdminPersonPage />);
    await screen.findByTestId("person-actions");
    await waitFor(() => expect(screen.queryByRole("button", { name: "Erase account" })).toBeNull());
    expect(screen.queryByRole("button", { name: "Remove admin" })).toBeNull();
  });

  it("Make admin asks first and sends the role change", async () => {
    routes(person());
    render(<AdminPersonPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Make admin" }));
    fireEvent.click(screen.getByTestId("admin-dialog-confirm"));
    await waitFor(() => expect(calls("/role")).toHaveLength(1));
    const [, init] = calls("/role")[0]!;
    expect((init as { method: string }).method).toBe("PATCH");
    expect(JSON.parse((init as { body: string }).body)).toEqual({ role: "admin" });
  });
});

describe("parseAmountUsd", () => {
  it("takes dollars in 10¢ steps, over zero and up to $10,000", () => {
    expect(parseAmountUsd("1")).toBe(1);
    expect(parseAmountUsd("$2.50")).toBe(2.5);
    expect(parseAmountUsd("0.10")).toBe(0.1);
    expect(parseAmountUsd("0.15")).toBeNull();
    expect(parseAmountUsd("0")).toBeNull();
    expect(parseAmountUsd("-1")).toBeNull();
    expect(parseAmountUsd("10001")).toBeNull();
    expect(parseAmountUsd("abc")).toBeNull();
  });
});
