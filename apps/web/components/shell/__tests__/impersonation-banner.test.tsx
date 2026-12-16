// @vitest-environment jsdom

/**
 * Collab S1 (quiet tabs): the impersonation check used to run every 30 s on every signed-in page for every user (a
 * non-admin's 403 still counted against their budget). Now: never for a non-admin, once per page for an admin, and for
 * any tab holding an impersonation token (while impersonating, /admin/me answers as the impersonated user).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

const { apiFetchMock, isAdminMock, tokenRef } = vi.hoisted(() => ({
  apiFetchMock: vi.fn(),
  isAdminMock: vi.fn(),
  tokenRef: { current: null as string | null },
}));

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true }),
}));

vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, opts?: RequestInit) => apiFetchMock(path, opts),
  getImpersonateToken: () => tokenRef.current,
  setImpersonateToken: (t: string | null) => {
    tokenRef.current = t;
  },
}));

vi.mock("@/lib/use-is-platform-admin", () => ({
  fetchIsPlatformAdmin: () => isAdminMock(),
}));

import { ImpersonationBanner } from "../impersonation-banner";

const current = () =>
  apiFetchMock.mock.calls.filter(([p]) => p === "/admin/impersonate/current").length;

async function flush() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-03T10:00:00Z"));
  apiFetchMock.mockReset();
  isAdminMock.mockReset();
  tokenRef.current = null;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("impersonation check", () => {
  it("a non-admin: no check at all, over 10 idle minutes", async () => {
    isAdminMock.mockResolvedValue(false);
    render(<ImpersonationBanner />);
    await flush();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60_000);
    });
    expect(current()).toBe(0);
    expect(apiFetchMock).not.toHaveBeenCalled();
  });

  it("an admin with no session: one check, then nothing for 10 minutes", async () => {
    isAdminMock.mockResolvedValue(true);
    apiFetchMock.mockResolvedValue({ session: null });
    render(<ImpersonationBanner />);
    await flush();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60_000);
    });
    expect(current()).toBe(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a tab holding a token (impersonating): checks without asking /admin/me, shows the banner, and checks once more at expiry", async () => {
    // While impersonating, /admin/me answers as the target: it must not decide.
    isAdminMock.mockResolvedValue(false);
    tokenRef.current = "tok";
    const expiresAt = new Date(Date.now() + 5 * 60_000).toISOString();
    apiFetchMock.mockResolvedValueOnce({
      session: {
        id: "s1",
        token: "tok",
        startedAt: new Date().toISOString(),
        expiresAt,
        target: { id: "u2", email: "meera@example.com", name: "Meera" },
      },
    });
    apiFetchMock.mockResolvedValue({ session: null });
    render(<ImpersonationBanner />);
    await flush();
    expect(current()).toBe(1);
    expect(isAdminMock).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("meera@example.com");

    // Four minutes on: no more checks.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4 * 60_000);
    });
    expect(current()).toBe(1);

    // At expiry: cleared, and checked once to confirm.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(61_000);
    });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(tokenRef.current).toBeNull();
    expect(current()).toBe(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60_000);
    });
    expect(current()).toBe(2);
  });

  it("a stale token (the server has no session): one check clears it", async () => {
    isAdminMock.mockResolvedValue(true);
    tokenRef.current = "old";
    apiFetchMock.mockResolvedValue({ session: null });
    render(<ImpersonationBanner />);
    await flush();
    expect(current()).toBe(1);
    expect(tokenRef.current).toBeNull();
  });
});
